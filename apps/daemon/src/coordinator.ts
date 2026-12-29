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
  OpenCodePromptAgent,
  RoomMessage,
  SessionSuggestions,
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

function findAgentMentions(text: string, agents: AgentSuggestion[]): OpenCodePromptAgent[] {
  if (!text.includes("@") || agents.length === 0) return [];
  const byId = new Map(agents.map((agent) => [agent.id.toLowerCase(), agent]));
  const byName = new Map(agents.map((agent) => [agent.name.toLowerCase(), agent]));
  const found = new Map<string, OpenCodePromptAgent>();
  const pattern = /(^|\s)@([A-Za-z0-9][A-Za-z0-9._-]*)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const token = match[2];
    const agent = byId.get(token.toLowerCase()) ?? byName.get(token.toLowerCase());
    if (!agent || found.has(agent.id)) continue;
    const start = match.index + match[1].length;
    const end = start + token.length + 1;
    found.set(agent.id, {
      name: agent.id,
      mention: { start, end, text: `@${token}` },
    });
  }
  return [...found.values()];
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
      }

      let openCodeMessageId: string | null = null;
      if (commandName === "compact") {
        await this.adapter.compact?.(input.sessionId);
      } else if (commandName) {
        const agents = commandArgs.includes("@")
          ? findAgentMentions(commandArgs, await this.listAgents(session.directory))
          : [];
        await this.adapter.command?.({
          sessionID: input.sessionId,
          name: commandName,
          text: commandArgs,
          ...(files.length > 0 ? { files } : {}),
          ...(agents.length > 0 ? { agents } : {}),
        });
      } else {
        const agents = text.includes("@")
          ? findAgentMentions(text, await this.listAgents(session.directory))
          : [];
        const result = await this.adapter.prompt({
          sessionID: input.sessionId,
          text,
          id: promptId,
          ...(files.length > 0 ? { files } : {}),
          ...(agents.length > 0 ? { agents } : {}),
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
    const [commands, agents] = await Promise.all([
      this.listCommands(session.directory),
      this.listAgents(session.directory),
    ]);
    const withCompact = commands.some((command) => command.name === "compact")
      ? commands
      : [COMPACT_COMMAND, ...commands];
    return { commands: withCompact, agents };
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
