import { Menu, Radio, RefreshCw, Settings, Unplug, WifiOff, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, type HazelApi } from '../api'
import { formatRelative } from '../lib/format'
import { getLastSessionId, getToken, setLastSessionId } from '../storage'
import type {
  Attachment,
  ContextUsage,
  PermissionItem,
  RoomMessage,
  RoomSnapshot,
  SendMessageInput,
  ServerEvent,
  SessionSummary,
} from '../types'
import { ChatThread } from './ChatThread'
import { Composer } from './Composer'
import { MediaLightbox } from './MediaLightbox'
import { PermissionCards } from './PermissionCard'
import { Sidebar } from './Sidebar'

interface ChatShellProps {
  api: HazelApi
  apiBase: string
  demo: boolean
  onUnauthorized: () => void
  onExitDemo: () => void
}

function sortMessages(list: RoomMessage[]): RoomMessage[] {
  return [...list].sort((a, b) => {
    if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt
    return a.id.localeCompare(b.id)
  })
}

function upsertMessage(list: RoomMessage[], message: RoomMessage): RoomMessage[] {
  const index = list.findIndex((item) => item.id === message.id)
  if (index < 0) return sortMessages([...list, message])
  const next = [...list]
  next[index] = message
  return next
}

export function ChatShell({
  api,
  apiBase,
  demo,
  onUnauthorized,
  onExitDemo,
}: ChatShellProps) {
  const [sessions, setSessions] = useState<SessionSummary[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(() => getLastSessionId())
  const [viewMode, setViewMode] = useState<'all' | 'session'>('session')
  const [messages, setMessages] = useState<RoomMessage[]>([])
  const [permissions, setPermissions] = useState<PermissionItem[]>([])
  const [contextUsage, setContextUsage] = useState<ContextUsage | null>(null)
  const [connected, setConnected] = useState(demo)
  const [error, setError] = useState<string | null>(null)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [reconnectNonce, setReconnectNonce] = useState(0)
  const [lightbox, setLightbox] = useState<{ attachments: Attachment[]; index: number } | null>(
    null,
  )
  const failedPayloads = useRef(new Map<string, { input: SendMessageInput; tempId: string }>())
  const lastMessageSignature = messages.length
    ? `${messages[messages.length - 1]?.id}:${messages[messages.length - 1]?.status}`
    : ''

  const applyEvent = useCallback((event: ServerEvent) => {
    switch (event.type) {
      case 'sessions.updated':
        setSessions(event.sessions)
        setSelectedId((current) => {
          if (current && event.sessions.some((session) => session.id === current)) return current
          const saved = getLastSessionId()
          if (saved && event.sessions.some((session) => session.id === saved)) return saved
          return (
            event.sessions.find((session) => session.status === 'running')?.id ??
            event.sessions[0]?.id ??
            null
          )
        })
        break
      case 'permissions.updated':
        setPermissions(event.permissions)
        break
      case 'room.snapshot':
        setMessages(sortMessages(event.messages))
        setPermissions(event.permissions)
        break
      case 'room.message.upserted':
        setMessages((current) => upsertMessage(current, event.message))
        break
      case 'room.message.removed':
        setMessages((current) => current.filter((message) => message.id !== event.id))
        break
    }
  }, [])

  useEffect(() => {
    let disposed = false
    let controller: AbortController | null = null

    const applyData = (sessionList: SessionSummary[], room: RoomSnapshot) => {
      if (disposed) return
      setSessions(sessionList)
      setMessages(sortMessages(room.messages))
      setPermissions(room.permissions)
      setSelectedId((current) => {
        if (current && sessionList.some((session) => session.id === current)) return current
        const saved = getLastSessionId()
        if (saved && sessionList.some((session) => session.id === saved)) return saved
        return (
          sessionList.find((session) => session.status === 'running')?.id ??
          sessionList[0]?.id ??
          null
        )
      })
      setConnected(true)
    }

    const init = async () => {
      try {
        const [sessionList, room] = await Promise.all([api.getSessions(), api.getRoom()])
        applyData(sessionList, room)
        setError(null)
      } catch (err) {
        if (disposed) return
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized()
          return
        }
        setConnected(false)
        setError(err instanceof Error ? err.message : 'Could not connect to Hazel daemon')
      }
    }

    const pollOnce = async (): Promise<boolean> => {
      try {
        const [sessionList, room] = await Promise.all([api.getSessions(), api.getRoom()])
        applyData(sessionList, room)
        setError(null)
        return true
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) onUnauthorized()
        return false
      }
    }

    const streamLoop = async () => {
      while (!disposed) {
        controller = new AbortController()
        try {
          await api.streamEvents((event) => {
            if (!disposed) applyEvent(event)
          }, controller.signal)
          if (disposed) break
        } catch (err) {
          if (disposed) break
          if (err instanceof ApiError && err.status === 401) {
            onUnauthorized()
            return
          }
        }
        if (disposed) break
        const ok = await pollOnce()
        if (disposed) break
        setConnected(ok)
        await new Promise((resolve) => setTimeout(resolve, 1600))
      }
    }

    void init()
    void streamLoop()
    return () => {
      disposed = true
      controller?.abort()
    }
  }, [api, applyEvent, onUnauthorized, reconnectNonce])

  useEffect(() => {
    if (viewMode !== 'session' || !selectedId) {
      setContextUsage(null)
      return
    }
    let disposed = false
    const load = async () => {
      try {
        const usage = await api.getContextUsage(selectedId)
        if (!disposed) setContextUsage(usage)
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) onUnauthorized()
      }
    }
    void load()
    const timer = window.setInterval(load, 7000)
    return () => {
      disposed = true
      window.clearInterval(timer)
    }
  }, [api, selectedId, viewMode, lastMessageSignature, onUnauthorized])

  const selectedSession = useMemo(
    () => sessions.find((session) => session.id === selectedId) ?? null,
    [sessions, selectedId],
  )

  const selectSession = (id: string) => {
    setSelectedId(id)
    setViewMode('session')
    setLastSessionId(id)
  }

  const selectAllSessions = () => {
    setViewMode('all')
  }

  const visibleMessages = useMemo(
    () =>
      viewMode === 'all'
        ? messages
        : messages.filter((message) => message.sessionId === selectedId),
    [messages, selectedId, viewMode],
  )

  const orderedSessions = useMemo(() => {
    const latestBySession = new Map<string, number>()
    for (const message of messages) {
      const previous = latestBySession.get(message.sessionId) ?? 0
      if (message.createdAt > previous) latestBySession.set(message.sessionId, message.createdAt)
    }
    return [...sessions].sort((a, b) => {
      const aLast = Math.max(a.updatedAt, latestBySession.get(a.id) ?? 0)
      const bLast = Math.max(b.updatedAt, latestBySession.get(b.id) ?? 0)
      if (aLast !== bLast) return bLast - aLast
      return a.title.localeCompare(b.title)
    })
  }, [messages, sessions])

  const topbarStatus = useMemo(() => {
    if (viewMode !== 'all') return selectedSession?.status ?? 'unknown'
    if (sessions.some((session) => session.status === 'running')) return 'running'
    if (sessions.some((session) => session.status === 'needs_permission')) return 'needs_permission'
    return sessions.length > 0 ? 'idle' : 'unknown'
  }, [sessions, selectedSession, viewMode])

  const deliver = useCallback(
    async (input: SendMessageInput, tempId: string) => {
      setMessages((current) =>
        current.map((message) =>
          message.id === tempId ? { ...message, status: 'queued' } : message,
        ),
      )
      try {
        const saved = await api.sendMessage(input)
        failedPayloads.current.delete(input.clientMessageId)
        setError(null)
        setMessages((current) => {
          const filtered = current.filter(
            (message) => message.id !== tempId && message.id !== saved.id,
          )
          return sortMessages([...filtered, saved])
        })
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized()
          return
        }
        failedPayloads.current.set(input.clientMessageId, { input, tempId })
        setMessages((current) =>
          current.map((message) =>
            message.id === tempId ? { ...message, status: 'failed' } : message,
          ),
        )
        setError(err instanceof Error ? err.message : 'Message failed to send')
      }
    },
    [api, onUnauthorized],
  )

  const sendMessage = (text: string, attachments: Attachment[]) => {
    if (!selectedSession) return
    const clientMessageId = crypto.randomUUID()
    const tempId = `pending-${clientMessageId}`
    const input: SendMessageInput = {
      sessionId: selectedSession.id,
      text,
      clientMessageId,
      attachments,
    }
    const optimistic: RoomMessage = {
      id: tempId,
      clientMessageId,
      sessionId: selectedSession.id,
      sessionTitle: selectedSession.title || 'Untitled session',
      role: 'user',
      text: text || null,
      attachments,
      status: 'queued',
      createdAt: Date.now(),
    }
    setMessages((current) => sortMessages([...current, optimistic]))
    void deliver(input, tempId)
  }

  const retryMessage = (message: RoomMessage) => {
    const clientId = message.clientMessageId
    if (!clientId) return
    const payload = failedPayloads.current.get(clientId) ?? {
      input: {
        sessionId: message.sessionId,
        text: message.text ?? '',
        clientMessageId: clientId,
        attachments: message.attachments ?? [],
      },
      tempId: message.id,
    }
    failedPayloads.current.delete(clientId)
    void deliver(payload.input, payload.tempId)
  }

  const reconnect = () => {
    setSettingsOpen(false)
    setError(null)
    setConnected(false)
    setReconnectNonce((value) => value + 1)
  }

  const replyPermission = async (
    sessionId: string,
    requestId: string,
    decision: 'once' | 'always' | 'reject',
  ) => {
    try {
      await api.replyPermission(sessionId, requestId, decision)
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onUnauthorized()
      throw err
    }
  }

  const openMedia = (attachments: Attachment[], index: number) => {
    setLightbox({ attachments, index })
  }

  const currentTitle =
    viewMode === 'all'
      ? `All sessions · ${sessions.length}`
      : selectedSession?.title || 'No session selected'

  return (
    <div className="chat-shell">
      <Sidebar
        sessions={orderedSessions}
        selectedId={selectedId}
        viewMode={viewMode}
        connected={connected}
        demo={demo}
        mobileOpen={sidebarOpen}
        onSelect={selectSession}
        onSelectAll={selectAllSessions}
        onClose={() => setSidebarOpen(false)}
        onExitDemo={onExitDemo}
      />

      <main className="chat-main">
        <header className="chat-topbar">
          <button
            type="button"
            className="icon-button mobile-menu-btn"
            onClick={() => setSidebarOpen(true)}
            aria-label="Open sessions"
          >
            <Menu size={18} />
          </button>
          <div className="topbar-session">
            <span className={`status-dot ${topbarStatus}`} />
            <span className="topbar-title">{currentTitle}</span>
            {viewMode === 'session' && selectedSession && (
              <span className="topbar-meta">
                updated {formatRelative(selectedSession.updatedAt)}
              </span>
            )}
          </div>
          <div className="topbar-actions">
            {viewMode === 'session' && contextUsage && <ContextMeter usage={contextUsage} />}
            <div className={`topbar-connection ${demo ? 'demo' : connected ? 'online' : 'offline'}`}>
              {demo ? <Radio size={12} /> : connected ? <Radio size={12} /> : <WifiOff size={12} />}
              {demo ? 'demo' : connected ? 'live' : 'reconnecting'}
            </div>
            <button
              type="button"
              className={`icon-button topbar-gear ${settingsOpen ? 'active' : ''}`}
              onClick={() => setSettingsOpen((open) => !open)}
              aria-label="Connection settings"
              aria-expanded={settingsOpen}
            >
              <Settings size={17} />
            </button>
          </div>

        </header>

        {error && (
          <div className="connection-banner" role="alert">
            <span>{error}</span>
            <button type="button" className="banner-dismiss" onClick={() => setError(null)} aria-label="Dismiss error">
              <X size={14} />
            </button>
          </div>
        )}

        <ChatThread
          messages={visibleMessages}
          sessions={sessions}
          selectedSessionId={selectedId}
          onOpenMedia={openMedia}
          onRetry={retryMessage}
          demo={demo}
          viewMode={viewMode}
        />

        <div className="thread-bottom">
          <PermissionCards permissions={permissions} onReply={replyPermission} />
          <Composer api={api} selectedSession={selectedSession} onSend={sendMessage} />
        </div>
      </main>

      {settingsOpen && (
        <>
          <button
            type="button"
            className="settings-scrim"
            aria-label="Close settings"
            onClick={() => setSettingsOpen(false)}
          />
          <div className="settings-menu" role="menu">
            <div className="settings-head">
              <span className="settings-title">Connection</span>
              <span className={`settings-state ${demo ? 'demo' : connected ? 'online' : 'offline'}`}>
                {demo ? 'Demo' : connected ? 'Live' : 'Reconnecting'}
              </span>
            </div>
            <div className="settings-row">
              <span className="settings-label">Daemon</span>
              <span className="settings-value" title={apiBase}>
                {demo ? 'Browser demo workspace' : apiBase || 'Same origin'}
              </span>
            </div>
            {!demo && (
              <div className="settings-row">
                <span className="settings-label">Device</span>
                <span className="settings-value">{getToken() ? 'Paired' : 'Not paired'}</span>
              </div>
            )}
            <div className="settings-divider" />
            <button type="button" className="settings-action" onClick={reconnect}>
              <RefreshCw size={14} /> Reconnect stream
            </button>
            {demo ? (
              <button
                type="button"
                className="settings-action"
                onClick={() => {
                  setSettingsOpen(false)
                  onExitDemo()
                }}
              >
                <Unplug size={14} /> Exit demo
              </button>
            ) : (
              <button
                type="button"
                className="settings-action danger"
                onClick={() => {
                  setSettingsOpen(false)
                  onUnauthorized()
                }}
              >
                <Unplug size={14} /> Disconnect device
              </button>
            )}
          </div>
        </>
      )}

      {lightbox && (
        <MediaLightbox
          attachments={lightbox.attachments}
          initialIndex={lightbox.index}
          onClose={() => setLightbox(null)}
        />
      )}
    </div>
  )
}

