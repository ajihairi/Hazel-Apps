import { existsSync } from "node:fs";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { EventHub } from "./event-hub";
import type { OpenCodeAdapter, OpenCodePromptFile } from "./opencode";
import type { RoomProjector } from "./room-projector";
import type { RoomStore } from "./room-store";
import type { SessionMonitor } from "./session-monitor";
import type {
  AgentSuggestion,
  Attachment,
  CommandSuggestion,
  FileSuggestion,
  OpenCodePromptAgent,
  OpenCodePromptSkill,
  ModelSuggestion,
  RoomMessage,
  SessionSuggestions,
  SkillSuggestion,
} from "./types";
import type { UploadStore } from "./uploads";

export const MAX_MESSAGE_ATTACHMENTS = 10;

export class SessionNotFoundError extends Error {
  constructor(sessionId: string) {
    super(`session not found: ${sessionId}`);
    this.name = "SessionNotFoundError";
  }
}

export class AttachmentNotFoundError extends Error {
  constructor(attachmentId: string) {
    super(`attachment not found: ${attachmentId}`);
    this.name = "AttachmentNotFoundError";
  }
}

export class AttachmentLimitError extends Error {
  constructor(limit = MAX_MESSAGE_ATTACHMENTS) {
    super(`too many attachments (max ${limit})`);
    this.name = "AttachmentLimitError";
  }
}

export class EmptyMessageError extends Error {
  constructor() {
    super("message text or attachments required");
    this.name = "EmptyMessageError";
  }
}

export class CommandUnavailableError extends Error {
  constructor(name: string) {
    super(`/${name} is only available in the terminal TUI`);
    this.name = "CommandUnavailableError";
  }
}

export interface CoordinatorDeps {
  adapter: OpenCodeAdapter;
  monitor: SessionMonitor;
  projector: RoomProjector;
  store: RoomStore;
  hub: EventHub;
  uploads: UploadStore;
  clock?: () => number;
  backoff?: { initialMs?: number; maxMs?: number };
}

const COMPACT_COMMAND: CommandSuggestion = {
  name: "compact",
  description: "Compact session context",
};

const TERMINAL_COMMANDS: CommandSuggestion[] = [
  { name: "new", description: "Start a new session (terminal TUI)", terminalOnly: true },
  { name: "sessions", description: "Switch session (terminal TUI)", terminalOnly: true },
  { name: "models", description: "Choose model (terminal TUI)", terminalOnly: true },
  { name: "model", description: "Set model (terminal TUI)", terminalOnly: true },
  { name: "agent", description: "Switch agent (terminal TUI)", terminalOnly: true },
  { name: "skills", description: "Browse skills (terminal TUI)", terminalOnly: true },
  { name: "fork", description: "Fork session (terminal TUI)", terminalOnly: true },
  { name: "export", description: "Export session (terminal TUI)", terminalOnly: true },
  { name: "editor", description: "Open editor (terminal TUI)", terminalOnly: true },
  { name: "help", description: "Show commands (terminal TUI)", terminalOnly: true },
  { name: "exit", description: "Exit OpenCode (terminal TUI)", terminalOnly: true },
];

interface CollectedMentions {
  agents: OpenCodePromptAgent[];
  skills: OpenCodePromptSkill[];
  files: OpenCodePromptFile[];
}

