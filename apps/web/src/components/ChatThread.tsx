import { useEffect, useMemo, useRef } from 'react'
import type { Attachment, RoomMessage, SessionSummary } from '../types'
import { BrandMark } from './BrandMark'
import { MessageBubble } from './MessageBubble'

interface ChatThreadProps {
  messages: RoomMessage[]
  sessions: SessionSummary[]
  selectedSessionId: string | null
  onOpenMedia: (attachments: Attachment[], index: number) => void
  onRetry: (message: RoomMessage) => void
  demo: boolean
  viewMode: 'all' | 'session'
}

export function ChatThread({
  messages,
  sessions,
  selectedSessionId,
  onOpenMedia,
  onRetry,
  demo,
  viewMode,
}: ChatThreadProps) {
  const endRef = useRef<HTMLDivElement>(null)
  const statusBySession = useMemo(
    () => new Map(sessions.map((session) => [session.id, session.status])),
    [sessions],
  )
  const lastMessage = messages[messages.length - 1]
  const lastTurnActive =
    lastMessage?.status === 'queued' ||
    (lastMessage?.role === 'assistant' && lastMessage.status === 'running')
  const thinking =
    lastTurnActive ||
    (viewMode === 'all'
      ? sessions.some((session) => session.status === 'running')
      : selectedSessionId !== null && statusBySession.get(selectedSessionId) === 'running')

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages.length, messages[messages.length - 1]?.status, thinking])

  return (
    <div className="thread-scroll">
      <div className="thread-inner">
        {messages.length === 0 ? (
          <div className="empty-thread">
            <div className="empty-mark">
              <BrandMark size={52} />
            </div>
            <h2>One room. Every session.</h2>
            <p>
              {viewMode === 'all'
                ? selectedSessionId
                  ? 'All sessions feed. Which session gets the next prompt is shown in the composer below.'
                  : demo
                    ? 'Demo mode is ready. Pick a session and send a prompt to see the chat flow.'
                    : 'No recent OpenCode sessions yet. Start one in your terminal, then refresh.'
                : selectedSessionId
                  ? 'No messages in this session yet. Send a prompt below or attach an image, video, or file.'
                  : 'Pick an OpenCode session from the sidebar to start chatting.'}
            </p>
          </div>
        ) : (
          messages.map((message) => (
            <MessageBubble
              key={message.id}
              message={message}
              sessionStatus={
                statusBySession.get(message.sessionId) ??
                (selectedSessionId === message.sessionId ? 'idle' : undefined)
              }
              onOpenMedia={onOpenMedia}
              onRetry={message.role === 'user' ? onRetry : undefined}
            />
          ))
        )}
        {thinking && (
          <div className="thinking-line" role="status" aria-live="polite">
            <span>Thinking</span>
            <span className="typing-indicator" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
          </div>
        )}
        <div ref={endRef} />
      </div>
    </div>
  )
}
