import { pathToFileURL } from "node:url";
import type { EventHub } from "./event-hub";
import type { OpenCodeAdapter, OpenCodePromptFile } from "./opencode";
import type { RoomProjector } from "./room-projector";
import type { RoomStore } from "./room-store";
import type { SessionMonitor } from "./session-monitor";
import type { Attachment, RoomMessage } from "./types";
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
      const result = await this.adapter.prompt({
        sessionID: input.sessionId,
        text,
        id: promptId,
        ...(files.length > 0 ? { files } : {}),
      });
      const updated =
        this.store.updateMessage(message.id, {
          status: "running",
          openCodeMessageId: result.id,
        }) ?? message;
      this.projector.registerPrompt({
        userMessageId: message.id,
        sessionId: input.sessionId,
        openCodeMessageId: result.id,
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
