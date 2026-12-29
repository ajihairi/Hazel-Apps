import type { EventHub } from "./event-hub";
import type { OpenCodeAdapter, OpenCodeEvent } from "./opencode";
import type { RoomStore } from "./room-store";
import type { ActivityPart, MessageStatus, RoomMessage, TextPart, TurnPart } from "./types";

interface ActiveTurn {
  sessionId: string;
  userMessageId: string;
  openCodeMessageId: string | null;
  startedAt: number;
  assistantMessageId: string | null;
  assistantMessageIds: Set<string>;
  parts: TurnPart[];
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function mapToolState(raw: unknown): ActivityPart["state"] {
  let status = "";
  if (typeof raw === "string") {
    status = raw;
  } else if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const value = (raw as Record<string, unknown>).status;
    if (typeof value === "string") status = value;
  }
  if (status === "completed" || status === "success" || status === "done") return "completed";
  if (status === "error" || status === "failed") return "failed";
  return "running";
}

function toolPart(part: Record<string, unknown>, fallbackId: string): ActivityPart | null {
  const id = asString(part.id) ?? asString(part.callID) ?? fallbackId;
  const name = asString(part.name) ?? asString(part.tool) ?? "tool";
  return { kind: "tool", id, name, label: asString(part.label) ?? name, state: mapToolState(part.state) };
}

export class RoomProjector {
  private readonly seenEventIds = new Set<string>();
  private readonly activeTurns = new Map<string, ActiveTurn[]>();

  constructor(
    private readonly store: RoomStore,
    private readonly hub: EventHub,
    private readonly adapter: Pick<OpenCodeAdapter, "listMessages">,
    private readonly titleForSession: (sessionId: string) => string,
  ) {}

  registerPrompt(input: {
    userMessageId: string;
    sessionId: string;
    openCodeMessageId: string | null;
    startedAt: number;
  }): void {
    const turns = this.activeTurns.get(input.sessionId) ?? [];
    turns.push({
      sessionId: input.sessionId,
      userMessageId: input.userMessageId,
      openCodeMessageId: input.openCodeMessageId,
      startedAt: input.startedAt,
      assistantMessageId: null,
      assistantMessageIds: new Set(),
      parts: [],
    });
    this.activeTurns.set(input.sessionId, turns);
  }

  private turnForEvent(
    sessionId: string,
    data: Record<string, unknown>,
    eventCreated: number,
  ): ActiveTurn | undefined {
    const turns = this.activeTurns.get(sessionId);
    if (!turns || turns.length === 0) return undefined;
    const assistantId = asString(data.assistantMessageID);
    if (assistantId) {
      const matched = turns.find((turn) => turn.assistantMessageIds.has(assistantId));
      if (matched) return matched;
      const eligible = turns.filter((turn) => eventCreated >= turn.startedAt);
      const candidates = eligible.length > 0 ? eligible : turns;
      const target = candidates.find((turn) => turn.assistantMessageIds.size === 0) ?? candidates[candidates.length - 1];
      target.assistantMessageIds.add(assistantId);
      return target;
    }
    return turns[0];
  }

  private finishTurn(sessionId: string, turn: ActiveTurn, createdAt: number, status: MessageStatus): void {
    const turns = this.activeTurns.get(sessionId);
    if (turns) {
      const index = turns.indexOf(turn);
      if (index >= 0) turns.splice(index, 1);
      if (turns.length === 0) this.activeTurns.delete(sessionId);
    }
    const userStatus: MessageStatus = status === "completed" ? "completed" : "failed";
    const user = this.store.updateMessage(turn.userMessageId, { status: userStatus });
    if (user) this.hub.publish({ type: "room.message.upserted", message: user });
    this.persist(turn, createdAt, status);
  }

