import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "./app";
import { AuthStore } from "./auth";
import { Coordinator } from "./coordinator";
import { EventHub } from "./event-hub";
import type { OpenCodeAdapter } from "./opencode";
import { RoomProjector } from "./room-projector";
import { RoomStore } from "./room-store";
import { SessionMonitor } from "./session-monitor";
import type { RemoteModeController } from "./remote-mode";
import { MAX_UPLOAD_BYTES, UploadStore } from "./uploads";

function baseAdapter(overrides: Partial<OpenCodeAdapter> = {}): OpenCodeAdapter {
  return {
    discover: async () => {},
    isConnected: () => true,
    listSessions: async () => [
      { id: "s1", title: "One", directory: "/one", status: "idle", updatedAt: 10, lastActivity: null },
      { id: "s2", title: "Two", directory: "/two", status: "running", updatedAt: 20, lastActivity: null },
    ],
    prompt: async (input) => ({ id: "om_default", sessionID: input.sessionID, time: { created: 1 } }),
    listPermissions: async () => [],
    replyPermission: async () => {},
    listMessages: async () => [],
    subscribe: async function* (signal) {
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    },
    ...overrides,
  };
}

async function setup(options: { adapter?: OpenCodeAdapter } = {}) {
  const adapter = options.adapter ?? baseAdapter();
  const auth = new AuthStore(mkdtempSync(join(tmpdir(), "hazel-http-auth-")));
  const uploads = new UploadStore(mkdtempSync(join(tmpdir(), "hazel-http-uploads-")));
  const store = new RoomStore(":memory:");
  const hub = new EventHub();
  const monitor = new SessionMonitor(adapter, hub);
  const projector = new RoomProjector(
    store,
    hub,
    adapter,
    (sessionId) =>
      monitor.getSessions().find((session) => session.id === sessionId)?.title ?? sessionId,
  );
  const coordinator = new Coordinator({ adapter, monitor, projector, store, hub, uploads });
  await monitor.refresh();

  let remote = false;
  const remoteCalls: boolean[] = [];
  const remoteMode: RemoteModeController = {
    get enabled() {
      return remote;
    },
    async setEnabled(enabled: boolean) {
      remoteCalls.push(enabled);
      remote = enabled;
    },
  };
  const app = createApp({
    auth,
    coordinator,
    monitor,
    projector,
    hub,
    uploads,
    remoteMode,
    port: 4788,
    remoteURL: "https://mac.tail.ts.net",
    pwaURL: "https://hazel.vercel.app",
    allowedOrigins: ["https://hazel.vercel.app"],
  });

  const pair = auth.createPairingCode(true);
  const deviceToken = auth.exchangePairingCode(pair.code) as string;
  const adminToken = auth.adminToken;
  const jsonHeaders = (token: string) => ({
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  });

  return { adapter, auth, uploads, store, hub, monitor, projector, coordinator, remoteMode, app, deviceToken, adminToken, jsonHeaders, remoteCalls };
}

test("health is public and protected routes require device or admin bearer", async () => {
  const { app, deviceToken, adminToken } = await setup();

  const health = await app.request("/api/health");
  expect(health.status).toBe(200);
  const healthBody = (await health.json()) as { ok: boolean; opencodeConnected: boolean };
  expect(healthBody.ok).toBe(true);
  expect(typeof healthBody.opencodeConnected).toBe("boolean");

  expect((await app.request("/api/sessions")).status).toBe(401);
  expect((await app.request("/api/sessions", { headers: { Authorization: "Bearer wrong" } })).status).toBe(401);
  expect((await app.request(`/api/sessions?token=${deviceToken}`)).status).toBe(401);
  expect((await app.request("/api/room/messages")).status).toBe(401);

  const sessions = await app.request("/api/sessions", { headers: { Authorization: `Bearer ${deviceToken}` } });
  expect(sessions.status).toBe(200);
  const body = (await sessions.json()) as { data: Array<{ id: string }> };
  expect(body.data.map((s) => s.id)).toEqual(["s2", "s1"]);

  expect(
    (await app.request("/api/sessions", { headers: { Authorization: `Bearer ${adminToken}` } })).status,
  ).toBe(200);
});