function ContextMeter({ usage }: { usage: ContextUsage }) {
  const near = usage.percent >= usage.compactionTriggerPercent - 7
  const critical = usage.percent >= usage.compactionTriggerPercent
  const level = critical ? 'critical' : near ? 'near' : 'ok'
  const formatTokens = (value: number) =>
    value >= 1_000_000
      ? `${(value / 1_000_000).toFixed(1)}M`
      : `${Math.round(value / 1000)}k`
  return (
    <div
      className={`context-meter ${level}`}
      title={`Context ${formatTokens(usage.used)} / ${formatTokens(usage.limit)} tokens · ${usage.percent}% used · compacts at ${usage.compactionTriggerPercent}% (${formatTokens(usage.compactionTrigger)})`}
      aria-label={`Context usage ${usage.percent} percent${critical ? ', compaction threshold reached' : ''}`}
    >
      <span className="context-label">CTX</span>
      <span className="context-value">{usage.percent}%</span>
      <span className="context-bar" aria-hidden="true">
        <span className="context-fill" style={{ width: `${Math.min(usage.percent, 100)}%` }} />
        <span
          className="context-trigger-mark"
          style={{ left: `${Math.min(usage.compactionTriggerPercent, 100)}%` }}
        />
      </span>
      {critical && <span className="context-warn">compact</span>}
    </div>
  )
}