  handleEvent(event: OpenCodeEvent): void {
    if (event.id) {
      if (this.seenEventIds.has(event.id)) return;
      this.seenEventIds.add(event.id);
      if (this.seenEventIds.size > 4000) {
        const oldest = this.seenEventIds.values().next().value;
        if (oldest !== undefined) this.seenEventIds.delete(oldest);
      }
    }

    const data = event.data ?? {};
    const sessionID = asString(data.sessionID);
    if (!sessionID) return;
    const createdAt = event.created || Date.now();

    if (event.type === "session.idle") {
      const turns = this.activeTurns.get(sessionID) ?? [];
      this.activeTurns.delete(sessionID);
      for (const turn of turns) this.finishTurn(sessionID, turn, createdAt, "completed");
      return;
    }

    if (
      event.type === "session.execution.succeeded" ||
      event.type === "session.execution.failed" ||
      event.type === "session.execution.interrupted"
    ) {
      const turns = this.activeTurns.get(sessionID);
      const turn = turns?.[0];
      if (!turn) return;
      this.finishTurn(
        sessionID,
        turn,
        createdAt,
        event.type === "session.execution.succeeded" ? "completed" : "failed",
      );
      return;
    }

    const turn = this.turnForEvent(sessionID, data, createdAt);
    if (!turn) return;

    switch (event.type) {
      case "session.text.delta": {
        const assistantId = asString(data.assistantMessageID) ?? "assistant";
        const ordinal = typeof data.ordinal === "number" ? data.ordinal : 0;
        const id = `${assistantId}:${ordinal}`;
        const delta = typeof data.delta === "string" ? data.delta : "";
        const existing = turn.parts.find((p): p is TextPart => p.kind === "text" && p.id === id);
        if (existing) {
          existing.text += delta;
        } else {
          turn.parts.push({ kind: "text", id, text: delta });
        }
        this.persist(turn, createdAt, "running");
        break;
      }
      case "session.text.ended": {
        const assistantId = asString(data.assistantMessageID) ?? "assistant";
        const ordinal = typeof data.ordinal === "number" ? data.ordinal : 0;
        const id = `${assistantId}:${ordinal}`;
        const text = typeof data.text === "string" ? data.text : "";
        const existing = turn.parts.find((p): p is TextPart => p.kind === "text" && p.id === id);
        if (existing) {
          existing.text = text;
        } else {
          turn.parts.push({ kind: "text", id, text });
        }
        this.persist(turn, createdAt, "running");
        break;
      }
      case "session.tool.input.started":
      case "session.tool.progress":
      case "session.tool.success":
      case "session.tool.failed": {
        const partId = asString(data.id);
        if (!partId) return;
        const state: ActivityPart["state"] =
          event.type === "session.tool.success"
            ? "completed"
            : event.type === "session.tool.failed"
              ? "failed"
              : "running";
        const rawName = asString(data.name) ?? asString(data.tool);
        const existing = turn.parts.find((p): p is ActivityPart => p.kind === "tool" && p.id === partId);
        if (existing) {
          if (rawName) {
            existing.name = rawName;
            existing.label = rawName;
          }
          if (existing.state === state) return;
          existing.state = state;
        } else {
          const name = rawName ?? "tool";
          turn.parts.push({ kind: "tool", id: partId, name, label: name, state });
        }
        this.persist(turn, createdAt, "running");
        break;
      }
      default:
        // reasoning and unknown events never reach the room
        break;
    }
  }

  private persist(turn: ActiveTurn, createdAt: number, status: MessageStatus): void {
    const assistantId = this.ensureAssistant(turn, createdAt);
    const updated = this.store.updateMessage(assistantId, { parts: turn.parts, status });
    if (updated) this.hub.publish({ type: "room.message.upserted", message: updated });
  }

  private ensureAssistant(turn: ActiveTurn, createdAt: number): string {
    if (turn.assistantMessageId) return turn.assistantMessageId;
    const message = this.store.createAssistantMessage({
      sessionId: turn.sessionId,
      sessionTitle: this.titleForSession(turn.sessionId),
      createdAt: createdAt || turn.startedAt,
    });
    turn.assistantMessageId = message.id;
    return message.id;
  }

  async resyncActiveTurn(sessionId: string): Promise<void> {
    const turns = this.activeTurns.get(sessionId);
    const turn = turns?.[turns.length - 1];
    if (!turn) return;
    const raw = await this.adapter.listMessages(sessionId);

    const parts: TurnPart[] = [];
    let assistantFound = false;
    for (const item of raw) {
      const message = asRecord(item);
      const info = asRecord(message.info);
      const role =
        asString(message.role) ??
        asString(message.type) ??
        asString(info.role) ??
        asString(info.type);
      const time = asRecord(message.time ?? info.time);
      const created = typeof time.created === "number" ? time.created : 0;

      if (role === "user") {
        if (created > turn.startedAt) break;
        continue;
      }
      if (role !== "assistant") continue;
      if (created > 0 && created < turn.startedAt) continue;

      assistantFound = true;
      const messageId = asString(message.id) ?? asString(info.id) ?? "assistant";
      const rawContent = message.content ?? message.parts ?? info.content ?? info.parts;
      const content = Array.isArray(rawContent) ? rawContent : [];
      let ordinal = 0;
      for (const entry of content) {
        const part = asRecord(entry);
        const type = asString(part.type);
        if (type === "text") {
          const id = asString(part.id) ?? `${messageId}:${ordinal}`;
          parts.push({ kind: "text", id, text: typeof part.text === "string" ? part.text : "" });
          ordinal++;
        } else if (type === "tool") {
          const converted = toolPart(part, `${messageId}:tool:${ordinal}`);
          if (converted) parts.push(converted);
          ordinal++;
        }
      }
    }

    if (!assistantFound) return;
    turn.parts = parts;
    const assistantId = this.ensureAssistant(turn, turn.startedAt);
    const updated = this.store.updateMessage(assistantId, { parts, status: "running" });
    if (updated) this.hub.publish({ type: "room.message.upserted", message: updated });
  }

  listMessages(): RoomMessage[] {
    return this.store.listMessages();
  }

  hasActiveTurn(sessionId: string): boolean {
    return (this.activeTurns.get(sessionId)?.length ?? 0) > 0;
  }

  activeSessionIds(): string[] {
    return [...this.activeTurns.keys()].filter((sessionId) => this.hasActiveTurn(sessionId));
  }
}
