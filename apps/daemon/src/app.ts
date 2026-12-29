import { readFile } from "node:fs/promises";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { AuthStore } from "./auth";
import type { Coordinator } from "./coordinator";
import {
  AttachmentLimitError,
  AttachmentNotFoundError,
  CommandUnavailableError,
  EmptyMessageError,
  SessionNotFoundError,
} from "./coordinator";
import { createCorsMiddleware } from "./cors";
import type { EventHub } from "./event-hub";
import type { PushService } from "./push";
import type { RemoteModeController } from "./remote-mode";
import type { RoomProjector } from "./room-projector";
import type { SessionMonitor } from "./session-monitor";
import type { Attachment, ServerEvent } from "./types";
import { MAX_UPLOAD_BYTES, type UploadStore, UploadTooLargeError } from "./uploads";

export interface AppDeps {
  auth: AuthStore;
  coordinator: Pick<Coordinator, "isConnected" | "sendMessage" | "replyPermission"> & {
    getContextUsage?: Coordinator["getContextUsage"];
    getSuggestions?: Coordinator["getSuggestions"];
    findFileSuggestions?: Coordinator["findFileSuggestions"];
    getModels?: Coordinator["getModels"];
    switchModel?: Coordinator["switchModel"];
    switchAgent?: Coordinator["switchAgent"];
  };
  monitor: Pick<SessionMonitor, "getSessions" | "getPermissions">;
  projector: Pick<RoomProjector, "listMessages">;
  hub: Pick<EventHub, "subscribe">;
  uploads: UploadStore;
  remoteMode: RemoteModeController;
  push?: PushService;
  port: number;
  remoteURL: string | null;
  pwaURL?: string | null;
  allowedOrigins?: string[];
}

const ADMIN_PATH = /^\/api\/admin(\/|$)/;
const MEDIA_PATH = /^\/api\/uploads\/[^/]+$/;

function bearerToken(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim();
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function asBody(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return bytes as unknown as Uint8Array<ArrayBuffer>;
}

function contentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

function parseRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | "invalid" | null {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return "invalid";
  const [, rawStart, rawEnd] = match;
  if (rawStart === "" && rawEnd === "") return "invalid";
  let start: number;
  let end: number;
  if (rawStart === "") {
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix <= 0 || size === 0) return "invalid";
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === "" ? size - 1 : Number(rawEnd);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return "invalid";
    if (end >= size) end = size - 1;
  }
  if (start < 0 || start > end || start >= size) return "invalid";
  return { start, end };
}

