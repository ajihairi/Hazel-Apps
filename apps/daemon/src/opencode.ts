import { OpenCode } from "@opencode/client";
import { Service } from "@opencode/client/service";
import type {
  AgentSuggestion,
  CommandSuggestion,
  ContextUsage,
  FileSuggestion,
  ModelSuggestion,
  OpenCodeCommandInput,
  OpenCodeEvent,
  OpenCodePromptAgent,
  OpenCodePromptFile,
  OpenCodePromptResult,
  OpenCodePromptSkill,
  PermissionItem,
  SessionSummary,
  SkillSuggestion,
} from "./types";

export type {
  AgentSuggestion,
  CommandSuggestion,
  FileSuggestion,
  ModelSuggestion,
  OpenCodeCommandInput,
  OpenCodeEvent,
  OpenCodePromptAgent,
  OpenCodePromptFile,
  OpenCodePromptResult,
  OpenCodePromptSkill,
  SkillSuggestion,
} from "./types";

export class OpenCodeUnavailableError extends Error {
  constructor(message = "OpenCode service unavailable", options?: { cause?: unknown }) {
    super(message, options);
    this.name = "OpenCodeUnavailableError";
  }
}

export interface OpenCodeAdapter {
  discover(): Promise<void>;
  isConnected(): boolean;
  listSessions(): Promise<SessionSummary[]>;
  prompt(input: {
    sessionID: string;
    text: string;
    id?: string;
    files?: OpenCodePromptFile[];
    agents?: OpenCodePromptAgent[];
    skills?: OpenCodePromptSkill[];
  }): Promise<OpenCodePromptResult>;
  listPermissions(): Promise<PermissionItem[]>;
  replyPermission(input: { sessionID: string; requestID: string; decision: "once" | "always" | "reject" }): Promise<void>;
  listMessages(sessionID: string): Promise<Array<Record<string, unknown>>>;
  subscribe(signal: AbortSignal): AsyncIterable<OpenCodeEvent>;
  getContextUsage?(sessionID: string): Promise<ContextUsage | null>;
  listCommands?(directory: string): Promise<CommandSuggestion[]>;
  listAgents?(directory: string): Promise<AgentSuggestion[]>;
  listSkills?(directory: string): Promise<SkillSuggestion[]>;
  findFiles?(directory: string, query: string): Promise<FileSuggestion[]>;
  command?(input: OpenCodeCommandInput): Promise<void>;
  compact?(sessionID: string): Promise<void>;
  listModels?(directory: string): Promise<ModelSuggestion[]>;
  switchModel?(input: { sessionID: string; model: { id: string; providerID: string; variant?: string } }): Promise<void>;
  switchAgent?(input: { sessionID: string; agent: string }): Promise<void>;
}

interface RawContextUsage {
  estimatedTotal?: number;
  compacted?: boolean;
  compactionCount?: number;
  window?: {
    measured?: number;
    limit?: number;
    compactionTrigger?: number;
  };
}

export function normalizeContextUsage(sessionID: string, raw: RawContextUsage | null | undefined): ContextUsage | null {
  const limit = raw?.window?.limit ?? 0;
  if (!raw || limit <= 0) return null;
  const used = Math.max(raw.estimatedTotal ?? 0, raw.window?.measured ?? 0);
  const trigger = raw.window?.compactionTrigger ?? Math.round(limit * 0.85);
  return {
    sessionId: sessionID,
    used,
    limit,
    percent: Math.min(100, Math.round((used / limit) * 100)),
    compactionTrigger: trigger,
    compactionTriggerPercent: Math.min(100, Math.round((trigger / limit) * 100)),
    compacted: Boolean(raw.compacted),
    compactionCount: raw.compactionCount ?? 0,
  };
}

interface RawSession {
  id: string;
  title?: string;
  location?: { directory?: string };
  time?: { updated?: number; created?: number };
  agent?: string;
  model?: { id?: string } | string;
}

interface RawPermission {
  id: string;
  sessionID: string;
  action?: string;
  resources?: string[];
  message?: string;
  sessionTitle?: string;
}

interface RawSessionList {
  data: RawSession[];
}

interface RawPermissionList {
  data: RawPermission[];
}

interface RawCommandList {
  data: Array<{ name?: string; description?: string }>;
}

interface RawAgentList {
  data: Array<{ id?: string; name?: string; description?: string; mode?: string; hidden?: boolean }>;
}

interface RawLocationInput {
  location?: { directory?: string };
}

interface RawSkillList {
  data: Array<{ id?: string; name?: string; description?: string }>;
}

