import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Attachment, MessageStatus, RoomMessage, TurnPart } from "./types";

interface MessageRow {
  id: string;
  client_message_id: string | null;
  opencode_message_id: string | null;
  session_id: string;
  session_title: string;
  role: string;
  text: string | null;
  parts: string;
  attachments: string;
  status: string;
  created_at: number;
}

function parseJsonArray<T>(raw: string | null): T[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? (value as T[]) : [];
  } catch {
    return [];
  }
}

function mapRow(row: MessageRow): RoomMessage {
  return {
    id: row.id,
    clientMessageId: row.client_message_id,
    sessionId: row.session_id,
    sessionTitle: row.session_title,
    role: row.role === "assistant" ? "assistant" : "user",
    text: row.text,
    parts: parseJsonArray<TurnPart>(row.parts),
    attachments: parseJsonArray<Attachment>(row.attachments),
    status: row.status as MessageStatus,
    createdAt: row.created_at,
    openCodeMessageId: row.opencode_message_id,
  };
}

export class RoomStore {
  private readonly db: Database;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new Database(dbPath, { create: true });
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS room_messages (
        id TEXT PRIMARY KEY,
        client_message_id TEXT UNIQUE,
        opencode_message_id TEXT,
        session_id TEXT NOT NULL,
        session_title TEXT NOT NULL,
        role TEXT NOT NULL,
        text TEXT,
        parts TEXT NOT NULL DEFAULT '[]',
        attachments TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
  }

  getUserByClientMessageId(clientMessageId: string): RoomMessage | null {
    const row = this.db
      .query<MessageRow, [string]>("SELECT * FROM room_messages WHERE client_message_id = ? LIMIT 1")
      .get(clientMessageId);
    return row ? mapRow(row) : null;
  }

  createUserMessage(input: {
    clientMessageId: string;
    sessionId: string;
    sessionTitle: string;
    text: string;
    openCodeMessageId: string | null;
    createdAt: number;
    attachments?: Attachment[];
  }): RoomMessage {
    const id = `msg_${randomUUID()}`;
    const attachments = input.attachments ?? [];
    this.db
      .query(
        `INSERT INTO room_messages
          (id, client_message_id, opencode_message_id, session_id, session_title, role, text, parts, attachments, status, created_at)
         VALUES (?, ?, ?, ?, ?, 'user', ?, '[]', ?, 'queued', ?)`,
      )
      .run(
        id,
        input.clientMessageId,
        input.openCodeMessageId,
        input.sessionId,
        input.sessionTitle,
        input.text,
        JSON.stringify(attachments),
        input.createdAt,
      );
    return {
      id,
      clientMessageId: input.clientMessageId,
      sessionId: input.sessionId,
      sessionTitle: input.sessionTitle,
      role: "user",
      text: input.text,
      parts: [],
      attachments,
      status: "queued",
      createdAt: input.createdAt,
      openCodeMessageId: input.openCodeMessageId,
    };
  }

  createAssistantMessage(input: { sessionId: string; sessionTitle: string; createdAt: number }): RoomMessage {
    const id = `msg_${randomUUID()}`;
    this.db
      .query(
        `INSERT INTO room_messages
          (id, client_message_id, opencode_message_id, session_id, session_title, role, text, parts, attachments, status, created_at)
         VALUES (?, NULL, NULL, ?, ?, 'assistant', NULL, '[]', '[]', 'queued', ?)`,
      )
      .run(id, input.sessionId, input.sessionTitle, input.createdAt);
    return {
      id,
      clientMessageId: null,
      sessionId: input.sessionId,
      sessionTitle: input.sessionTitle,
      role: "assistant",
      text: null,
      parts: [],
      attachments: [],
      status: "queued",
      createdAt: input.createdAt,
      openCodeMessageId: null,
    };
  }

  updateMessage(
    id: string,
    patch: {
      parts?: TurnPart[];
      status?: MessageStatus;
      openCodeMessageId?: string | null;
      sessionTitle?: string;
    },
  ): RoomMessage | null {
    const existing = this.getMessage(id);
    if (!existing) return null;

    const next: RoomMessage = {
      ...existing,
      parts: patch.parts ?? existing.parts ?? [],
      status: patch.status ?? existing.status,
      openCodeMessageId:
        patch.openCodeMessageId !== undefined ? patch.openCodeMessageId : existing.openCodeMessageId,
      sessionTitle: patch.sessionTitle ?? existing.sessionTitle,
    };

    this.db
      .query(
        `UPDATE room_messages
         SET parts = ?, status = ?, opencode_message_id = ?, session_title = ?
         WHERE id = ?`,
      )
      .run(
        JSON.stringify(next.parts ?? []),
        next.status,
        next.openCodeMessageId ?? null,
        next.sessionTitle,
        id,
      );

    return next;
  }

  getMessage(id: string): RoomMessage | null {
    const row = this.db.query<MessageRow, [string]>("SELECT * FROM room_messages WHERE id = ? LIMIT 1").get(id);
    return row ? mapRow(row) : null;
  }

  listMessages(): RoomMessage[] {
    const rows = this.db
      .query<MessageRow, []>("SELECT * FROM room_messages ORDER BY created_at ASC, rowid ASC")
      .all();
    return rows.map(mapRow);
  }

  close(): void {
    this.db.close();
  }
}
