export type SessionStatus = 'running' | 'idle' | 'needs_permission' | 'unknown'

export interface SessionSummary {
  id: string
  title: string
  directory: string
  status: SessionStatus
  updatedAt: number
  lastActivity?: string | null
  agent?: string | null
  model?: string | null
}

export interface TextPart {
  kind: 'text'
  id: string
  text: string
}

export interface ActivityPart {
  kind: 'tool'
  id: string
  name: string
  label: string
  state: 'running' | 'completed' | 'failed'
}

export type TurnPart = TextPart | ActivityPart

export interface Attachment {
  id: string
  name: string
  mime: string
  size: number
  url: string
}

export interface RoomMessage {
  id: string
  clientMessageId?: string | null
  sessionId: string
  sessionTitle: string
  role: 'user' | 'assistant'
  text?: string | null
  parts?: TurnPart[]
  attachments?: Attachment[]
  status: 'queued' | 'running' | 'completed' | 'failed'
  createdAt: number
  openCodeMessageId?: string | null
}

export interface CommandSuggestion {
  name: string
  description?: string | null
  terminalOnly?: boolean
}

export interface AgentSuggestion {
  id: string
  name: string
  description?: string | null
  mode?: string | null
}

export interface SkillSuggestion {
  id: string
  name: string
  description?: string | null
}

export interface FileSuggestion {
  path: string
  type: 'file' | 'directory'
}

export interface PushSubscriptionPayload {
  endpoint: string
  expirationTime?: number | null
  keys: {
    p256dh: string
    auth: string
  }
}

export interface ModelSuggestion {
  id: string
  providerID: string
  name: string
}

export interface SessionSuggestions {
  commands: CommandSuggestion[]
  agents: AgentSuggestion[]
  skills: SkillSuggestion[]
}

export interface ContextUsage {
  sessionId: string
  used: number
  limit: number
  percent: number
  compactionTrigger: number
  compactionTriggerPercent: number
  compacted: boolean
  compactionCount: number
}

export interface PermissionItem {
  id: string
  sessionId: string
  sessionTitle: string
  title: string
  detail?: string | null
  createdAt: number
}

export type ServerEvent =
  | { type: 'sessions.updated'; sessions: SessionSummary[] }
  | { type: 'permissions.updated'; permissions: PermissionItem[] }
  | { type: 'room.snapshot'; messages: RoomMessage[]; permissions: PermissionItem[] }
  | { type: 'room.message.upserted'; message: RoomMessage }
  | { type: 'room.message.removed'; id: string }

export interface SendMessageInput {
  sessionId: string
  text: string
  clientMessageId: string
  attachments: Attachment[]
}

export interface RoomSnapshot {
  messages: RoomMessage[]
  permissions: PermissionItem[]
}

export interface HealthResponse {
  ok: boolean
  opencodeConnected?: boolean
}
