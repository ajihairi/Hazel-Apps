import { useCallback, useEffect, useRef, useState } from 'react'
import { createApi, type HazelApi } from './api'
import { BrandMark } from './components/BrandMark'
import { ChatShell } from './components/ChatShell'
import { PairingScreen } from './components/PairingScreen'
import { createDemoApi } from './demo'
import {
  clearPairHash,
  getStoredApiBase,
  getToken,
  setStoredApiBase,
  setToken,
} from './storage'

interface ActiveSession {
  api: HazelApi
  apiBase: string
  demo: boolean
}

function parseHash(): { code: string; apiBase: string | null } {
  const raw = window.location.hash.replace(/^#/, '')
  if (!raw) return { code: '', apiBase: null }
  const params = new URLSearchParams(raw)
  return {
    code: params.get('pair') ?? '',
    apiBase: params.get('api'),
  }
}

export default function App() {
  const [session, setSession] = useState<ActiveSession | null>(null)
  const [booting, setBooting] = useState(true)
  const [pairError, setPairError] = useState<string | null>(null)
  const [initialCode, setInitialCode] = useState('')
  const [initialBase, setInitialBase] = useState(() => getStoredApiBase())
  const booted = useRef(false)

  const onUnauthorized = useCallback(() => {
    setToken(null)
    setSession(null)
  }, [])

  const boot = useCallback(async () => {
    if (new URLSearchParams(window.location.search).get('demo') === '1') {
      setSession({ api: createDemoApi(), apiBase: '', demo: true })
      setBooting(false)
      return
    }
    const { code, apiBase } = parseHash()
    const base = (apiBase ?? getStoredApiBase()).trim()
    if (apiBase !== null) setStoredApiBase(apiBase)
    setInitialBase(base)
    if (code) {
      setInitialCode(code)
      try {
        const result = await createApi({ baseUrl: base, token: null }).pair(code)
        setToken(result.token)
        clearPairHash()
        setPairError(null)
        setSession({ api: createApi({ baseUrl: base, token: result.token }), apiBase: base, demo: false })
      } catch (err) {
        setPairError(err instanceof Error ? err.message : 'Pairing failed')
      } finally {
        setBooting(false)
      }
      return
    }
    const token = getToken()
    if (token) {
      setSession({ api: createApi({ baseUrl: base, token }), apiBase: base, demo: false })
    }
    setBooting(false)
  }, [])

  useEffect(() => {
    if (booted.current) return
    booted.current = true
    void boot()
  }, [boot])

  const handlePair = useCallback(async (code: string, baseUrl: string) => {
    const base = baseUrl.trim()
    const result = await createApi({ baseUrl: base, token: null }).pair(code)
    setToken(result.token)
    setStoredApiBase(base)
    clearPairHash()
    setPairError(null)
    setInitialCode('')
    setSession({ api: createApi({ baseUrl: base, token: result.token }), apiBase: base, demo: false })
  }, [])

  const handleDemo = useCallback(() => {
    setPairError(null)
    setSession({ api: createDemoApi(), apiBase: '', demo: true })
  }, [])

  const exitDemo = useCallback(() => {
    setSession(null)
    setInitialCode('')
    setInitialBase(getStoredApiBase())
  }, [])

  if (booting) {
    return (
      <div className="boot-screen">
        <BrandMark size={48} />
        <span>HazelChat</span>
      </div>
    )
  }

  if (!session) {
    return (
      <PairingScreen
        initialCode={initialCode}
        initialBase={initialBase}
        externalError={pairError}
        onPair={handlePair}
        onDemo={handleDemo}
      />
    )
  }

  return (
    <ChatShell
      api={session.api}
      apiBase={session.apiBase}
      demo={session.demo}
      onUnauthorized={onUnauthorized}
      onExitDemo={exitDemo}
    />
  )
}
