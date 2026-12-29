import { ArrowUp, FileText, Loader2, Paperclip, RotateCcw, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { HazelApi } from '../api'
import { formatBytes, mediaKind } from '../lib/format'
import type { Attachment, SessionSuggestions, SessionSummary } from '../types'

type TriggerKind = 'slash' | 'mention'

interface Trigger {
  kind: TriggerKind
  query: string
  start: number
  end: number
}

interface SuggestionItem {
  key: string
  primary: string
  secondary: string
  insert: string
}

const EMPTY_SUGGESTIONS: SessionSuggestions = { commands: [], agents: [] }

function findTrigger(value: string, caret: number): Trigger | null {
  const before = value.slice(0, caret)
  const match = /(?:^|\s)([/@])([^\s/@]*)$/.exec(before)
  if (!match) return null
  const symbol = match[1]
  const query = match[2]
  const start = caret - query.length - 1
  return {
    kind: symbol === '/' ? 'slash' : 'mention',
    query: query.toLowerCase(),
    start,
    end: caret,
  }
}

interface PendingAttachment {
  localId: string
  file: File
  previewUrl?: string
  status: 'uploading' | 'ready' | 'failed'
  attachment?: Attachment
  error?: string
}

interface ComposerProps {
  api: HazelApi
  selectedSession: SessionSummary | null
  onSend: (text: string, attachments: Attachment[]) => void
}

export function Composer({ api, selectedSession, onSend }: ComposerProps) {
  const [text, setText] = useState('')
  const [caret, setCaret] = useState(0)
  const [pending, setPending] = useState<PendingAttachment[]>([])
  const [dragging, setDragging] = useState(false)
  const [suggestions, setSuggestions] = useState<SessionSuggestions>(EMPTY_SUGGESTIONS)
  const [activeIndex, setActiveIndex] = useState(0)
  const [dismissed, setDismissed] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const suggestionMenuRef = useRef<HTMLDivElement>(null)

  const sessionId = selectedSession?.id ?? null

  useEffect(() => {
    if (!sessionId) {
      setSuggestions(EMPTY_SUGGESTIONS)
      return
    }
    let disposed = false
    setSuggestions(EMPTY_SUGGESTIONS)
    api
      .getSuggestions(sessionId)
      .then((data) => {
        if (!disposed) setSuggestions(data)
      })
      .catch(() => {
        if (!disposed) setSuggestions(EMPTY_SUGGESTIONS)
      })
    return () => {
      disposed = true
    }
  }, [api, sessionId])

  const trigger = useMemo(() => findTrigger(text, caret), [text, caret])
  const items = useMemo<SuggestionItem[]>(() => {
    if (!trigger) return []
    if (trigger.kind === 'slash') {
      return suggestions.commands
        .filter(
          (command) =>
            !trigger.query ||
            command.name.toLowerCase().includes(trigger.query) ||
            (command.description ?? '').toLowerCase().includes(trigger.query),
        )
        .map((command) => ({
          key: `slash:${command.name}`,
          primary: `/${command.name}`,
          secondary: command.description ?? '',
          insert: `/${command.name}`,
        }))
    }
    return suggestions.agents
      .filter(
        (agent) =>
          !trigger.query ||
          agent.id.toLowerCase().includes(trigger.query) ||
          agent.name.toLowerCase().includes(trigger.query) ||
          (agent.description ?? '').toLowerCase().includes(trigger.query),
      )
      .map((agent) => ({
        key: `mention:${agent.id}`,
        primary: `@${agent.id}`,
        secondary: [agent.name, agent.description].filter(Boolean).join(' · '),
        insert: `@${agent.id}`,
      }))
  }, [suggestions, trigger])

  const suggestionOpen =
    trigger !== null && items.length > 0 && !dismissed && selectedSession !== null
  const safeIndex = Math.min(activeIndex, Math.max(0, items.length - 1))

  useEffect(() => {
    setActiveIndex(0)
    setDismissed(false)
  }, [trigger?.kind, trigger?.query])

  useEffect(() => {
    if (!suggestionOpen) return
    const active = suggestionMenuRef.current?.querySelector('.suggestion-item.active')
    active?.scrollIntoView({ block: 'nearest' })
  }, [safeIndex, suggestionOpen])

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`
  }, [text])

  useEffect(() => {
    return () => {
      for (const item of pending) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl)
      }
    }
    // cleanup only on unmount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const updateItem = (localId: string, patch: Partial<PendingAttachment>) => {
    setPending((items) =>
      items.map((item) => (item.localId === localId ? { ...item, ...patch } : item)),
    )
  }

  const uploadItem = async (item: PendingAttachment) => {
    updateItem(item.localId, { status: 'uploading', error: undefined })
    try {
      const attachment = await api.upload(item.file)
      updateItem(item.localId, { status: 'ready', attachment })
    } catch (error) {
      updateItem(item.localId, {
        status: 'failed',
        error: error instanceof Error ? error.message : 'Upload failed',
      })
    }
  }

  const addFiles = (files: File[]) => {
    const nextItems: PendingAttachment[] = files.map((file) => {
      const kind = mediaKind(file.type, file.name)
      const previewUrl = kind === 'image' || kind === 'video' ? URL.createObjectURL(file) : undefined
      return {
        localId: crypto.randomUUID(),
        file,
        previewUrl,
        status: 'uploading',
      }
    })
    if (nextItems.length === 0) return
    setPending((items) => [...items, ...nextItems])
    for (const item of nextItems) void uploadItem(item)
  }

  const removeItem = (localId: string) => {
    setPending((items) => {
      const target = items.find((item) => item.localId === localId)
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl)
      return items.filter((item) => item.localId !== localId)
    })
  }

  const retryItem = (item: PendingAttachment) => {
    void uploadItem(item)
  }

  const uploading = pending.some((item) => item.status === 'uploading')
  const failed = pending.some((item) => item.status === 'failed')
  const readyAttachments = pending
    .filter((item) => item.status === 'ready' && item.attachment)
    .map((item) => item.attachment as Attachment)
  const canSend =
    selectedSession !== null &&
    !uploading &&
    !failed &&
    (text.trim().length > 0 || readyAttachments.length > 0)

  const applySuggestion = (item: SuggestionItem) => {
    if (!trigger) return
    const nextText = `${text.slice(0, trigger.start)}${item.insert} ${text.slice(trigger.end)}`
    const nextCaret = trigger.start + item.insert.length + 1
    setText(nextText)
    setCaret(nextCaret)
    setDismissed(false)
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(nextCaret, nextCaret)
    })
  }

  const submit = () => {
    if (!canSend) return
    onSend(text.trim(), readyAttachments)
    setText('')
    setCaret(0)
    setDismissed(false)
    setPending((items) => {
      for (const item of items) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl)
      }
      return []
    })
  }

  return (
    <div className="composer-wrap">
      {suggestionOpen && (
        <div
          ref={suggestionMenuRef}
          className="suggestion-menu"
          role="listbox"
          aria-label={trigger.kind === 'slash' ? 'Slash commands' : 'Mention agents'}
        >
          {items.map((item, index) => (
            <button
              key={item.key}
              type="button"
              role="option"
              aria-selected={index === safeIndex}
              className={`suggestion-item ${index === safeIndex ? 'active' : ''}`}
              onMouseDown={(event) => {
                event.preventDefault()
                applySuggestion(item)
              }}
              onMouseEnter={() => setActiveIndex(index)}
            >
              <span className="suggestion-primary">{item.primary}</span>
              {item.secondary && <span className="suggestion-secondary">{item.secondary}</span>}
            </button>
          ))}
        </div>
      )}
      <div
        className={`composer ${dragging ? 'dragging' : ''}`}
        onDragOver={(event) => {
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={(event) => {
          if (event.currentTarget === event.target) setDragging(false)
        }}
        onDrop={(event) => {
          event.preventDefault()
          setDragging(false)
          addFiles(Array.from(event.dataTransfer.files))
        }}
      >
        {dragging && (
          <div className="drop-overlay">
            <Paperclip size={18} />
            Drop files to attach
          </div>
        )}

        {pending.length > 0 && (
          <div className="pending-row">
            {pending.map((item) => (
              <div
                key={item.localId}
                className={`pending-chip ${item.status}`}
                title={item.error ?? item.file.name}
              >
                {item.previewUrl && mediaKind(item.file.type, item.file.name) === 'image' ? (
                  <img src={item.previewUrl} alt="" className="pending-thumb" />
                ) : (
                  <span className="pending-file-icon">
                    <FileText size={15} />
                  </span>
                )}
                <span className="pending-meta">
                  <span className="pending-name">{item.file.name}</span>
                  <span className="pending-size">
                    {item.status === 'uploading'
                      ? 'Uploading…'
                      : item.status === 'failed'
                        ? 'Upload failed'
                        : formatBytes(item.file.size)}
                  </span>
                </span>
                {item.status === 'uploading' && <Loader2 size={14} className="spin" />}
                {item.status === 'failed' && (
                  <button
                    type="button"
                    className="pending-action"
                    onClick={() => retryItem(item)}
                    aria-label={`Retry upload ${item.file.name}`}
                  >
                    <RotateCcw size={13} />
                  </button>
                )}
                <button
                  type="button"
                  className="pending-action"
                  onClick={() => removeItem(item.localId)}
                  aria-label={`Remove ${item.file.name}`}
                >
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="composer-row">
          <button
            type="button"
            className="composer-icon-btn"
            onClick={() => fileInputRef.current?.click()}
            title="Attach files"
            aria-label="Attach files"
          >
            <Paperclip size={18} />
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              addFiles(Array.from(event.target.files ?? []))
              event.target.value = ''
            }}
          />
          <textarea
            ref={textareaRef}
            value={text}
            rows={1}
            placeholder={
              selectedSession
                ? `Message ${selectedSession.title || 'session'}…`
                : 'Select a session to start messaging…'
            }
            disabled={!selectedSession}
            onChange={(event) => {
              setText(event.target.value)
              setCaret(event.target.selectionStart ?? event.target.value.length)
              setDismissed(false)
            }}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
            onPaste={(event) => {
              const files = Array.from(event.clipboardData.files ?? [])
              if (files.length > 0) {
                event.preventDefault()
                addFiles(files)
              }
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return
              if (
                event.key === 'Enter' &&
                (event.metaKey || event.ctrlKey)
              ) {
                event.preventDefault()
                submit()
                return
              }
              if (!suggestionOpen) return
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                setActiveIndex((index) => (safeIndex + 1) % items.length)
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                setActiveIndex((index) => (safeIndex - 1 + items.length) % items.length)
              } else if (event.key === 'Enter' || event.key === 'Tab') {
                event.preventDefault()
                applySuggestion(items[safeIndex])
              } else if (event.key === 'Escape') {
                event.preventDefault()
                setDismissed(true)
              }
            }}
          />
          <button
            type="button"
            className="send-btn"
            disabled={!canSend}
            onClick={submit}
            aria-label="Send message"
            title="Send"
          >
            {uploading ? <Loader2 size={17} className="spin" /> : <ArrowUp size={18} />}
          </button>
        </div>

        <div className="composer-footer">
          <span className="composer-target">
            {selectedSession ? (
              <>
                <span className={`status-dot ${selectedSession.status}`} />
                to {selectedSession.title || 'Untitled session'}
              </>
            ) : (
              'No session selected'
            )}
          </span>
          <span className="composer-hint">Enter new line · Ctrl/⌘+Enter send · paste or drop files</span>
        </div>
      </div>
    </div>
  )
}