interface RawFileList {
  data: Array<{ path?: string; type?: string }>;
}

export interface TestOpenCodeClient {
  session?: {
    list?: () => Promise<RawSessionList>;
    active?: () => Promise<Record<string, { type?: string }>>;
    prompt?: (input: {
      sessionID: string;
      text: string;
      id?: string;
      files?: OpenCodePromptFile[];
      agents?: OpenCodePromptAgent[];
      skills?: OpenCodePromptSkill[];
    }) => Promise<OpenCodePromptResult>;
    command?: (input: OpenCodeCommandInput) => Promise<void>;
    compact?: (input: { sessionID: string }) => Promise<unknown>;
    switchModel?: (input: { sessionID: string; model: { id: string; providerID: string; variant?: string } }) => Promise<void>;
    switchAgent?: (input: { sessionID: string; agent: string }) => Promise<void>;
  };
  model?: {
    list?: (input?: RawLocationInput) => Promise<{ data: Array<{ id?: string; modelID?: string; providerID?: string; name?: string; type?: string; enabled?: boolean }> }>;
  };
  command?: {
    list?: (input?: RawLocationInput) => Promise<RawCommandList>;
  };
  agent?: {
    list?: (input?: RawLocationInput) => Promise<RawAgentList>;
  };
  skill?: {
    list?: (input?: RawLocationInput) => Promise<RawSkillList>;
  };
  file?: {
    find?: (input: RawLocationInput & { query: string; type?: "file" | "directory"; limit?: number }) => Promise<RawFileList>;
  };
  permission?: {
    request?: { list?: (input: Record<string, never>) => Promise<RawPermissionList> };
    reply?: (input: { sessionID: string; requestID: string; decision: "once" | "always" | "reject" }) => Promise<void>;
  };
  message?: {
    list?: (input: { sessionID: string }) => Promise<{ data?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>>;
  };
  event?: {
    subscribe?: (options?: { signal?: AbortSignal }) => AsyncIterable<Record<string, unknown>>;
  };
  contextUsage?: (input: { sessionID: string }) => Promise<RawContextUsage>;
}

function rawModelID(model: RawSession["model"]): string | null {
  if (typeof model === "string") return model || null;
  if (model && typeof model === "object" && typeof model.id === "string" && model.id) return model.id;
  return null;
}

function mapPermission(raw: RawPermission): PermissionItem {
  const sessionId = String(raw.sessionID);
  const resources = Array.isArray(raw.resources) ? raw.resources.filter((r): r is string => typeof r === "string") : [];
  return {
    id: String(raw.id),
    sessionId,
    sessionTitle: typeof raw.sessionTitle === "string" && raw.sessionTitle ? raw.sessionTitle : sessionId,
    title: raw.action || raw.message || "Permission request",
    detail: resources.length > 0 ? resources.join(", ") : raw.message ?? null,
    createdAt: Date.now(),
  };
}

export function createAdapterForTest(client: TestOpenCodeClient): OpenCodeAdapter {
  let connected = true;
  return {
    async discover() {
      connected = true;
    },
    isConnected() {
      return connected;
    },
    async listSessions() {
      const emptyList: RawSessionList = { data: [] };
      const emptyActive: Record<string, { type?: string }> = {};
      const [listResult, activeMap] = await Promise.all([
        client.session?.list?.() ?? Promise.resolve(emptyList),
        client.session?.active?.() ?? Promise.resolve(emptyActive),
      ]);
      return (listResult?.data ?? [])
        .map((session): SessionSummary => ({
          id: String(session.id),
          title: session.title || "(untitled)",
          directory: session.location?.directory ?? "",
          status: activeMap[String(session.id)]?.type === "running" ? "running" : "idle",
          updatedAt: session.time?.updated ?? 0,
          lastActivity: null,
          agent: typeof session.agent === "string" && session.agent ? session.agent : null,
          model: rawModelID(session.model),
        }))
        .sort((a, b) => b.updatedAt - a.updatedAt);
    },
    async prompt(input) {
      if (!client.session?.prompt) throw new OpenCodeUnavailableError("prompt unavailable");
      return client.session.prompt(input);
    },
    async listCommands(directory) {
      const result = await (client.command?.list?.({ location: { directory } }) ?? Promise.resolve({ data: [] }));
      return (result?.data ?? [])
        .filter((item): item is { name: string; description?: string } => typeof item.name === "string" && item.name.length > 0)
        .map((item) => ({ name: item.name, description: item.description ?? null }));
    },
    async listAgents(directory) {
      const result = await (client.agent?.list?.({ location: { directory } }) ?? Promise.resolve({ data: [] }));
      return (result?.data ?? [])
        .filter((item) => !item.hidden && typeof item.id === "string" && item.id.length > 0)
        .map((item) => ({
          id: String(item.id),
          name: item.name || String(item.id),
          description: item.description ?? null,
          mode: item.mode ?? null,
        }));
    },
    async listSkills(directory) {
      if (!client.skill?.list) return [];
      const result = await client.skill.list({ location: { directory } });
      return (result?.data ?? [])
        .filter((item): item is { id: string; name?: string; description?: string } => typeof item.id === "string" && item.id.length > 0)
        .map((item) => ({ id: item.id, name: item.name || item.id, description: item.description ?? null }));
    },
    async findFiles(directory, query) {
      if (!client.file?.find) return [];
      const result = await client.file.find({ location: { directory }, query, type: "file", limit: 20 });
      return (result?.data ?? [])
        .filter((item): item is { path: string; type?: string } => typeof item.path === "string" && item.path.length > 0)
        .map((item) => ({ path: item.path, type: item.type === "directory" ? "directory" : "file" }));
    },
    async command(input) {
      if (!client.session?.command) throw new OpenCodeUnavailableError("command unavailable");
      await client.session.command(input);
    },
    async compact(sessionID) {
      if (!client.session?.compact) throw new OpenCodeUnavailableError("compact unavailable");
      await client.session.compact({ sessionID });
    },
    async listModels(directory) {
      if (!client.model?.list) return [];
      const result = await client.model.list({ location: { directory } });
      return (result?.data ?? [])
        .filter((item) => item.enabled !== false && (item.modelID ?? item.id))
        .map((item) => ({
          id: String(item.modelID ?? item.id),
          providerID: String(item.providerID ?? ""),
          name: item.name || String(item.modelID ?? item.id),
        }));
    },
    async switchModel(input) {
      if (!client.session?.switchModel) throw new OpenCodeUnavailableError("switchModel unavailable");
      await client.session.switchModel(input);
    },
    async switchAgent(input) {
      if (!client.session?.switchAgent) throw new OpenCodeUnavailableError("switchAgent unavailable");
      await client.session.switchAgent(input);
    },
    async listPermissions() {
      const result = await (client.permission?.request?.list?.({}) ?? Promise.resolve({ data: [] }));
      return (result?.data ?? []).map(mapPermission);
    },
    async replyPermission(input) {
      if (!client.permission?.reply) throw new OpenCodeUnavailableError("replyPermission unavailable");
      await client.permission.reply(input);
    },
    async listMessages(sessionID) {
      const result = await (client.message?.list?.({ sessionID }) ?? Promise.resolve([]));
      if (Array.isArray(result)) return result;
      return result?.data ?? [];
    },
    async getContextUsage(sessionID) {
      if (!client.contextUsage) return null;
      try {
        return normalizeContextUsage(sessionID, await client.contextUsage({ sessionID }));
      } catch {
        return null;
      }
    },
    async *subscribe(signal) {
      if (!client.event?.subscribe) throw new OpenCodeUnavailableError("event stream unavailable");
      for await (const raw of client.event.subscribe({ signal })) {
        yield {
          id: String(raw.id ?? ""),
          type: String(raw.type ?? ""),
          created: typeof raw.created === "number" ? raw.created : 0,
          data:
            raw.data && typeof raw.data === "object" && !Array.isArray(raw.data)
              ? (raw.data as Record<string, unknown>)
              : {},
        };
      }
    },
  };
}

export function createLiveAdapter(): OpenCodeAdapter {
  let client: ReturnType<typeof OpenCode.make> | null = null;
  let connected = false;

  const requireClient = (): ReturnType<typeof OpenCode.make> => {
    if (!client) throw new OpenCodeUnavailableError();
    return client;
  };

  return {
    async discover() {
      try {
        const endpoint = await Service.discover({ version: "2.6.7" });
        if (!endpoint) throw new OpenCodeUnavailableError("OpenCode service not found");
        const authHeaders = Service.headers(endpoint) ?? {};
        client = OpenCode.make({ baseUrl: endpoint.url, headers: authHeaders });
        connected = true;
      } catch (err) {
        client = null;
        connected = false;
        if (err instanceof OpenCodeUnavailableError) throw err;
        throw new OpenCodeUnavailableError("OpenCode service discovery failed", { cause: err });
      }
    },
    isConnected() {
      return connected;
    },
    async listSessions() {
      const current = requireClient();
      const [listResult, activeMap] = await Promise.all([current.session.list(), current.session.active()]);
      const active = activeMap as Record<string, { type?: string } | undefined>;
      return (listResult?.data ?? [])
        .map((session): SessionSummary => ({
          id: String(session.id),
          title: session.title || "(untitled)",
          directory: session.location?.directory ?? "",
          status: active[String(session.id)]?.type === "running" ? "running" : "idle",
          updatedAt: session.time?.updated ?? 0,
          lastActivity: null,
          agent: typeof session.agent === "string" && session.agent ? session.agent : null,
          model: rawModelID(session.model),
        }))
        .sort((a, b) => b.updatedAt - a.updatedAt);
    },
    async prompt(input) {
      const current = requireClient();
      const result = await current.session.prompt({
        sessionID: input.sessionID,
        text: input.text,
        id: input.id,
        files: input.files,
        agents: input.agents,
        skills: input.skills,
      });
      return result as unknown as OpenCodePromptResult;
    },
    async listCommands(directory) {
      const current = requireClient();
      const result = await current.command.list({ location: { directory } });
      return (result?.data ?? [])
        .filter((item): item is { name: string; description?: string } => typeof item.name === "string" && item.name.length > 0)
        .map((item) => ({ name: item.name, description: item.description ?? null }));
    },
    async listAgents(directory) {
      const current = requireClient();
      const result = await current.agent.list({ location: { directory } });
      return (result?.data ?? [])
        .filter((item) => !item.hidden && typeof item.id === "string" && item.id.length > 0)
        .map((item) => ({
          id: String(item.id),
          name: item.name || String(item.id),
          description: item.description ?? null,
          mode: item.mode ?? null,
        }));
    },
    async listSkills(directory) {
      const current = requireClient();
      const result = await current.skill.list({ location: { directory } });
      return (result?.data ?? [])
        .filter((item) => typeof item.id === "string" && item.id.length > 0)
        .map((item) => ({
          id: String(item.id),
          name: item.name || String(item.id),
          description: item.description ?? null,
        }));
    },
    async findFiles(directory, query) {
      const current = requireClient();
      const result = await current.file.find({
        location: { directory },
        query,
        type: "file",
        limit: 20,
      });
      return (result?.data ?? [])
        .filter((item) => typeof item.path === "string" && item.path.length > 0)
        .map((item) => ({
          path: String(item.path),
          type: item.type === "directory" ? ("directory" as const) : ("file" as const),
        }));
    },
    async command(input) {
      const current = requireClient();
      await current.session.command(input);
    },
    async compact(sessionID) {
      const current = requireClient();
      await current.session.compact({ sessionID });
    },
    async listModels(directory) {
      const current = requireClient();
      const result = await current.model.list({ location: { directory } });
      return (result?.data ?? [])
        .filter((item) => item.enabled !== false && (item.modelID || item.id) && (!item.type || item.type === "chat"))
        .map((item) => ({
          id: String(item.modelID ?? item.id),
          providerID: String(item.providerID ?? ""),
          name: item.name || String(item.modelID ?? item.id),
        }));
    },
    async switchModel(input) {
      const current = requireClient();
      await current.session.switchModel(input);
    },
    async switchAgent(input) {
      const current = requireClient();
      await current.session.switchAgent(input);
    },
    async listPermissions() {
      const current = requireClient();
      const result = await current.permission.request.list({});
      return (result?.data ?? []).map((item) =>
        mapPermission(item as unknown as RawPermission),
      );
    },
    async replyPermission(input) {
      const current = requireClient();
      await current.permission.reply(input);
    },
    async listMessages(sessionID) {
      const current = requireClient();
      const result = await current.message.list({ sessionID });
      return (result?.data ?? []) as unknown as Array<Record<string, unknown>>;
    },
    async getContextUsage(sessionID) {
      const current = requireClient();
      try {
        const raw = await current.experimental.session.contextUsage({ sessionID });
        return normalizeContextUsage(sessionID, raw as unknown as RawContextUsage);
      } catch {
        return null;
      }
    },
    async *subscribe(signal) {
      const current = requireClient();
      for await (const raw of current.event.subscribe({ signal })) {
        const event = raw as unknown as Record<string, unknown>;
        const data = event.data;
        yield {
          id: String(event.id ?? ""),
          type: String(event.type ?? ""),
          created: typeof event.created === "number" ? event.created : 0,
          data: data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {},
        };
      }
    },
  };
}
