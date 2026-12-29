import { Check, ShieldAlert, X } from 'lucide-react'
import { useState } from 'react'
import type { PermissionItem } from '../types'

interface PermissionCardsProps {
  permissions: PermissionItem[]
  onReply: (
    sessionId: string,
    requestId: string,
    decision: 'once' | 'always' | 'reject',
  ) => Promise<void>
}

export function PermissionCards({ permissions, onReply }: PermissionCardsProps) {
  if (permissions.length === 0) return null
  return (
    <div className="permission-stack">
      {permissions.map((permission) => (
        <PermissionCard key={permission.id} permission={permission} onReply={onReply} />
      ))}
    </div>
  )
}

function PermissionCard({
  permission,
  onReply,
}: {
  permission: PermissionItem
  onReply: PermissionCardsProps['onReply']
}) {
  const [busy, setBusy] = useState<'once' | 'always' | 'reject' | null>(null)
  const [error, setError] = useState<string | null>(null)

  const respond = async (decision: 'once' | 'always' | 'reject') => {
    setBusy(decision)
    setError(null)
    try {
      await onReply(permission.sessionId, permission.id, decision)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reply to permission request')
      setBusy(null)
    }
  }

  return (
    <div className="permission-card">
      <div className="permission-icon">
        <ShieldAlert size={17} />
      </div>
      <div className="permission-body">
        <div className="permission-eyebrow">
          <span className="permission-session">{permission.sessionTitle}</span>
          <span className="permission-tag">needs approval</span>
        </div>
        <div className="permission-title">{permission.title}</div>
        {permission.detail && <div className="permission-detail">{permission.detail}</div>}
        {error && <div className="permission-error">{error}</div>}
      </div>
      <div className="permission-actions">
        <button
          type="button"
          className="permission-btn primary"
          disabled={busy !== null}
          onClick={() => void respond('once')}
        >
          <Check size={13} /> Allow once
        </button>
        <button
          type="button"
          className="permission-btn"
          disabled={busy !== null}
          onClick={() => void respond('always')}
        >
          Always
        </button>
        <button
          type="button"
          className="permission-btn reject"
          disabled={busy !== null}
          onClick={() => void respond('reject')}
          aria-label="Deny permission"
        >
          <X size={13} />
        </button>
      </div>
    </div>
  )
}