test("pairing requires remote mode, rejects invalid/reused codes, and issues tokens", async () => {
  const { app, auth, adminToken, remoteMode } = await setup();
  const adminHeaders = { Authorization: `Bearer ${adminToken}` };

  const { code } = auth.createPairingCode(true);
  const off = await app.request("/api/pair", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  expect(off.status).toBe(403);

  expect((await app.request("/api/admin/pairing-code", { method: "POST", headers: adminHeaders })).status).toBe(403);

  await remoteMode.setEnabled(true);
  const pairing = await app.request("/api/admin/pairing-code", { method: "POST", headers: adminHeaders });
  expect(pairing.status).toBe(200);
  const payload = (await pairing.json()) as { code: string; expiresAt: number; url: string };
  expect(payload.code).toMatch(/^\d{6}$/);
  expect(payload.url).toBe(
    `https://hazel.vercel.app/#pair=${payload.code}&api=${encodeURIComponent("https://mac.tail.ts.net")}`,
  );

  const malformed = await app.request("/api/pair", { method: "POST", body: "{" });
  expect(malformed.status).toBe(400);

  const invalid = await app.request("/api/pair", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: "000000" }),
  });
  expect(invalid.status).toBe(401);

  const paired = await app.request("/api/pair", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: payload.code }),
  });
  expect(paired.status).toBe(200);
  const { token } = (await paired.json()) as { token: string };
  expect(token).toMatch(/^[0-9a-f]{64}$/);
  expect(auth.hasValidDeviceToken(token)).toBe(true);

  const reused = await app.request("/api/pair", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: payload.code }),
  });
  expect(reused.status).toBe(401);
});

test("room messages reject bad input and are idempotent by clientMessageId", async () => {
  let promptCalls = 0;
  const prompts: Array<{ sessionID: string; text: string; id?: string; files?: unknown }> = [];
  const adapter = baseAdapter({
    prompt: async (input) => {
      promptCalls++;
      prompts.push(input);
      return { id: "om1", sessionID: input.sessionID, time: { created: 1 } };
    },
  });
  const { app, deviceToken, jsonHeaders } = await setup({ adapter });
  const authHeaders = { Authorization: `Bearer ${deviceToken}` };

  expect(
    (
      await app.request("/api/room/messages", {
        method: "POST",
        headers: authHeaders,
        body: "{",
      })
    ).status,
  ).toBe(400);

  expect(
    (
      await app.request("/api/room/messages", {
        method: "POST",
        headers: jsonHeaders(deviceToken),
        body: JSON.stringify({ sessionId: "s1", text: "hi" }),
      })
    ).status,
  ).toBe(400);

  expect(
    (
      await app.request("/api/room/messages", {
        method: "POST",
        headers: jsonHeaders(deviceToken),
        body: JSON.stringify({ sessionId: "s1", text: "hi", clientMessageId: "c0", attachments: "nope" }),
      })
    ).status,
  ).toBe(400);

  const missingSession = await app.request("/api/room/messages", {
    method: "POST",
    headers: jsonHeaders(deviceToken),
    body: JSON.stringify({ sessionId: "nope", text: "hi", clientMessageId: "c404" }),
  });
  expect(missingSession.status).toBe(404);

  const empty = await app.request("/api/room/messages", {
    method: "POST",
    headers: jsonHeaders(deviceToken),
    body: JSON.stringify({ sessionId: "s1", text: "   ", clientMessageId: "c-empty" }),
  });
  expect(empty.status).toBe(400);

  const first = await app.request("/api/room/messages", {
    method: "POST",
    headers: jsonHeaders(deviceToken),
    body: JSON.stringify({ sessionId: "s1", text: "hello", clientMessageId: "c1" }),
  });
  expect(first.status).toBe(201);
  const firstBody = (await first.json()) as { message: { id: string; status: string; text: string } };
  expect(firstBody.message.text).toBe("hello");
  expect(promptCalls).toBe(1);
  expect(prompts[0]?.sessionID).toBe("s1");
  expect(prompts[0]?.id).toBe("msg_c1");

  const second = await app.request("/api/room/messages", {
    method: "POST",
    headers: jsonHeaders(deviceToken),
    body: JSON.stringify({ sessionId: "s1", text: "hello again", clientMessageId: "c1" }),
  });
  expect(second.status).toBe(200);
  const secondBody = (await second.json()) as { message: { id: string } };
  expect(secondBody.message.id).toBe(firstBody.message.id);
  expect(promptCalls).toBe(1);

  const room = await app.request("/api/room/messages", { headers: authHeaders });
  expect(room.status).toBe(200);
  const roomBody = (await room.json()) as { messages: Array<{ id: string }>; permissions: unknown[] };
  expect(roomBody.messages.map((m) => m.id)).toEqual([firstBody.message.id]);
  expect(roomBody.permissions).toEqual([]);
});

