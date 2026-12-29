import {
  AlertTriangle,
  Check,
  ChevronRight,
  Loader2,
  RefreshCw,
  Terminal,
  X,
} from 'lucide-react'
import { formatClock } from '../lib/format'
import type { Attachment, RoomMessage, SessionStatus, TurnPart } from '../types'
import { AttachmentList } from './AttachmentView'
import { BrandMark } from './BrandMark'

interface MessageBubbleProps {
  message: RoomMessage
  sessionStatus?: SessionStatus
  onOpenMedia: (attachments: Attachment[], index: number) => void
  onRetry?: (message: RoomMessage) => void
}

function ActivityFooter({
  parts,
  standalone = false,
}: {
  parts: Extract<TurnPart, { kind: 'tool' }>[]
  standalone?: boolean
}) {
  const running = parts.filter((part) => part.state === 'running').length
  const failed = parts.filter((part) => part.state === 'failed').length
  return (
    <details className={`tool-footer ${standalone ? 'standalone' : ''}`}>
      <summary>
        <ChevronRight size={12} className="tool-footer-chevron" />
        {running > 0 && <Loader2 size={11} className="spin" />}
        {failed > 0 && <AlertTriangle size={11} />}
        <span>
          {parts.length} step{parts.length === 1 ? '' : 's'}
          {failed > 0 ? ` · ${failed} failed` : ''}
        </span>
      </summary>
      <div className="tool-footer-body">
        {parts.map((part) => (
          <div key={part.id} className={`tool-activity ${part.state}`}>
            <span className="tool-icon">
              {part.state === 'running' ? (
                <Loader2 size={13} className="spin" />
              ) : part.state === 'completed' ? (
                <Check size={13} />
              ) : (
                <X size={13} />
              )}
            </span>
            <Terminal size={13} />
            <span className="tool-name">{part.label || part.name}</span>
            <span className="tool-state">{part.state}</span>
          </div>
        ))}
      </div>
    </details>
  )
}

export function MessageBubble({
  message,
  sessionStatus,
  onOpenMedia,
  onRetry,
}: MessageBubbleProps) {
  const isAssistant = message.role === 'assistant'
  const attachments = message.attachments ?? []
  const parts = message.parts ?? []
  const textParts = parts.filter(
    (part): part is Extract<TurnPart, { kind: 'text' }> => part.kind === 'text',
  )
  const activityParts = parts.filter(
    (part): part is Extract<TurnPart, { kind: 'tool' }> => part.kind === 'tool',
  )
  const hasStructuredText = isAssistant && textParts.some((part) => part.text.trim().length > 0)
  const text = message.text?.trim() ?? ''
  const hasReplyText = hasStructuredText || text.length > 0
  const hasRunningActivity = activityParts.some((part) => part.state === 'running')
  const showStreamCursor =
    message.status === 'running' && (activityParts.length === 0 || hasRunningActivity)

  if (isAssistant && !hasReplyText && attachments.length === 0) {
    if (activityParts.length === 0) return null
    return (
      <article className="message-row assistant activity-only">
        <div className="message-avatar">
          <BrandMark size={24} />
        </div>
        <div className="message-column">
          <ActivityFooter parts={activityParts} standalone />
        </div>
      </article>
    )
  }

  return (
    <article className={`message-row ${isAssistant ? 'assistant' : 'user'} ${message.status}`}>
      {isAssistant && (
        <div className="message-avatar">
          <BrandMark size={28} />
        </div>
      )}
      <div className="message-column">
        <div className="message-meta">
          <span className={`session-chip ${sessionStatus === 'running' ? 'running' : ''}`}>
            <span className={`status-dot ${sessionStatus ?? 'idle'}`} />
            {message.sessionTitle || 'Untitled session'}
          </span>
          <time>{formatClock(message.createdAt)}</time>
          {message.status === 'queued' && <span className="message-state">Sending…</span>}
          {message.status === 'failed' && (
            <span className="message-state failed">
              <AlertTriangle size={12} /> Failed
            </span>
          )}
        </div>

        {isAssistant ? (
          <div className={`assistant-card ${message.status === 'running' ? 'streaming' : ''}`}>
            <div className="assistant-parts">
              {hasStructuredText ? (
                textParts
                  .filter((part) => part.text.trim().length > 0)
                  .map((part) => (
                    <p key={part.id} className="assistant-text">
                      {part.text}
                    </p>
                  ))
              ) : (
                <p className="assistant-text">{text}</p>
              )}
              {showStreamCursor && (
                <span className="stream-cursor" aria-label="Assistant is streaming" />
              )}
            </div>
            {attachments.length > 0 && (
              <AttachmentList attachments={attachments} onOpenMedia={onOpenMedia} />
            )}
            {activityParts.length > 0 && <ActivityFooter parts={activityParts} />}
          </div>
        ) : (
          <div className="user-turn">
            {(text || attachments.length === 0) && (
              <div className="user-bubble">
                {text && <p>{text}</p>}
                {!text && attachments.length === 0 && <p className="muted">Empty message</p>}
              </div>
            )}
            {attachments.length > 0 && (
              <AttachmentList attachments={attachments} onOpenMedia={onOpenMedia} />
            )}
            {message.status === 'failed' && onRetry && (
              <button type="button" className="retry-button" onClick={() => onRetry(message)}>
                <RefreshCw size={13} /> Retry send
              </button>
            )}
          </div>
        )}
      </div>
    </article>
  )
}