function collectMentions(
  text: string,
  directory: string,
  agents: AgentSuggestion[],
  skills: SkillSuggestion[],
): CollectedMentions {
  const result: CollectedMentions = { agents: [], skills: [], files: [] };
  if (!text.includes("@")) return result;
  const agentById = new Map(agents.map((agent) => [agent.id.toLowerCase(), agent]));
  const agentByName = new Map(agents.map((agent) => [agent.name.toLowerCase(), agent]));
  const skillById = new Map(skills.map((skill) => [skill.id.toLowerCase(), skill]));
  const skillByName = new Map(skills.map((skill) => [skill.name.toLowerCase(), skill]));
  const seenAgents = new Set<string>();
  const seenSkills = new Set<string>();
  const seenFiles = new Set<string>();
  const baseDir = directory ? resolve(directory) : "";
  const pattern = /(^|\s)@([^\s@]+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const token = match[2].replace(/[.,;:!?)]+$/, "");
    if (!token) continue;
    const start = match.index + match[1].length;
    const end = start + token.length + 1;
    const mention = { start, end, text: `@${token}` };
    const key = token.toLowerCase();
    const agent = agentById.get(key) ?? agentByName.get(key);
    if (agent) {
      if (!seenAgents.has(agent.id)) {
        seenAgents.add(agent.id);
        result.agents.push({ name: agent.id, mention });
      }
      continue;
    }
    const skill = skillById.get(key) ?? skillByName.get(key);
    if (skill) {
      if (!seenSkills.has(skill.id)) {
        seenSkills.add(skill.id);
        result.skills.push({ id: skill.id, mention });
      }
      continue;
    }
    if (!baseDir) continue;
    const candidate = resolve(baseDir, token);
    if (!candidate.startsWith(`${baseDir}${sep}`) || !existsSync(candidate)) continue;
    if (seenFiles.has(candidate)) continue;
    seenFiles.add(candidate);
    result.files.push({ uri: pathToFileURL(candidate).href, name: token, mention });
  }
  return result;
}

function mergeFiles(base: OpenCodePromptFile[], extra: OpenCodePromptFile[]): OpenCodePromptFile[] {
  const seen = new Set(base.map((file) => file.uri));
  return [...base, ...extra.filter((file) => !seen.has(file.uri))];
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted || ms <= 0) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

export class Coordinator {
  private readonly adapter: OpenCodeAdapter;
  private readonly monitor: SessionMonitor;
  private readonly projector: RoomProjector;
  private readonly store: RoomStore;
  private readonly hub: EventHub;
  private readonly uploads: UploadStore;
  private readonly clock: () => number;
  private readonly initialBackoffMs: number;
  private readonly maxBackoffMs: number;

  private controller: AbortController | null = null;
  private connected = false;
  private loopPromise: Promise<void> | null = null;

  constructor(deps: CoordinatorDeps) {
    this.adapter = deps.adapter;
    this.monitor = deps.monitor;
    this.projector = deps.projector;
    this.store = deps.store;
    this.hub = deps.hub;
    this.uploads = deps.uploads;
    this.clock = deps.clock ?? (() => Date.now());
    this.initialBackoffMs = deps.backoff?.initialMs ?? 1000;
    this.maxBackoffMs = deps.backoff?.maxMs ?? 30000;
  }

  async start(): Promise<void> {
    if (this.controller) return;
    const controller = new AbortController();
    this.controller = controller;
    this.connected = false;
    try {
      await this.adapter.discover();
      await this.monitor.refresh();
      this.connected = true;
    } catch {
      this.connected = false;
    }
    this.loopPromise = this.runLoop(controller.signal).catch(() => {});
  }

  stop(): void {
    this.controller?.abort();
    this.controller = null;
    this.connected = false;
  }

  isConnected(): boolean {
    return this.connected && this.adapter.isConnected();
  }