test("uploads save multipart files and media route validates key and serves byte ranges", async () => {
  const { app, deviceToken, jsonHeaders } = await setup();
  const authHeaders = { Authorization: `Bearer ${deviceToken}` };

  expect(
    (
      await app.request("/api/uploads", {
        method: "POST",
        body: new FormData(),
      })
    ).status,
  ).toBe(401);

  expect(
    (await app.request("/api/uploads", { method: "POST", headers: authHeaders, body: new FormData() })).status,
  ).toBe(400);

  const form = new FormData();
  form.append("file", new File(["0123456789"], "note.txt", { type: "text/plain" }));
  const uploaded = await app.request("/api/uploads", { method: "POST", headers: authHeaders, body: form });
  expect(uploaded.status).toBe(201);
  const { attachment } = (await uploaded.json()) as {
    attachment: { id: string; name: string; mime: string; size: number; url: string };
  };
  expect(attachment.id.startsWith("att_")).toBe(true);
  expect(attachment.name).toBe("note.txt");
  expect(attachment.mime.startsWith("text/plain")).toBe(true);
  expect(attachment.size).toBe(10);
  expect(attachment.url).toMatch(/^\/api\/uploads\/att_[^?]+\?k=[0-9a-f]+$/);

  const media = await app.request(attachment.url, {
    headers: { Origin: "https://hazel.vercel.app" },
  });
  expect(media.status).toBe(200);
  expect(await media.text()).toBe("0123456789");
  expect(media.headers.get("Content-Type")?.startsWith("text/plain")).toBe(true);
  expect(media.headers.get("Content-Length")).toBe("10");
  expect(media.headers.get("Accept-Ranges")).toBe("bytes");
  expect(media.headers.get("Content-Disposition")).toContain("inline");
  expect(media.headers.get("Content-Disposition")).toContain("note.txt");
  expect(media.headers.get("Access-Control-Allow-Origin")).toBe("https://hazel.vercel.app");

  expect((await app.request(`/api/uploads/${attachment.id}?k=wrong`)).status).toBe(404);
  expect((await app.request(`/api/uploads/${attachment.id}`)).status).toBe(404);
  expect((await app.request(`/api/uploads/att_missing?k=whatever`)).status).toBe(404);

  const ranged = await app.request(attachment.url, { headers: { Range: "bytes=2-5" } });
  expect(ranged.status).toBe(206);
  expect(ranged.headers.get("Content-Range")).toBe("bytes 2-5/10");
  expect(ranged.headers.get("Content-Length")).toBe("4");
  expect(await ranged.text()).toBe("2345");

  const openEnded = await app.request(attachment.url, { headers: { Range: "bytes=7-" } });
  expect(openEnded.status).toBe(206);
  expect(await openEnded.text()).toBe("789");

  const invalidRange = await app.request(attachment.url, { headers: { Range: "bytes=20-30" } });
  expect(invalidRange.status).toBe(416);
  expect(invalidRange.headers.get("Content-Range")).toBe("bytes */10");

  const bigForm = new FormData();
  bigForm.append(
    "file",
    new File([new Uint8Array(MAX_UPLOAD_BYTES + 1)], "big.bin", { type: "application/octet-stream" }),
  );
  const tooBig = await app.request("/api/uploads", { method: "POST", headers: authHeaders, body: bigForm });
  expect(tooBig.status).toBe(400);

  const sendWithAttachment = await app.request("/api/room/messages", {
    method: "POST",
    headers: jsonHeaders(deviceToken),
    body: JSON.stringify({
      sessionId: "s1",
      text: "",
      clientMessageId: "c-att",
      attachments: [attachment],
    }),
  });
  expect(sendWithAttachment.status).toBe(201);
  const sentBody = (await sendWithAttachment.json()) as {
    message: { attachments?: Array<{ id: string }> };
  };
  expect(sentBody.message.attachments?.map((a) => a.id)).toEqual([attachment.id]);

  const missingAttachment = await app.request("/api/room/messages", {
    method: "POST",
    headers: jsonHeaders(deviceToken),
    body: JSON.stringify({
      sessionId: "s1",
      text: "hi",
      clientMessageId: "c-att-missing",
      attachments: [{ id: "att_nope", name: "x", mime: "text/plain", size: 1, url: "/api/uploads/att_nope?k=x" }],
    }),
  });
  expect(missingAttachment.status).toBe(400);
});

