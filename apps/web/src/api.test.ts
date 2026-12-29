import { describe, expect, it } from 'vitest'
import { ApiError, createApi } from './api'

describe('createApi', () => {
  it('streams SSE with bearer token and parses chunked frames', async () => {
    const frames = [
      'event: sessions.updated\ndata: {"type":"sessions.updated","sessions":[]}\n\n',
      ': keepalive\n\nevent: permissions.updated\ndata: {"type":"permissions.updated","permissions":[]}\n\n',
    ]
    let seenAuth = ''
    let seenUrl = ''
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input)
      seenAuth = (init?.headers as Record<string, string>).Authorization
      const encoder = new TextEncoder()
      const chunks = frames.map((frame) => encoder.encode(frame))
      return new Response(
        new ReadableStream({
          start(controller) {
            chunks.forEach((chunk) => controller.enqueue(chunk))
            controller.close()
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      )
    }) as typeof fetch

    const events: string[] = []
    const api = createApi({ baseUrl: 'http://localhost:4788', token: 'tok', fetchImpl: mockFetch })
    await api.streamEvents((event) => events.push(event.type))

    expect(seenUrl).toBe('http://localhost:4788/api/events')
    expect(seenAuth).toBe('Bearer tok')
    expect(events).toEqual(['sessions.updated', 'permissions.updated'])
  })

  it('surfaces server error message on non-2xx', async () => {
    const mockFetch = (async () =>
      new Response(JSON.stringify({ error: 'Turn on Remote Mode first' }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch
    const api = createApi({ baseUrl: '', token: 'tok', fetchImpl: mockFetch })
    await expect(api.getSessions()).rejects.toMatchObject<Partial<ApiError>>({
      status: 403,
      message: 'Turn on Remote Mode first',
    })
  })

  it('resolves relative attachment URLs against base URL', async () => {
    const mockFetch = (async () =>
      new Response(
        JSON.stringify({
          attachment: {
            id: 'att_1',
            name: 'photo.png',
            mime: 'image/png',
            size: 123,
            url: '/api/uploads/att_1',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as typeof fetch
    const api = createApi({ baseUrl: 'https://mac.tail.ts.net/', token: 'tok', fetchImpl: mockFetch })
    const attachment = await api.upload(new File(['x'], 'photo.png', { type: 'image/png' }))
    expect(attachment.url).toBe('https://mac.tail.ts.net/api/uploads/att_1')
  })
})