  async sendMessage(input: {
    sessionId: string;
    text: string;
    clientMessageId: string;
    attachments?: Attachment[];
  }): Promise<RoomMessage> {
    const existing = this.store.getUserByClientMessageId(input.clientMessageId);
    if (existing && existing.status !== "failed") return existing;

    const session = this.monitor.getSessions().find((item) => item.id === input.sessionId);
    if (!session) throw new SessionNotFoundError(input.sessionId);

    const attachments = existing ? (existing.attachments ?? []) : (input.attachments ?? []);
    if (attachments.length > MAX_MESSAGE_ATTACHMENTS) throw new AttachmentLimitError();
    const text = existing ? (existing.text ?? "") : typeof input.text === "string" ? input.text : "";
    if (!text.trim() && attachments.length === 0) throw new EmptyMessageError();

    const files: OpenCodePromptFile[] = [];
    const storedAttachments: Attachment[] = [];
    for (const attachment of attachments) {
      const id = typeof attachment?.id === "string" ? attachment.id : "";
      const record = id ? await this.uploads.get(id) : null;
      if (!record) throw new AttachmentNotFoundError(id || String(attachment?.id));
      files.push({ uri: pathToFileURL(record.path).href, name: record.name });
      storedAttachments.push(attachment);
    }

    const startedAt = this.clock();
    let message: RoomMessage;
    if (existing) {
      message =
        this.store.updateMessage(existing.id, { status: "queued", openCodeMessageId: null }) ??
        existing;
    } else {
      message = this.store.createUserMessage({
        clientMessageId: input.clientMessageId,
        sessionId: input.sessionId,
        sessionTitle: session.title,
        text,
        openCodeMessageId: null,
        createdAt: startedAt,
        attachments: storedAttachments,
      });
    }
    this.hub.publish({ type: "room.message.upserted", message });

    const promptId = `msg_${input.clientMessageId.replace(/[^A-Za-z0-9]/g, "")}`;
    try {
      const slash = /^\/([A-Za-z0-9][A-Za-z0-9._:-]*)(?:\s+([\s\S]*))?$/.exec(text.trim());
      let commandName: string | null = null;
      let commandArgs = "";
      if (slash) {
        const name = slash[1];
        commandArgs = slash[2]?.trim() ?? "";
        if (name === "compact" && this.adapter.compact) {
          commandName = name;
        } else if (this.adapter.command) {
          const commands = await this.listCommands(session.directory);
          if (commands.some((command) => command.name === name)) commandName = name;
        }
        if (!commandName && TERMINAL_COMMANDS.some((command) => command.name === name)) {
          throw new CommandUnavailableError(name);
        }
      }

      let openCodeMessageId: string | null = null;
      if (commandName === "compact") {
        await this.adapter.compact?.(input.sessionId);
      } else if (commandName) {
        const mentions = commandArgs.includes("@")
          ? collectMentions(
              commandArgs,
              session.directory,
              await this.listAgents(session.directory),
              await this.listSkills(session.directory),
            )
          : { agents: [], skills: [], files: [] };
        const commandFiles = mergeFiles(files, mentions.files);
        await this.adapter.command?.({
          sessionID: input.sessionId,
          name: commandName,
          text: commandArgs,
          ...(commandFiles.length > 0 ? { files: commandFiles } : {}),
          ...(mentions.agents.length > 0 ? { agents: mentions.agents } : {}),
          ...(mentions.skills.length > 0 ? { skills: mentions.skills } : {}),
        });
      } else {
        const mentions = text.includes("@")
          ? collectMentions(
              text,
              session.directory,
              await this.listAgents(session.directory),
              await this.listSkills(session.directory),
            )
          : { agents: [], skills: [], files: [] };
        const promptFiles = mergeFiles(files, mentions.files);
        const result = await this.adapter.prompt({
          sessionID: input.sessionId,
          text,
          id: promptId,
          ...(promptFiles.length > 0 ? { files: promptFiles } : {}),
          ...(mentions.agents.length > 0 ? { agents: mentions.agents } : {}),
          ...(mentions.skills.length > 0 ? { skills: mentions.skills } : {}),
        });
        openCodeMessageId = result.id;
      }

      const updated =
        this.store.updateMessage(message.id, {
          status: "running",
          openCodeMessageId,
        }) ?? message;
      this.projector.registerPrompt({
        userMessageId: message.id,
        sessionId: input.sessionId,
        openCodeMessageId,
        startedAt,
      });
      this.hub.publish({ type: "room.message.upserted", message: updated });
      return updated;
    } catch (err) {
      const failed = this.store.updateMessage(message.id, { status: "failed" }) ?? message;
      this.hub.publish({ type: "room.message.upserted", message: failed });
      throw err;
    }
  }

  async getSuggestions(sessionId: string): Promise<SessionSuggestions> {
    const session = this.monitor.getSessions().find((item) => item.id === sessionId);
    if (!session) throw new SessionNotFoundError(sessionId);
    const [commands, agents, skills] = await Promise.all([
      this.listCommands(session.directory),
      this.listAgents(session.directory),
      this.listSkills(session.directory),
    ]);
    const builtinNames = new Set([COMPACT_COMMAND.name, ...TERMINAL_COMMANDS.map((command) => command.name)]);
    const commandList = [
      COMPACT_COMMAND,
      ...TERMINAL_COMMANDS,
      ...commands.filter((command) => !builtinNames.has(command.name)),
    ];
    return { commands: commandList, agents, skills };
  }

