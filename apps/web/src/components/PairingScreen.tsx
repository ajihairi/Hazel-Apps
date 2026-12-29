import { ArrowRight, KeyRound, Link2, Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'
import { BrandMark } from './BrandMark'

interface PairingScreenProps {
  initialCode: string
  initialBase: string
  externalError: string | null
  onPair: (code: string, baseUrl: string) => Promise<void>
  onDemo: () => void
}

export function PairingScreen({
  initialCode,
  initialBase,
  externalError,
  onPair,
  onDemo,
}: PairingScreenProps) {
  const [code, setCode] = useState(initialCode)
  const [baseUrl, setBaseUrl] = useState(initialBase)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(externalError)

  useEffect(() => {
    if (externalError) setError(externalError)
  }, [externalError])

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!code.trim()) {
      setError('Enter the pairing code from Hazel-Monitor.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await onPair(code.trim(), baseUrl.trim())
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Pairing failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="pairing-screen">
      <div className="pairing-glow" />
      <div className="pairing-grid" />
      <div className="pairing-layout">
        <section className="pairing-hero">
          <div className="pairing-brand">
            <BrandMark size={46} />
            <span>HazelChat</span>
          </div>
          <h1>
            One room.
            <br />
            <em>Every session.</em>
          </h1>
          <p>
            Command every OpenCode session running on your Mac from a single quiet thread. Tag a session,
            attach an image or file, and keep watching what your agents are doing.
          </p>
          <div className="pairing-points">
            <div>
              <span className="point-num">01</span>
              <span>One plain chat room, tagged per session.</span>
            </div>
            <div>
              <span className="point-num">02</span>
              <span>Images, video, audio, and files inline.</span>
            </div>
            <div>
              <span className="point-num">03</span>
              <span>Private path through your Tailscale network.</span>
            </div>
          </div>
        </section>

        <section className="pairing-card">
          <div className="pairing-card-head">
            <div className="pairing-card-icon">
              <KeyRound size={18} />
            </div>
            <div>
              <h2>Pair this device</h2>
              <p>Enter the one-time code shown in Hazel-Monitor.</p>
            </div>
          </div>

          <form onSubmit={(event) => void submit(event)}>
            <label className="field-label" htmlFor="pair-code">
              Pairing code
            </label>
            <input
              id="pair-code"
              className="code-input"
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="000000"
              maxLength={12}
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/[^\d]/g, ''))}
            />

            <label className="field-label" htmlFor="daemon-url">
              <Link2 size={13} /> Daemon URL
            </label>
            <input
              id="daemon-url"
              className="text-input"
              placeholder="Same origin, or https://your-mac.tailnet.ts.net"
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              spellCheck={false}
              autoCapitalize="none"
            />
            <p className="field-hint">
              On Vercel, point this at your Mac&apos;s Tailscale HTTPS address. Leave blank when the daemon
              serves this PWA locally.
            </p>

            {error && <div className="pair-error">{error}</div>}

            <button type="submit" className="primary-btn" disabled={busy}>
              {busy ? 'Pairing…' : 'Pair device'}
              <ArrowRight size={16} />
            </button>
          </form>

          <div className="pair-divider">
            <span>or explore first</span>
          </div>

          <button type="button" className="demo-btn" onClick={onDemo}>
            <Sparkles size={15} />
            Explore demo workspace
          </button>
          <p className="pair-note">
            Demo runs entirely in your browser — attach images or files to preview the chat and media
            viewer without a daemon.
          </p>
        </section>
      </div>
    </div>
  )
}
