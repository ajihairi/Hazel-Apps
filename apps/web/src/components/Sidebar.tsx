import { Layers, LogOut, Search, Sparkles, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { basename, formatRelative } from '../lib/format'
import type { SessionSummary } from '../types'
import { BrandMark } from './BrandMark'

interface SidebarProps {
  sessions: SessionSummary[]
  selectedId: string | null
  viewMode: 'all' | 'session'
  connected: boolean
  demo: boolean
  mobileOpen: boolean
  onSelect: (id: string) => void
  onSelectAll: () => void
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
  viewMode,
  connected,
  demo,
  mobileOpen,
  onSelect,
  onSelectAll,
  onClose,
  onExitDemo,
}: SidebarProps) {
  const [query, setQuery] = useState('')
  const filteredSessions = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return sessions
    return sessions.filter((session) =>
      [session.title, session.directory, session.id, session.status, session.lastActivity ?? '']
        .join(' ')
        .toLowerCase()
        .includes(needle),
    )
  }, [query, sessions])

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
          <span className="count-pill">
            {query.trim() ? `${filteredSessions.length}/${sessions.length}` : sessions.length}
          </span>
        </div>

        <div className="session-search">
          <Search size={14} className="session-search-icon" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search sessions…"
            aria-label="Search sessions"
          />
          {query && (
            <button
              type="button"
              className="session-search-clear"
              onClick={() => setQuery('')}
              aria-label="Clear search"
            >
              <X size={13} />
            </button>
          )}
        </div>

        <nav className="session-list" aria-label="OpenCode sessions">
          {sessions.length > 0 && (
            <button
              type="button"
              className={`session-item session-all ${viewMode === 'all' ? 'active' : ''}`}
              onClick={() => {
                onSelectAll()
                onClose()
              }}
            >
              <span className="all-icon">
                <Layers size={14} />
              </span>
              <span className="session-copy">
                <span className="session-title">All sessions</span>
                <span className="session-path">
                  {sessions.length} sessions · aggregate feed
                </span>
              </span>
            </button>
          )}
          {sessions.length === 0 && (
            <div className="session-empty">
              No recent sessions. Start OpenCode in a terminal and refresh.
            </div>
          )}
          {sessions.length > 0 && filteredSessions.length === 0 && (
            <div className="session-empty">No sessions match “{query.trim()}”.</div>
          )}
          {filteredSessions.map((session) => {
            const active = viewMode === 'session' && session.id === selectedId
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
