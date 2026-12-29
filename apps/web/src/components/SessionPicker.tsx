import { Check, Loader2, Search, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { HazelApi } from '../api'
import type { AgentSuggestion, ModelSuggestion, SessionSummary } from '../types'

interface PickerOption {
  key: string
  title: string
  subtitle: string
  active: boolean
  model?: ModelSuggestion
  agent?: AgentSuggestion
}

interface SessionPickerProps {
  api: HazelApi
  kind: 'models' | 'agents'
  session: SessionSummary
  onClose: () => void
  onSelectModel: (model: ModelSuggestion) => Promise<void>
  onSelectAgent: (agent: AgentSuggestion) => Promise<void>
}

export function SessionPicker({
  api,
  kind,
  session,
  onClose,
  onSelectModel,
  onSelectAgent,
}: SessionPickerProps) {
  const [options, setOptions] = useState<PickerOption[]>([])
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let disposed = false
    setLoading(true)
    setError(null)
    const load =
      kind === 'models'
        ? api.getModels(session.id).then((models) =>
            models.map<PickerOption>((model) => ({
              key: `${model.providerID}:${model.id}`,
              title: model.name,
              subtitle: `${model.providerID} · ${model.id}`,
              active: session.model === model.id,
              model,
            })),
          )
        : api.getSuggestions(session.id).then((data) =>
            data.agents.map<PickerOption>((agent) => ({
              key: agent.id,
              title: agent.id,
              subtitle: [agent.name, agent.description].filter(Boolean).join(' · '),
              active: session.agent === agent.id,
              agent,
            })),
          )
    load
      .then((items) => {
        if (!disposed) setOptions(items)
      })
      .catch((err) => {
        if (!disposed) {
          setError(err instanceof Error ? err.message : 'Could not load options')
          setOptions([])
        }
      })
      .finally(() => {
        if (!disposed) setLoading(false)
      })
    return () => {
      disposed = true
    }
  }, [api, kind, session.id, session.agent, session.model])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return options
    return options.filter(
      (option) =>
        option.title.toLowerCase().includes(q) || option.subtitle.toLowerCase().includes(q),
    )
  }, [options, query])

  const pick = async (option: PickerOption) => {
    setBusyKey(option.key)
    setError(null)
    try {
      if (kind === 'models' && option.model) await onSelectModel(option.model)
      else if (kind === 'agents' && option.agent) await onSelectAgent(option.agent)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not switch')
      setBusyKey(null)
    }
  }

  return (
    <>
      <button
        type="button"
        className="picker-scrim"
        aria-label="Close picker"
        onClick={onClose}
      />
      <div
        className="picker-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={kind === 'models' ? 'Choose model' : 'Choose agent'}
      >
        <div className="picker-head">
          <span className="picker-title">{kind === 'models' ? 'Choose model' : 'Choose agent'}</span>
          <button type="button" className="picker-close" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <label className="picker-search">
          <Search size={14} />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={kind === 'models' ? 'Search models…' : 'Search agents…'}
            autoFocus
          />
        </label>
        <div className="picker-list" role="listbox">
          {loading ? (
            <div className="picker-empty">
              <Loader2 size={15} className="spin" /> Loading…
            </div>
          ) : error ? (
            <div className="picker-empty error">{error}</div>
          ) : filtered.length === 0 ? (
            <div className="picker-empty">No matches</div>
          ) : (
            filtered.map((option) => (
              <button
                key={option.key}
                type="button"
                role="option"
                aria-selected={option.active}
                className={`picker-item ${option.active ? 'active' : ''}`}
                disabled={busyKey !== null}
                onClick={() => void pick(option)}
              >
                <span className="picker-item-copy">
                  <span className="picker-item-title">{option.title}</span>
                  <span className="picker-item-subtitle">{option.subtitle}</span>
                </span>
                {busyKey === option.key ? (
                  <Loader2 size={15} className="spin" />
                ) : option.active ? (
                  <Check size={15} />
                ) : null}
              </button>
            ))
          )}
        </div>
      </div>
    </>
  )
}
