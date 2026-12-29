const TOKEN_KEY = 'hazel.deviceToken'
const API_BASE_KEY = 'hazel.apiBase'
const LAST_SESSION_KEY = 'hazel.lastSessionId'
const DEFAULT_API_BASE = 'https://hamzhyas-macbook-pro.tail830124.ts.net'

function safeGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function safeSet(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, value)
  } catch {
    // storage can be unavailable in private mode
  }
}

export function getToken(): string | null {
  return safeGet(TOKEN_KEY)
}

export function setToken(token: string | null) {
  safeSet(TOKEN_KEY, token)
}

export function getStoredApiBase(): string {
  return safeGet(API_BASE_KEY) ?? (import.meta.env.VITE_HAZEL_API_URL || DEFAULT_API_BASE)
}

export function setStoredApiBase(base: string) {
  safeSet(API_BASE_KEY, base.trim() || null)
}

export function getLastSessionId(): string | null {
  return safeGet(LAST_SESSION_KEY)
}

export function setLastSessionId(sessionId: string) {
  safeSet(LAST_SESSION_KEY, sessionId)
}

export function consumePairCode(hash: string): string | null {
  const trimmed = hash.replace(/^#/, '')
  if (!trimmed) return null
  const params = new URLSearchParams(trimmed)
  const code = params.get('pair')
  if (code) return code
  if (trimmed.startsWith('pair=')) return decodeURIComponent(trimmed.slice(5))
  return null
}

export function clearPairHash() {
  const { pathname, search } = window.location
  window.history.replaceState(null, '', `${pathname}${search}`)
}