function parseAttachment(value: unknown): Attachment | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || record.id.length === 0) return null;
  if (typeof record.name !== "string") return null;
  if (typeof record.mime !== "string") return null;
  if (typeof record.size !== "number" || !Number.isFinite(record.size)) return null;
  if (typeof record.url !== "string") return null;
  return {
    id: record.id,
    name: record.name,
    mime: record.mime,
    size: record.size,
    url: record.url,
  };
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  app.use("*", createCorsMiddleware(deps.allowedOrigins ?? []));

  const readJson = async (request: Request): Promise<Record<string, unknown> | null> => {
    try {
      const body = await request.json();
      if (!body || typeof body !== "object" || Array.isArray(body)) return null;
      return body as Record<string, unknown>;
    } catch {
      return null;
    }
  };

  app.use("/api/*", async (c, next) => {
    const method = c.req.method;
    const path = c.req.path;
    const isPublic =
      (method === "GET" && path === "/api/health") ||
      (method === "POST" && path === "/api/pair") ||
      (method === "GET" && MEDIA_PATH.test(path));
    if (isPublic) {
      await next();
      return;
    }
    const token = bearerToken(c.req.header("authorization"));
    const isAdminRoute = ADMIN_PATH.test(path);
    const authorized = isAdminRoute
      ? deps.auth.hasValidAdminToken(token)
      : deps.auth.hasValidAdminToken(token) || deps.auth.hasValidDeviceToken(token);
    if (!authorized) {
      return c.json({ error: "unauthorized" }, 401);
    }
    await next();
  });

  app.get("/api/health", (c) =>
    c.json({ ok: true, opencodeConnected: deps.coordinator.isConnected() }),
  );

  app.post("/api/pair", async (c) => {
    if (!deps.remoteMode.enabled) {
      return c.json({ error: "remote mode disabled" }, 403);
    }
    const body = await readJson(c.req.raw);
    if (!body || typeof body.code !== "string") {
      return c.json({ error: "invalid request" }, 400);
    }
    const token = deps.auth.exchangePairingCode(body.code);
    if (!token) {
      return c.json({ error: "invalid or expired code" }, 401);
    }
    return c.json({ token });
  });

  app.get("/api/push/key", (c) => {
    if (!deps.push) return c.json({ error: "push unavailable" }, 503);
    return c.json({ publicKey: deps.push.publicKey() });
  });

  app.post("/api/push/subscribe", async (c) => {
    if (!deps.push) return c.json({ error: "push unavailable" }, 503);
    const body = await readJson(c.req.raw);
    if (!body) return c.json({ error: "invalid request" }, 400);
    try {
      deps.push.subscribe(body);
      return c.json({ ok: true, count: deps.push.count() });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "invalid subscription" }, 400);
    }
  });

  app.post("/api/push/unsubscribe", async (c) => {
    if (!deps.push) return c.json({ error: "push unavailable" }, 503);
    const body = await readJson(c.req.raw);
    if (!body || typeof body.endpoint !== "string" || !body.endpoint) {
      return c.json({ error: "endpoint required" }, 400);
    }
    deps.push.unsubscribe(body.endpoint);
    return c.body(null, 204);
  });

  app.post("/api/push/test", async (c) => {
    if (!deps.push) return c.json({ error: "push unavailable" }, 503);
    await deps.push.send({
      title: "HazelChat",
      body: "Notifications are working.",
      tag: "hazel:test",
      url: "/",
    });
    return c.json({ ok: true, count: deps.push.count() });
  });

  app.get("/api/sessions", (c) => c.json({ data: deps.monitor.getSessions() }));

  app.get("/api/sessions/:sessionId/context", async (c) => {
    const sessionId = c.req.param("sessionId");
    if (!sessionId) return c.json({ error: "sessionId required" }, 400);
    const data = deps.coordinator.getContextUsage
      ? await deps.coordinator.getContextUsage(sessionId)
      : null;
    return c.json({ data });
  });

  app.get("/api/sessions/:sessionId/suggestions", async (c) => {
    const sessionId = c.req.param("sessionId");
    if (!sessionId) return c.json({ error: "sessionId required" }, 400);
    if (!deps.coordinator.getSuggestions) {
      return c.json({ data: { commands: [], agents: [], skills: [] } });
    }
    try {
      return c.json({ data: await deps.coordinator.getSuggestions(sessionId) });
    } catch (err) {
      if (err instanceof SessionNotFoundError) return c.json({ error: err.message }, 404);
      return c.json({ error: err instanceof Error ? err.message : "suggestions failed" }, 500);
    }
  });

  app.get("/api/sessions/:sessionId/models", async (c) => {
    const sessionId = c.req.param("sessionId");
    if (!sessionId) return c.json({ error: "sessionId required" }, 400);
    if (!deps.coordinator.getModels) return c.json({ data: [] });
    try {
      return c.json({ data: await deps.coordinator.getModels(sessionId) });
    } catch (err) {
      if (err instanceof SessionNotFoundError) return c.json({ error: err.message }, 404);
      return c.json({ error: err instanceof Error ? err.message : "models failed" }, 500);
    }
  });

  app.post("/api/sessions/:sessionId/model", async (c) => {
    const sessionId = c.req.param("sessionId");
    if (!sessionId) return c.json({ error: "sessionId required" }, 400);
    if (!deps.coordinator.switchModel) return c.json({ error: "model switching unavailable" }, 503);
    const body = await readJson(c.req.raw);
    if (!body || typeof body.id !== "string" || typeof body.providerID !== "string") {
      return c.json({ error: "id and providerID required" }, 400);
    }
    try {
      await deps.coordinator.switchModel(sessionId, {
        id: body.id,
        providerID: body.providerID,
        ...(typeof body.variant === "string" ? { variant: body.variant } : {}),
      });
      return c.body(null, 204);
    } catch (err) {
      if (err instanceof SessionNotFoundError) return c.json({ error: err.message }, 404);
      return c.json({ error: err instanceof Error ? err.message : "switch model failed" }, 500);
    }
  });

  app.post("/api/sessions/:sessionId/agent", async (c) => {
    const sessionId = c.req.param("sessionId");
    if (!sessionId) return c.json({ error: "sessionId required" }, 400);
    if (!deps.coordinator.switchAgent) return c.json({ error: "agent switching unavailable" }, 503);
    const body = await readJson(c.req.raw);
    if (!body || typeof body.agent !== "string" || !body.agent.trim()) {
      return c.json({ error: "agent required" }, 400);
    }
    try {
      await deps.coordinator.switchAgent(sessionId, body.agent.trim());
      return c.body(null, 204);
    } catch (err) {
      if (err instanceof SessionNotFoundError) return c.json({ error: err.message }, 404);
      return c.json({ error: err instanceof Error ? err.message : "switch agent failed" }, 500);
    }
  });

  app.get("/api/sessions/:sessionId/files", async (c) => {
    const sessionId = c.req.param("sessionId");
    if (!sessionId) return c.json({ error: "sessionId required" }, 400);
    const query = c.req.query("q") ?? "";
    if (!deps.coordinator.findFileSuggestions) return c.json({ data: [] });
    try {
      return c.json({ data: await deps.coordinator.findFileSuggestions(sessionId, query) });
    } catch (err) {
      if (err instanceof SessionNotFoundError) return c.json({ error: err.message }, 404);
      return c.json({ error: err instanceof Error ? err.message : "file search failed" }, 500);
    }
  });

  app.get("/api/room/messages", (c) =>
    c.json({
      messages: deps.projector.listMessages(),
      permissions: deps.monitor.getPermissions(),
    }),
  );

  app.post("/api/room/messages", async (c) => {
    const body = await readJson(c.req.raw);
    if (!body) return c.json({ error: "invalid request" }, 400);
    if (typeof body.sessionId !== "string" || body.sessionId.trim() === "") {
      return c.json({ error: "sessionId required" }, 400);
    }
    if (typeof body.clientMessageId !== "string" || body.clientMessageId.trim() === "") {
      return c.json({ error: "clientMessageId required" }, 400);
    }
    if (typeof body.text !== "string") {
      return c.json({ error: "text required" }, 400);
    }
    let attachments: Attachment[] = [];
    if (body.attachments !== undefined) {
      if (!Array.isArray(body.attachments)) {
        return c.json({ error: "attachments must be an array" }, 400);
      }
      for (const item of body.attachments) {
        const parsed = parseAttachment(item);
        if (!parsed) return c.json({ error: "invalid attachment" }, 400);
        attachments.push(parsed);
      }
    }

    const existing = deps.projector
      .listMessages()
      .find((message) => message.role === "user" && message.clientMessageId === body.clientMessageId);
    if (existing) return c.json({ message: existing }, 200);

    try {
      const message = await deps.coordinator.sendMessage({
        sessionId: body.sessionId,
        text: body.text,
        clientMessageId: body.clientMessageId,
        attachments,
      });
      return c.json({ message }, 201);
    } catch (err) {
      if (err instanceof SessionNotFoundError) return c.json({ error: err.message }, 404);
      if (err instanceof AttachmentNotFoundError) return c.json({ error: err.message }, 400);
      if (
        err instanceof AttachmentLimitError ||
        err instanceof EmptyMessageError ||
        err instanceof CommandUnavailableError
      ) {
        return c.json({ error: err.message }, 400);
      }
      return c.json({ error: err instanceof Error ? err.message : "send failed" }, 500);
    }
  });

  app.post("/api/uploads", async (c) => {
    let body: Record<string, unknown>;
    try {
      body = await c.req.parseBody();
    } catch {
      return c.json({ error: "invalid multipart body" }, 400);
    }
    const raw = body.file;
    const file = Array.isArray(raw) ? raw[0] : raw;
    if (!file || typeof file === "string") {
      return c.json({ error: "file field required" }, 400);
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      return c.json({ error: "file too large" }, 400);
    }
    try {
      const saved = await deps.uploads.save(file);
      return c.json({ attachment: saved.attachment }, 201);
    } catch (err) {
      if (err instanceof UploadTooLargeError) return c.json({ error: "file too large" }, 400);
      return c.json({ error: "upload failed" }, 500);
    }
  });

  app.get("/api/uploads/:id", async (c) => {
    const id = c.req.param("id");
    const key = c.req.query("k") ?? "";
    if (!key) return c.json({ error: "not found" }, 404);
    const record = await deps.uploads.verify(id, key);
    if (!record) return c.json({ error: "not found" }, 404);

    let bytes: Buffer;
    try {
      bytes = await readFile(record.path);
    } catch {
      return c.json({ error: "not found" }, 404);
    }
    const size = bytes.length;
    const range = parseRange(c.req.header("range"), size);
    c.header("Content-Type", record.mime);
    c.header("Accept-Ranges", "bytes");
    c.header("Content-Disposition", contentDisposition(record.name));
    if (range === "invalid") {
      c.header("Content-Range", `bytes */${size}`);
      return c.body(null, 416);
    }
    if (range) {
      const slice = bytes.subarray(range.start, range.end + 1);
      c.header("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
      c.header("Content-Length", String(slice.length));
      return c.body(asBody(slice), 206);
    }
    c.header("Content-Length", String(size));
    return c.body(asBody(bytes), 200);
  });

  app.post("/api/permissions/:sessionId/:requestId", async (c) => {
    const body = await readJson(c.req.raw);
    if (!body) return c.json({ error: "invalid request" }, 400);
    const decision = body.decision;
    if (decision !== "once" && decision !== "always" && decision !== "reject") {
      return c.json({ error: "decision must be once, always, or reject" }, 400);
    }
    try {
      await deps.coordinator.replyPermission(
        c.req.param("sessionId"),
        c.req.param("requestId"),
        decision,
      );
      return c.body(null, 204);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "permission reply failed" }, 500);
    }
  });

  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      let aborted = false;
      let settled = false;
      let unsubscribe = () => {};
      let heartbeat: ReturnType<typeof setInterval> | null = null;
      let chain: Promise<unknown> = Promise.resolve();

      const queue = (event: ServerEvent) => {
        chain = chain
          .then(() =>
            aborted
              ? undefined
              : stream.writeSSE({ event: event.type, data: JSON.stringify(event) }),
          )
          .catch(() => {});
      };

      queue({
        type: "room.snapshot",
        messages: deps.projector.listMessages(),
        permissions: deps.monitor.getPermissions(),
      });
      queue({ type: "sessions.updated", sessions: deps.monitor.getSessions() });
      queue({ type: "permissions.updated", permissions: deps.monitor.getPermissions() });

      unsubscribe = deps.hub.subscribe(queue);
      heartbeat = setInterval(() => {
        chain = chain.then(() => (aborted ? undefined : stream.write(": ping\n\n"))).catch(() => {});
      }, 20_000);

      const onRequestAbort = () => {
        stream.abort();
      };

      await new Promise<void>((resolve) => {
        const finish = () => {
          if (settled) return;
          settled = true;
          aborted = true;
          unsubscribe();
          if (heartbeat) clearInterval(heartbeat);
          c.req.raw.signal.removeEventListener("abort", onRequestAbort);
          resolve();
        };
        stream.onAbort(finish);
        if (c.req.raw.signal.aborted) {
          stream.abort();
          return;
        }
        c.req.raw.signal.addEventListener("abort", onRequestAbort, { once: true });
      });
    }),
  );

  app.get("/api/admin/status", (c) =>
    c.json({
      remoteMode: deps.remoteMode.enabled,
      opencodeConnected: deps.coordinator.isConnected(),
      port: deps.port,
      remoteURL: deps.remoteURL,
      pwaURL: deps.pwaURL ?? null,
    }),
  );

  app.post("/api/admin/remote-mode", async (c) => {
    const body = await readJson(c.req.raw);
    if (!body || typeof body.enabled !== "boolean") {
      return c.json({ error: "enabled boolean required" }, 400);
    }
    try {
      await deps.remoteMode.setEnabled(body.enabled);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "remote mode failed" }, 500);
    }
    return c.json({ remoteMode: deps.remoteMode.enabled });
  });

  app.post("/api/admin/revoke-devices", (c) => {
    deps.auth.revokeDevices();
    return c.body(null, 204);
  });

  app.post("/api/admin/pairing-code", (c) => {
    if (!deps.remoteMode.enabled) {
      return c.json({ error: "remote mode disabled" }, 403);
    }
    const pwaURL = deps.pwaURL ? stripTrailingSlash(deps.pwaURL) : null;
    const remoteURL = deps.remoteURL ? stripTrailingSlash(deps.remoteURL) : null;
    if (!remoteURL) {
      return c.json({ error: "remote URL not configured" }, 400);
    }
    const { code, expiresAt } = deps.auth.createPairingCode(true);
    const url = pwaURL
      ? `${pwaURL}/#pair=${code}&api=${encodeURIComponent(remoteURL)}`
      : `${remoteURL}/#pair=${code}`;
    return c.json({ code, expiresAt, url });
  });

  return app;
}
