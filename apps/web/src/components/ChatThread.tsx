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
}

export function ChatThread({
  messages,
  sessions,
  selectedSessionId,
  onOpenMedia,
  onRetry,
  demo,
}: ChatThreadProps) {
  const endRef = useRef<HTMLDivElement>(null)
  const statusBySession = useMemo(
    () => new Map(sessions.map((session) => [session.id, session.status])),
    [sessions],
  )

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages.length, messages[messages.length - 1]?.status])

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
              {selectedSessionId
                ? 'Send a prompt below or attach an image, video, or file. Responses stream back here.'
                : demo
                  ? 'Demo mode is ready. Pick a session and send a prompt to see the chat flow.'
                  : 'No recent OpenCode sessions yet. Start one in your terminal, then refresh.'}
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
        <div ref={endRef} />
      </div>
    </div>
  )
}
