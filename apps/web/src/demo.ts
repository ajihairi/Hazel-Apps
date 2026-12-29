import type { HazelApi } from './api'
import type {
  Attachment,
  ContextUsage,
  HealthResponse,
  PermissionItem,
  RoomMessage,
  FileSuggestion,
  ModelSuggestion,
  RoomSnapshot,
  SendMessageInput,
  ServerEvent,
  SessionSuggestions,
  SessionSummary,
} from './types'

const SAMPLE_IMAGE =
  'data:image/svg+xml;charset=utf-8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 520">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#1b2a22"/>
          <stop offset="1" stop-color="#0b100d"/>
        </linearGradient>
      </defs>
      <rect width="900" height="520" fill="url(#g)"/>
      <circle cx="700" cy="120" r="190" fill="#A7E823" opacity="0.16"/>
      <path d="M190 106 L330 260 L190 414 L246 414 L386 260 L246 106 Z" fill="#A7E823"/>
      <path d="M516 420 H476 V330 H416 V270 H476 V100 H556 V420 Z" fill="#F5F8F2"/>
      <text x="92" y="476" fill="#9AA69C" font-family="monospace" font-size="20" letter-spacing="4">HAZELCHAT · MEDIA PREVIEW</text>
    </svg>`,
  )

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function now() {
  return Date.now()
}

export function createDemoApi(): HazelApi {
  let sessions: SessionSummary[] = [
    {
      id: 'ses_demo_build',
      title: 'Build HazelChat PWA',
      directory: '/Users/hamzhya/works/inari.id/Hazel-Apps',
      status: 'running',
      updatedAt: now() - 120_000,
      lastActivity: 'writing chat room components',
      agent: 'build',
      model: 'deepseek-v4.1-flash',
    },
    {
      id: 'ses_demo_logo',
      title: 'Review logo export',
      directory: '/Users/hamzhya/works/inari.id/Hazel-Apps/apps/monitor',
      status: 'needs_permission',
      updatedAt: now() - 360_000,
      lastActivity: 'awaiting permission to run build',
      agent: 'plan',
      model: 'claude-sonnet-4-5',
    },
    {
      id: 'ses_demo_vault',
      title: 'Uteuk vault cleanup',
      directory: '/Users/hamzhya/works/inari.id/uteuk-vault',
      status: 'idle',
      updatedAt: now() - 18 * 60_000,
      lastActivity: 'waiting for next prompt',
      agent: 'build',
      model: 'deepseek-v4.1-flash',
    },
  ]

  let permissions: PermissionItem[] = [
    {
      id: 'perm_demo_1',
      sessionId: 'ses_demo_logo',
      sessionTitle: 'Review logo export',
      title: 'Run build script',
      detail: 'Allow `bash apps/monitor/scripts/build-app.sh` in Hazel-Apps?',
      createdAt: now() - 300_000,
    },
  ]

  let messages: RoomMessage[] = [
    {
      id: 'msg_demo_1',
      sessionId: 'ses_demo_build',
      sessionTitle: 'Build HazelChat PWA',
      role: 'assistant',
      parts: [
        {
          kind: 'text',
          id: 'txt_demo_1',
          text: 'Welcome to HazelChat. One quiet room for every OpenCode session on your Mac. Tag a session below, type a prompt, or drop an image, video, or file into the composer.',
        },
        {
          kind: 'tool',
          id: 'tool_demo_1',
          name: 'preview',
          label: 'Media viewer ready',
          state: 'completed',
        },
      ],
      attachments: [
        {
          id: 'att_demo_card',
          name: 'hazelchat-preview.svg',
          mime: 'image/svg+xml',
          size: 1820,
          url: SAMPLE_IMAGE,
        },
      ],
      status: 'completed',
      createdAt: now() - 200_000,
    },
    {
      id: 'msg_demo_2',
      sessionId: 'ses_demo_vault',
      sessionTitle: 'Uteuk vault cleanup',
      role: 'user',
      text: 'Keep this demo simple — we just need basic chat, attachments, and media preview.',
      status: 'completed',
      createdAt: now() - 140_000,
    },
  ]

  const listeners = new Set<(event: ServerEvent) => void>()

  const emit = (event: ServerEvent) => {
    const cloned = clone(event)
    for (const listener of listeners) listener(cloned)
  }

  const upsert = (message: RoomMessage, broadcast = true) => {
    const index = messages.findIndex((item) => item.id === message.id)
    if (index >= 0) messages[index] = message
    else messages.push(message)
    if (broadcast) emit({ type: 'room.message.upserted', message })
  }

  const updateSession = (id: string, patch: Partial<SessionSummary>) => {
    const index = sessions.findIndex((item) => item.id === id)
    if (index < 0) return
    sessions[index] = { ...sessions[index], ...patch, updatedAt: now() }
    emit({ type: 'sessions.updated', sessions })
  }

  const addAssistantReply = (input: SendMessageInput) => {
    const session = sessions.find((item) => item.id === input.sessionId)
    const title = session?.title ?? 'OpenCode session'
    const userText = input.text.trim()
    const hasAttachments = (input.attachments?.length ?? 0) > 0

    const assistant: RoomMessage = {
      id: `msg_${crypto.randomUUID()}`,
      sessionId: input.sessionId,
      sessionTitle: title,
      role: 'assistant',
      parts: [],
      status: 'running',
      createdAt: now(),
    }
    upsert(assistant)

    const setParts = (parts: NonNullable<RoomMessage['parts']>, status: RoomMessage['status'] = 'running') => {
      assistant.parts = parts
      assistant.status = status
      upsert(assistant)
    }

    const firstText = userText
      ? `Reading your note for “${title}”: "${userText.length > 72 ? userText.slice(0, 72) + '…' : userText}"`
      : `Opening ${hasAttachments ? input.attachments.length : 'your'} attachment${input.attachments.length === 1 ? '' : 's'} in ${title}.`

    setTimeout(() => {
      setParts([
        { kind: 'text', id: 'part_1', text: firstText },
        {
          kind: 'tool',
          id: 'part_tool',
          name: 'workspace',
          label: hasAttachments ? 'Inspecting attached media' : 'Checking session context',
          state: 'running',
        },
      ])
    }, 320)

    setTimeout(() => {
      setParts([
        { kind: 'text', id: 'part_1', text: firstText },
        {
          kind: 'tool',
          id: 'part_tool',
          name: 'workspace',
          label: hasAttachments ? 'Inspecting attached media' : 'Checking session context',
          state: 'completed',
        },
        {
          kind: 'text',
          id: 'part_2',
          text: hasAttachments
            ? `Attachments look good — ${input.attachments.length} item${input.attachments.length === 1 ? '' : 's'} ready to pass to OpenCode. This is demo mode; pair the real daemon to stream an actual reply.`
            : 'Demo reply ready. Pair the Hazel daemon to stream a real response from this session, including live tool activity.',
        },
      ])
    }, 900)

    setTimeout(() => {
      setParts(
        [
          { kind: 'text', id: 'part_1', text: firstText },
          {
            kind: 'tool',
            id: 'part_tool',
            name: 'workspace',
            label: hasAttachments ? 'Inspecting attached media' : 'Checking session context',
            state: 'completed',
          },
          {
            kind: 'text',
            id: 'part_2',
            text: hasAttachments
              ? `Attachments look good — ${input.attachments.length} item${input.attachments.length === 1 ? '' : 's'} ready to pass to OpenCode. This is demo mode; pair the real daemon to stream an actual reply.`
              : 'Demo reply ready. Pair the Hazel daemon to stream a real response from this session, including live tool activity.',
          },
        ],
        'completed',
      )
      updateSession(input.sessionId, { status: 'idle', lastActivity: 'replied in demo mode' })
    }, 1300)
  }

  return {
    async health(): Promise<HealthResponse> {
      return { ok: true, opencodeConnected: true }
    },

    async pair() {
      return { token: 'demo-token' }
    },

    async getSessions() {
      return clone([...sessions].sort((a, b) => b.updatedAt - a.updatedAt))
    },

    async getContextUsage(sessionId): Promise<ContextUsage | null> {
      const session = sessions.find((item) => item.id === sessionId)
      if (!session) return null
      const count = messages.filter((message) => message.sessionId === sessionId).length
      const limit = 1_000_000
      const compactionTrigger = 850_000
      const used = Math.min(limit, 248_000 + count * 28_000)
      return {
        sessionId,
        used,
        limit,
        percent: Math.round((used / limit) * 100),
        compactionTrigger,
        compactionTriggerPercent: Math.round((compactionTrigger / limit) * 100),
        compacted: false,
        compactionCount: 0,
      }
    },

    async getSuggestions(_sessionId): Promise<SessionSuggestions> {
      return {
        commands: [
          { name: 'compact', description: 'Compact session context' },
          { name: 'new', description: 'Start a new session (terminal TUI)', terminalOnly: true },
          { name: 'sessions', description: 'Switch session (terminal TUI)', terminalOnly: true },
          { name: 'models', description: 'Choose model (terminal TUI)', terminalOnly: true },
          { name: 'help', description: 'Show commands (terminal TUI)', terminalOnly: true },
          { name: 'init', description: 'Guided AGENTS.md setup' },
          { name: 'review', description: 'Review changes [commit|branch|pr]' },
          { name: 'goal', description: 'Keep working until an objective is met' },
          { name: 'caveman', description: 'Activate caveman compression mode' },
          { name: 'uteuk.process', description: 'Process Inbox into PARA structure' },
          { name: 'uteuk.daily', description: "Update today's daily note" },
          { name: 'fal:generate-image', description: 'Generate an image from a prompt' },
        ],
        agents: [
          { id: 'build', name: 'Build', description: 'Default agent. Executes tools.', mode: 'primary' },
          { id: 'plan', name: 'Plan', description: 'Read-only planning agent.', mode: 'primary' },
          { id: 'explore', name: 'Explore', description: 'Read-only search agent.', mode: 'subagent' },
          { id: 'general', name: 'General', description: 'General-purpose agent.', mode: 'subagent' },
          { id: 'cavecrew-builder', name: 'builder', description: 'Surgical 1-2 file edits.', mode: 'primary' },
        ],
        skills: [
          { id: 'opencode', name: 'OpenCode', description: 'OpenCode usage and configuration' },
          { id: 'brainstorming', name: 'Brainstorming', description: 'Explore ideas before building' },
          { id: 'test-driven-development', name: 'TDD', description: 'Test-first implementation' },
          { id: 'systematic-debugging', name: 'Debugging', description: 'Debug bugs systematically' },
          { id: 'image', name: 'Image', description: 'Image prompt generation' },
        ],
      }
    },

    async getModels(_sessionId): Promise<ModelSuggestion[]> {
      return [
        { id: 'deepseek-v4.1-flash', providerID: 'opencode-go', name: 'DeepSeek V4.1 Flash 1214' },
        { id: 'deepseek-v4.1-pro', providerID: 'opencode-go', name: 'DeepSeek V4.1 Pro' },
        { id: 'claude-sonnet-4-5', providerID: 'anthropic', name: 'Claude Sonnet 4.5' },
        { id: 'gpt-5', providerID: 'openai', name: 'GPT-5' },
      ]
    },

    async switchModel(sessionId, model) {
      const index = sessions.findIndex((item) => item.id === sessionId)
      if (index < 0) throw new Error('Session not found')
      sessions[index] = { ...sessions[index], model: model.id, updatedAt: now() }
      emit({ type: 'sessions.updated', sessions })
    },

    async switchAgent(sessionId, agent) {
      const index = sessions.findIndex((item) => item.id === sessionId)
      if (index < 0) throw new Error('Session not found')
      sessions[index] = { ...sessions[index], agent, updatedAt: now() }
      emit({ type: 'sessions.updated', sessions })
    },

    async getPushKey() {
      return ''
    },

    async subscribePush() {},

    async unsubscribePush() {},

    async sendTestPush() {},

    async findFiles(sessionId, query): Promise<FileSuggestion[]> {
      const session = sessions.find((item) => item.id === sessionId)
      const root = session?.directory || '/workspace'
      const q = query.toLowerCase()
      return [
        'README.md',
        'package.json',
        'docs/HAZEL-APPS.md',
        'apps/web/src/App.tsx',
        'apps/web/src/components/Composer.tsx',
        'apps/web/src/styles.css',
        'apps/daemon/src/coordinator.ts',
        'apps/daemon/src/opencode.ts',
      ]
        .filter((path) => path.toLowerCase().includes(q))
        .map((path) => ({ path: `${root}/${path}`, type: 'file' as const }))
    },

    async getRoom(): Promise<RoomSnapshot> {
      return clone({ messages: [...messages], permissions: [...permissions] })
    },

    async sendMessage(input) {
      if (!sessions.some((session) => session.id === input.sessionId)) {
        throw new Error('Session not found')
      }
      const session = sessions.find((item) => item.id === input.sessionId)!
      const userMessage: RoomMessage = {
        id: `msg_${crypto.randomUUID()}`,
        clientMessageId: input.clientMessageId,
        sessionId: input.sessionId,
        sessionTitle: session.title,
        role: 'user',
        text: input.text,
        attachments: input.attachments,
        status: 'completed',
        createdAt: now(),
      }
      upsert(userMessage)
      updateSession(input.sessionId, {
        status: 'running',
        lastActivity: input.text.trim() ? 'processing your prompt' : 'processing attachments',
      })
      addAssistantReply(input)
      return clone(userMessage)
    },

    async upload(file) {
      const attachment: Attachment = {
        id: `att_${crypto.randomUUID()}`,
        name: file.name,
        mime: file.type || 'application/octet-stream',
        size: file.size,
        url: URL.createObjectURL(file),
      }
      return attachment
    },

    async replyPermission(sessionId, requestId, decision) {
      permissions = permissions.filter((item) => item.id !== requestId)
      emit({ type: 'permissions.updated', permissions })
      updateSession(sessionId, {
        status: decision === 'reject' ? 'idle' : 'running',
        lastActivity: decision === 'reject' ? 'permission denied' : 'permission granted',
      })
    },

    async streamEvents(onEvent, signal) {
      listeners.add(onEvent)
      if (signal?.aborted) {
        listeners.delete(onEvent)
        return
      }
      await new Promise<void>((resolve) => {
        const finish = () => {
          listeners.delete(onEvent)
          resolve()
        }
        signal?.addEventListener('abort', finish, { once: true })
      })
    },
  }
}
