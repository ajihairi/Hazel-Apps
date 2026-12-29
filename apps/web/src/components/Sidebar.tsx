import { LogOut, Sparkles, X } from 'lucide-react'
import { basename, formatRelative } from '../lib/format'
import type { SessionSummary } from '../types'
import { BrandMark } from './BrandMark'

interface SidebarProps {
  sessions: SessionSummary[]
  selectedId: string | null
  connected: boolean
  demo: boolean
  mobileOpen: boolean
  onSelect: (id: string) => void
  onClose: () => void
  onExitDemo: () => void
}

const STATUS_LABEL: Record<string, string> = {
  running: 'running',
  idle: 'idle',
  needs_permission: 'needs approval',
  unknown: 'unknown',
}

export function Sidebar({
  sessions,
  selectedId,
  connected,
  demo,
  mobileOpen,
  onSelect,
  onClose,
  onExitDemo,
}: SidebarProps) {
  return (
    <>
      {mobileOpen && <button type="button" className="sidebar-scrim" onClick={onClose} aria-label="Close sessions" />}
      <aside className={`sidebar ${mobileOpen ? 'open' : ''}`}>
        <div className="sidebar-head">
          <div className="brand-lockup">
            <BrandMark size={38} />
            <div>
              <div className="brand-name">HazelChat</div>
              <div className="brand-sub">one room · every session</div>
            </div>
          </div>
          <button type="button" className="icon-button sidebar-close" onClick={onClose} aria-label="Close sidebar">
            <X size={17} />
          </button>
        </div>

        <div className={`mode-pill ${demo ? 'demo' : connected ? 'online' : 'offline'}`}>
          {demo ? <Sparkles size={12} /> : <span className={`status-dot ${connected ? 'running' : 'idle'}`} />}
          {demo ? 'Demo workspace' : connected ? 'Daemon connected' : 'Reconnecting…'}
        </div>

        <div className="sidebar-section-head">
          <span>Sessions</span>
          <span className="count-pill">{sessions.length}</span>
        </div>

        <nav className="session-list" aria-label="OpenCode sessions">
          {sessions.length === 0 && (
            <div className="session-empty">
              No recent sessions. Start OpenCode in a terminal and refresh.
            </div>
          )}
          {sessions.map((session) => {
            const active = session.id === selectedId
            return (
              <button
                key={session.id}
                type="button"
                className={`session-item ${active ? 'active' : ''} ${session.status}`}
                onClick={() => {
                  onSelect(session.id)
                  onClose()
                }}
              >
                <span className={`status-dot ${session.status}`} />
                <span className="session-copy">
                  <span className="session-title">{session.title || 'Untitled session'}</span>
                  <span className="session-path">
                    {basename(session.directory) || session.directory || 'no directory'} ·{' '}
                    {formatRelative(session.updatedAt)}
                  </span>
                  <span className={`session-status-text ${session.status}`}>
                    {STATUS_LABEL[session.status] ?? session.status}
                    {session.lastActivity ? ` · ${session.lastActivity}` : ''}
                  </span>
                </span>
              </button>
            )
          })}
        </nav>

        <div className="sidebar-foot">
          {demo ? (
            <button type="button" className="ghost-btn full" onClick={onExitDemo}>
              <LogOut size={14} /> Exit demo
            </button>
          ) : (
            <div className="sidebar-foot-note">
              Messages route to the selected OpenCode session. Nothing leaves your Mac except what you send
              through OpenCode.
            </div>
          )}
        </div>
      </aside>
    </>
  )
}