test("permission replies forward decisions and validate body", async () => {
  const replies: Array<{ sessionID: string; requestID: string; decision: string }> = [];
  const adapter = baseAdapter({
    replyPermission: async (input) => {
      replies.push(input);
    },
  });
  const { app, deviceToken, jsonHeaders } = await setup({ adapter });

  const ok = await app.request("/api/permissions/s1/perm1", {
    method: "POST",
    headers: jsonHeaders(deviceToken),
    body: JSON.stringify({ decision: "always" }),
  });
  expect(ok.status).toBe(204);
  expect(replies).toEqual([{ sessionID: "s1", requestID: "perm1", decision: "always" }]);

  const bad = await app.request("/api/permissions/s1/perm1", {
    method: "POST",
    headers: jsonHeaders(deviceToken),
    body: JSON.stringify({ decision: "yolo" }),
  });
  expect(bad.status).toBe(400);

  expect(
    (
      await app.request("/api/permissions/s1/perm1", {
        method: "POST",
        headers: { Authorization: `Bearer ${deviceToken}` },
        body: "{",
      })
    ).status,
  ).toBe(400);

  expect(
    (
      await app.request("/api/permissions/s1/perm1", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "once" }),
      })
    ).status,
  ).toBe(401);
});

test("admin routes require admin bearer and manage status, remote mode, pairing, revocation", async () => {
  const { app, auth, deviceToken, adminToken, remoteCalls } = await setup();
  const adminHeaders = { Authorization: `Bearer ${adminToken}` };
  const deviceHeaders = { Authorization: `Bearer ${deviceToken}` };

  expect((await app.request("/api/admin/status", { headers: deviceHeaders })).status).toBe(401);
  expect(
    (
      await app.request("/api/admin/remote-mode", {
        method: "POST",
        headers: { ...deviceHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true }),
      })
    ).status,
  ).toBe(401);
  expect((await app.request("/api/admin/revoke-devices", { method: "POST", headers: deviceHeaders })).status).toBe(401);
  expect((await app.request("/api/admin/pairing-code", { method: "POST", headers: deviceHeaders })).status).toBe(401);

  const status0 = await app.request("/api/admin/status", { headers: adminHeaders });
  expect(status0.status).toBe(200);
  expect(await status0.json()).toEqual({
    remoteMode: false,
    opencodeConnected: false,
    port: 4788,
    remoteURL: "https://mac.tail.ts.net",
    pwaURL: "https://hazel.vercel.app",
  });

  const toggled = await app.request("/api/admin/remote-mode", {
    method: "POST",
    headers: { ...adminHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ enabled: true }),
  });
  expect(toggled.status).toBe(200);
  expect(await toggled.json()).toEqual({ remoteMode: true });
  expect(remoteCalls).toEqual([true]);

  const badToggle = await app.request("/api/admin/remote-mode", {
    method: "POST",
    headers: { ...adminHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ enabled: "yes" }),
  });
  expect(badToggle.status).toBe(400);

  const revoked = await app.request("/api/admin/revoke-devices", { method: "POST", headers: adminHeaders });
  expect(revoked.status).toBe(204);
  expect(auth.hasValidDeviceToken(deviceToken)).toBe(false);
  expect((await app.request("/api/sessions", { headers: deviceHeaders })).status).toBe(401);
});

test("SSE requires auth header and sends initial events plus hub events", async () => {
  const { app, deviceToken, hub } = await setup();

  expect((await app.request("/api/events")).status).toBe(401);
  expect(
    (await app.request("/api/events", { headers: { Authorization: "Bearer wrong" } })).status,
  ).toBe(401);
  expect((await app.request(`/api/events?token=${deviceToken}`)).status).toBe(401);

  const controller = new AbortController();
  const response = await app.request("/api/events", {
    headers: { Authorization: `Bearer ${deviceToken}`, Accept: "text/event-stream" },
    signal: controller.signal,
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toContain("text/event-stream");
  expect(response.body).not.toBeNull();

  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const readUntil = async (predicate: (value: string) => boolean) => {
    while (!predicate(text)) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
  };

  await readUntil((value) => value.includes("event: permissions.updated"));
  expect(text).toContain('event: room.snapshot\ndata: {"type":"room.snapshot","messages":[]');
  expect(text).toContain('event: sessions.updated\ndata: {"type":"sessions.updated","sessions":');
  expect(text).toContain('event: permissions.updated\ndata: {"type":"permissions.updated","permissions":[]}');

  hub.publish({ type: "room.message.removed", id: "m1" });
  await readUntil((value) => value.includes("event: room.message.removed"));
  expect(text).toContain('event: room.message.removed\ndata: {"type":"room.message.removed","id":"m1"}');

  await reader.cancel();
  controller.abort();
});