  async getModels(sessionId: string): Promise<ModelSuggestion[]> {
    const session = this.monitor.getSessions().find((item) => item.id === sessionId);
    if (!session) throw new SessionNotFoundError(sessionId);
    if (!this.adapter.listModels) return [];
    try {
      return await this.adapter.listModels(session.directory);
    } catch {
      return [];
    }
  }

  async switchModel(
    sessionId: string,
    model: { id: string; providerID: string; variant?: string },
  ): Promise<void> {
    const session = this.monitor.getSessions().find((item) => item.id === sessionId);
    if (!session) throw new SessionNotFoundError(sessionId);
    if (!this.adapter.switchModel) throw new Error("model switching unavailable");
    await this.adapter.switchModel({ sessionID: sessionId, model });
  }

  async switchAgent(sessionId: string, agent: string): Promise<void> {
    const session = this.monitor.getSessions().find((item) => item.id === sessionId);
    if (!session) throw new SessionNotFoundError(sessionId);
    if (!this.adapter.switchAgent) throw new Error("agent switching unavailable");
    await this.adapter.switchAgent({ sessionID: sessionId, agent });
  }

  async findFileSuggestions(sessionId: string, query: string): Promise<FileSuggestion[]> {
    const session = this.monitor.getSessions().find((item) => item.id === sessionId);
    if (!session) throw new SessionNotFoundError(sessionId);
    if (!this.adapter.findFiles || query.trim().length < 2) return [];
    try {
      return await this.adapter.findFiles(session.directory, query.trim());
    } catch {
      return [];
    }
  }

  private async listCommands(directory: string): Promise<CommandSuggestion[]> {
    if (!this.adapter.listCommands) return [];
    try {
      return await this.adapter.listCommands(directory);
    } catch {
      return [];
    }
  }

  private async listAgents(directory: string): Promise<AgentSuggestion[]> {
    if (!this.adapter.listAgents) return [];
    try {
      return await this.adapter.listAgents(directory);
    } catch {
      return [];
    }
  }

  private async listSkills(directory: string): Promise<SkillSuggestion[]> {
    if (!this.adapter.listSkills) return [];
    try {
      return await this.adapter.listSkills(directory);
    } catch {
      return [];
    }
  }

  async replyPermission(
    sessionId: string,
    requestId: string,
    decision: "once" | "always" | "reject",
  ): Promise<void> {
    await this.adapter.replyPermission({
      sessionID: sessionId,
      requestID: requestId,
      decision,
    });
  }

  async getContextUsage(sessionId: string): Promise<import("./types").ContextUsage | null> {
    if (!this.adapter.getContextUsage) return null;
    try {
      return await this.adapter.getContextUsage(sessionId);
    } catch {
      return null;
    }
  }

  private async runLoop(signal: AbortSignal): Promise<void> {
    let attempt = 0;
    while (!signal.aborted) {
      try {
        if (!this.connected) {
          await this.adapter.discover();
          await this.monitor.refresh();
          await this.resyncActiveTurns();
          this.connected = true;
          attempt = 0;
        }
        for await (const event of this.adapter.subscribe(signal)) {
          if (signal.aborted) break;
          this.monitor.handleEvent(event);
          this.projector.handleEvent(event);
        }
      } catch {
        // discovery or stream failure falls through to reconnect backoff
      }
      if (signal.aborted) break;
      this.connected = false;
      const delay = Math.min(this.initialBackoffMs * 2 ** attempt, this.maxBackoffMs);
      attempt += 1;
      await sleepAbortable(delay, signal);
    }
    this.connected = false;
  }

  private async resyncActiveTurns(): Promise<void> {
    for (const sessionId of this.projector.activeSessionIds()) {
      await this.projector.resyncActiveTurn(sessionId);
    }
  }
}
