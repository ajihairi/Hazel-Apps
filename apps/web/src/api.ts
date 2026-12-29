import type {
  Attachment,
  ContextUsage,
  FileSuggestion,
  HealthResponse,
  ModelSuggestion,
  PermissionItem,
  PushSubscriptionPayload,
  RoomMessage,
  RoomSnapshot,
  SendMessageInput,
  ServerEvent,
  SessionSuggestions,
  SessionSummary,
} from './types'

export class ApiError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

export interface HazelApi {
  health(): Promise<HealthResponse>
  pair(code: string): Promise<{ token: string }>
  getSessions(): Promise<SessionSummary[]>
  getContextUsage(sessionId: string): Promise<ContextUsage | null>
  getSuggestions(sessionId: string): Promise<SessionSuggestions>
  findFiles(sessionId: string, query: string): Promise<FileSuggestion[]>
  getModels(sessionId: string): Promise<ModelSuggestion[]>
  switchModel(sessionId: string, model: ModelSuggestion): Promise<void>
  switchAgent(sessionId: string, agent: string): Promise<void>
  getPushKey(): Promise<string>
  subscribePush(subscription: PushSubscriptionPayload): Promise<void>
  unsubscribePush(endpoint: string): Promise<void>
  sendTestPush(): Promise<void>
  getRoom(): Promise<RoomSnapshot>
  sendMessage(input: SendMessageInput): Promise<RoomMessage>
  upload(file: File): Promise<Attachment>
  replyPermission(
    sessionId: string,
    requestId: string,
    decision: 'once' | 'always' | 'reject',
  ): Promise<void>
  streamEvents(onEvent: (event: ServerEvent) => void, signal?: AbortSignal): Promise<void>
}

interface ApiOptions {
  baseUrl: string
  token: string | null
  fetchImpl?: typeof fetch
}

function trimBase(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '')
}

function endpoint(baseUrl: string, path: string): string {
  const base = trimBase(baseUrl)
  return base ? `${base}${path}` : path
}

function normalizeAssetUrl(baseUrl: string, url: string): string {
  if (/^(https?:|data:|blob:)/.test(url)) return url
  const base = trimBase(baseUrl)
  if (!base) return url
  return `${base}${url.startsWith('/') ? '' : '/'}${url}`
}

async function errorFromResponse(response: Response): Promise<ApiError> {
  let message = response.statusText || `Request failed (${response.status})`
  try {
    const body = (await response.json()) as { error?: string; message?: string }
    message = body.error || body.message || message
  } catch {
    // keep status text when body isn't JSON
  }
  return new ApiError(response.status, message)
}

function parseSseFrame(frame: string): { event?: string; data: string } | null {
  let eventName: string | undefined
  const dataLines: string[] = []
  for (const line of frame.split(/\r?\n/)) {
    if (!line || line.startsWith(':')) continue
    if (line.startsWith('event:')) {
      eventName = line.slice(6).trim()
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart())
    }
  }
  if (dataLines.length === 0) return null
  return { event: eventName, data: dataLines.join('\n') }
}

export function createApi({
  baseUrl,
  token,
  fetchImpl = fetch,
}: ApiOptions): HazelApi {
  const authHeaders = (): Record<string, string> =>
    token ? { Authorization: `Bearer ${token}` } : {}

  const request = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const response = await fetchImpl(endpoint(baseUrl, path), {
      ...init,
      headers: {
        ...authHeaders(),
        ...(init.headers as Record<string, string> | undefined),
      },
    })
    if (!response.ok) {
      throw await errorFromResponse(response)
    }
    return response
  }

  return {
    async health() {
      const response = await request('/api/health')
      return (await response.json()) as HealthResponse
    },

    async pair(code) {
      const response = await fetchImpl(endpoint(baseUrl, '/api/pair'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      })
      if (!response.ok) throw await errorFromResponse(response)
      return (await response.json()) as { token: string }
    },

    async getSessions() {
      const response = await request('/api/sessions')
      const body = (await response.json()) as { data: SessionSummary[] }
      return body.data
    },

    async getContextUsage(sessionId) {
      const response = await request(`/api/sessions/${encodeURIComponent(sessionId)}/context`)
      const body = (await response.json()) as { data: ContextUsage | null }
      return body.data ?? null
    },

    async getSuggestions(sessionId) {
      const response = await request(
        `/api/sessions/${encodeURIComponent(sessionId)}/suggestions`,
      )
      const body = (await response.json()) as { data?: SessionSuggestions }
      return body.data ?? { commands: [], agents: [], skills: [] }
    },

    async findFiles(sessionId, query) {
      const response = await request(
        `/api/sessions/${encodeURIComponent(sessionId)}/files?q=${encodeURIComponent(query)}`,
      )
      const body = (await response.json()) as { data?: FileSuggestion[] }
      return body.data ?? []
    },

    async getModels(sessionId) {
      const response = await request(`/api/sessions/${encodeURIComponent(sessionId)}/models`)
      const body = (await response.json()) as { data?: ModelSuggestion[] }
      return body.data ?? []
    },

    async switchModel(sessionId, model) {
      await request(`/api/sessions/${encodeURIComponent(sessionId)}/model`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: model.id,
          providerID: model.providerID,
        }),
      })
    },

    async switchAgent(sessionId, agent) {
      await request(`/api/sessions/${encodeURIComponent(sessionId)}/agent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agent }),
      })
    },

    async getPushKey() {
      const response = await request('/api/push/key')
      const body = (await response.json()) as { publicKey?: string }
      if (!body.publicKey) throw new ApiError(500, 'Push key unavailable')
      return body.publicKey
    },

    async subscribePush(subscription) {
      await request('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(subscription),
      })
    },

    async unsubscribePush(endpoint) {
      await request('/api/push/unsubscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint }),
      })
    },

    async sendTestPush() {
      await request('/api/push/test', { method: 'POST' })
    },

    async getRoom() {
      const response = await request('/api/room/messages')
      return (await response.json()) as RoomSnapshot
    },

    async sendMessage(input) {
      const response = await request('/api/room/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      })
      const body = (await response.json()) as { message: RoomMessage }
      return body.message
    },

    async upload(file) {
      const form = new FormData()
      form.append('file', file)
      const response = await request('/api/uploads', {
        method: 'POST',
        body: form,
      })
      const body = (await response.json()) as { attachment: Attachment }
      return {
        ...body.attachment,
        url: normalizeAssetUrl(baseUrl, body.attachment.url),
      }
    },

    async replyPermission(sessionId, requestId, decision) {
      await request(
        `/api/permissions/${encodeURIComponent(sessionId)}/${encodeURIComponent(requestId)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ decision }),
        },
      )
    },

    async streamEvents(onEvent, signal) {
      const response = await fetchImpl(endpoint(baseUrl, '/api/events'), {
        headers: {
          ...authHeaders(),
          Accept: 'text/event-stream',
        },
        signal,
      })
      if (!response.ok) throw await errorFromResponse(response)
      if (!response.body) throw new ApiError(500, 'Event stream unavailable')

      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''

      try {
        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let boundary = buffer.search(/\r?\n\r?\n/)
          while (boundary !== -1) {
            const frame = buffer.slice(0, boundary)
            const sepMatch = buffer.slice(boundary).match(/^\r?\n\r?\n/)
            buffer = buffer.slice(boundary + (sepMatch ? sepMatch[0].length : 2))
            const parsed = parseSseFrame(frame)
            if (parsed) {
              try {
                const payload = JSON.parse(parsed.data) as ServerEvent
                if (!payload.type && parsed.event) {
                  ;(payload as { type: string }).type = parsed.event
                }
                onEvent(payload)
              } catch {
                // ignore malformed keepalive/frame
              }
            }
            boundary = buffer.search(/\r?\n\r?\n/)
          }
        }
        const tail = parseSseFrame(buffer)
        if (tail) {
          try {
            onEvent(JSON.parse(tail.data) as ServerEvent)
          } catch {
            // ignore trailing partial frame
          }
        }
      } catch (error) {
        if (signal?.aborted) return
        throw error
      }
    },
  }
}

export function demoAttachmentFromFile(file: File): Attachment {
  return {
    id: `att_${crypto.randomUUID()}`,
    name: file.name,
    mime: file.type || 'application/octet-stream',
    size: file.size,
    url: URL.createObjectURL(file),
  }
}

export type { PermissionItem, RoomMessage, SessionSummary }
