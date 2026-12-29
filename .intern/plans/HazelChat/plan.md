---
status: draft
---

# Plan — HazelChat

> **HOW.** Step-by-step implementation plan. Steps map one-to-one to `task.md` entries T1..Tn. Repo rule: agent writes code/tests/docs only; human runs commands and commits.

**Goal:** Build the local Hazel daemon and HazelChat PWA: one chat room that lists recent OpenCode sessions, tags one session per message, streams assistant text plus compact tool activity, handles permissions, pairing auth, and Tailscale Remote Mode.

**Architecture:** Bun/TypeScript daemon discovers the local OpenCode shared service via `@opencode/client/service`, wraps its HTTP API in one adapter, tracks sessions/permissions, stores the single-room timeline in `bun:sqlite`, and serves a Vite React PWA plus authenticated JSON/SSE API on `127.0.0.1`. PWA talks to the daemon with a paired device token; Tailscale Serve fronts the daemon for HTTPS remote access.

**Tech Stack:** Bun 1.4.5, TypeScript strict, Hono, `@opencode/client@2.6.7`, `bun:sqlite`, Vite + React + TypeScript, `vite-plugin-pwa`, `bun test` (daemon), Vitest + Testing Library (web).

**Spec:** `HazelChat/spec.md`

## Files

| Action | Path |
|--------|------|
| create | `package.json` |
| create | `tsconfig.base.json` |
| create | `.gitignore` |
| create | `packages/shared/package.json` |
| create | `packages/shared/src/types.ts` |
| create | `apps/daemon/package.json` |
| create | `apps/daemon/tsconfig.json` |
| create | `apps/daemon/src/config.ts` |
| create | `apps/daemon/src/auth.ts` |
| create | `apps/daemon/src/app.ts` |
| test | `apps/daemon/src/auth.test.ts` |
| test | `apps/daemon/src/app.test.ts` |
| create | `apps/daemon/src/opencode.ts` |
| test | `apps/daemon/src/opencode.test.ts` |
| create | `apps/daemon/src/event-hub.ts` |
| create | `apps/daemon/src/session-monitor.ts` |
| test | `apps/daemon/src/session-monitor.test.ts` |
| create | `apps/daemon/src/room-store.ts` |
| test | `apps/daemon/src/room-store.test.ts` |
| create | `apps/daemon/src/room-projector.ts` |
| test | `apps/daemon/src/room-projector.test.ts` |
| create | `apps/daemon/src/coordinator.ts` |
| test | `apps/daemon/src/coordinator.test.ts` |
| modify | `apps/daemon/src/app.ts` |
| modify | `apps/daemon/src/app.test.ts` |
| create | `apps/daemon/src/http-auth.ts` |
| test | `apps/daemon/src/http-api.test.ts` |
| create | `apps/daemon/src/remote-mode.ts` |
| create | `apps/daemon/src/index.ts` |
| test | `apps/daemon/src/remote-mode.test.ts` |
| test | `apps/daemon/src/entry.test.ts` |
| create | `apps/web/package.json` |
| create | `apps/web/tsconfig.json` |
| create | `apps/web/vite.config.ts` |
| create | `apps/web/index.html` |
| create | `apps/web/src/main.tsx` |
| create | `apps/web/src/App.tsx` |
| create | `apps/web/src/api.ts` |
| create | `apps/web/src/storage.ts` |
| create | `apps/web/src/styles.css` |
| test | `apps/web/src/api.test.ts` |
| test | `apps/web/src/App.test.tsx` |
| modify | `package.json` |
| create | `apps/web/vitest.config.ts` |
| create | `apps/web/src/components/SessionPicker.tsx` |
| create | `apps/web/src/components/Composer.tsx` |
| create | `apps/web/src/components/MessageList.tsx` |
| create | `apps/web/src/components/PermissionCard.tsx` |
| create | `apps/web/src/components/RoomScreen.tsx` |
| modify | `apps/web/src/App.tsx` |
| modify | `apps/web/src/styles.css` |
| test | `apps/web/src/RoomScreen.test.tsx` |
| create | `README.md` |

## Global Constraints

- OpenCode service is the source of truth; never edit its database or wrap iTerm2.
- Pin `@opencode/client` to `2.6.7`; discover service with `Service.discover()` and auth headers via `headers(endpoint)` from `@opencode/client/service`.
- Daemon binds `127.0.0.1` only. Tailscale Serve is the only remote path.
- Remote Mode always starts OFF on daemon launch; pairing requires Remote Mode ON.
- Config dir `HAZEL_CONFIG_DIR` (default `~/.config/hazel`) mode `0700`, files containing tokens mode `0600`. SQLite path `HAZEL_DATA_DIR` (default `~/.local/share/hazel`).
- PWA assistant turn shows ordered assistant text + compact tool activity lines; hide reasoning and raw tool output. Multiple assistant messages/parts from one prompt group under one turn.
- Permissions are explicit only; never auto-approve. Any session's permission request appears in the room; menu bar is display-only.
- Service worker caches static app shell only; never API responses or message content.
- Concurrent prompts use OpenCode session inbox semantics; no Hazel ownership lock.
- **Repo rule:** agent writes code/tests/docs only — human runs tests/builds and human commits. Steps below say "human runs" and "human commits".

## Review Focus

- Duplicate send/retry with same `clientMessageId` must return original room message and not call OpenCode prompt twice.
- SSE reconnect or duplicate OpenCode event id must not duplicate text or tool activity in a room turn.
- One prompt producing multiple assistant messages + interleaved tool events must stay one ordered assistant turn under its user bubble.
- Permission asked for an unrelated session must show in room with that session badge and clear when `permission.replied` arrives (even if resolved in TUI).
- SSE fetch auth: token must travel in `Authorization` header using fetch streaming (not browser `EventSource`), and missing/invalid token must be rejected on `/api/events`.

## Steps

### Task 1: Workspace, Shared Types, Auth + Pairing

**Files:**
- Create: `package.json`, `tsconfig.base.json`, `.gitignore`
- Create: `packages/shared/package.json`, `packages/shared/src/types.ts`
- Create: `apps/daemon/package.json`, `apps/daemon/tsconfig.json`
- Create: `apps/daemon/src/config.ts`, `apps/daemon/src/auth.ts`, `apps/daemon/src/app.ts`
- Test: `apps/daemon/src/auth.test.ts`, `apps/daemon/src/app.test.ts`

**Interfaces:**
- Produces `packages/shared/src/types.ts`:
```ts
export type SessionStatus = "running" | "idle" | "needs_permission" | "unknown";
export interface SessionSummary { id: string; title: string; directory: string; status: SessionStatus; updatedAt: number; lastActivity: string | null; }
export interface TextPart { kind: "text"; id: string; text: string; }
export interface ActivityPart { kind: "tool"; id: string; name: string; label: string; state: "running" | "completed" | "failed"; }
export type TurnPart = TextPart | ActivityPart;
export type MessageStatus = "queued" | "running" | "completed" | "failed";
export interface RoomMessage { id: string; clientMessageId: string | null; sessionId: string; sessionTitle: string; role: "user" | "assistant"; text: string | null; parts: TurnPart[]; status: MessageStatus; createdAt: number; openCodeMessageId: string | null; }
export interface PermissionItem { id: string; sessionId: string; sessionTitle: string; title: string; detail: string | null; createdAt: number; }
export type ServerEvent =
  | { type: "sessions.updated"; sessions: SessionSummary[] }
  | { type: "permissions.updated"; permissions: PermissionItem[] }
  | { type: "room.snapshot"; messages: RoomMessage[]; permissions: PermissionItem[] }
  | { type: "room.message.upserted"; message: RoomMessage }
  | { type: "room.message.removed"; id: string };
```
- Produces `config.ts`: `interface DaemonConfig { configDir: string; dataDir: string; adminToken: string; port: number; remoteURL: string | null }`; `loadConfig(env?: Record<string,string|undefined>): DaemonConfig`; creates dirs mode `0700`; reads/creates `admin-token` mode `0600`; default port `4788`; `remoteURL` from `HAZEL_REMOTE_URL` (e.g. `https://mac.tail.ts.net`, null if unset).
- Produces `auth.ts`: `class AuthStore { readonly adminToken: string; constructor(configDir: string, clock?: () => number); createPairingCode(remoteModeEnabled: boolean): { code: string; expiresAt: number }; exchangePairingCode(code: string): string | null; hasValidDeviceToken(token: string | undefined): boolean; hasValidAdminToken(token: string | undefined): boolean; revokeDevices(): void }`. Pairing code 6 digits, TTL 5 minutes, single use; device token 32 random bytes hex; persisted in `auth.json`.
- Produces `app.ts`: `createApp(deps: { auth: AuthStore; getRemoteMode: () => boolean }): Hono` with `GET /api/health`, `POST /api/pair`, `GET /api/admin/status` (admin token only).

- [ ] **Step 1: Write failing auth tests**

```ts
// apps/daemon/src/auth.test.ts
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AuthStore } from "./auth";

test("pairing code requires remote mode, is single-use and expires", () => {
  let now = 1000;
  const auth = new AuthStore(mkdtempSync(join(tmpdir(), "hazel-auth-")), () => now);
  expect(() => auth.createPairingCode(false)).toThrow();
  const { code, expiresAt } = auth.createPairingCode(true);
  expect(code).toMatch(/^\d{6}$/);
  expect(expiresAt).toBe(1000 + 5 * 60_000);
  const token = auth.exchangePairingCode(code);
  expect(token).toMatch(/^[0-9a-f]{64}$/);
  expect(auth.hasValidDeviceToken(token ?? undefined)).toBe(true);
  expect(auth.exchangePairingCode(code)).toBeNull();
  const second = auth.createPairingCode(true);
  now += 5 * 60_000 + 1;
  expect(auth.exchangePairingCode(second.code)).toBeNull();
  auth.revokeDevices();
  expect(auth.hasValidDeviceToken(token ?? undefined)).toBe(false);
});
```

```ts
// apps/daemon/src/app.test.ts
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "./app";
import { AuthStore } from "./auth";

test("pair rejects when remote mode off and admin status needs admin token", async () => {
  const auth = new AuthStore(mkdtempSync(join(tmpdir(), "hazel-app-")));
  let remote = false;
  const app = createApp({ auth, getRemoteMode: () => remote });
  expect((await app.request("/api/health")).status).toBe(200);
  expect((await app.request("/api/admin/status")).status).toBe(401);
  expect((await app.request("/api/admin/status", { headers: { Authorization: `Bearer ${auth.adminToken}` } })).status).toBe(200);
  expect((await app.request("/api/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: "000000" }) })).status).toBe(403);
  remote = true;
  const code = auth.createPairingCode(true);
  const paired = await app.request("/api/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: code.code }) });
  expect(paired.status).toBe(200);
  expect((await paired.json()).token).toMatch(/^[0-9a-f]{64}$/);
});
```

Note: expose `adminToken` as getter on `AuthStore` for this test.

- [ ] **Step 2: Human runs tests to verify failure**

Run: `bun test apps/daemon/src/auth.test.ts apps/daemon/src/app.test.ts`
Expected: FAIL/errors for missing modules.

- [ ] **Step 3: Implement workspace, shared types, config, auth, app skeleton**

Create workspace files; implement `AuthStore` with JSON persistence atomic write; implement Hono app with `crypto.timingSafeEqual`-style constant-time token compare and JSON error helper. `GET /api/health` returns `{ ok: true }`; `GET /api/admin/status` returns `{ remoteMode: getRemoteMode() }`; `POST /api/pair` validates `{ code: string }`, returns `{ token }`.

- [ ] **Step 4: Human runs tests**

Run: `bun test apps/daemon/src/auth.test.ts apps/daemon/src/app.test.ts`
Expected: PASS.

- [ ] **Step 5: Human commits**

`git add package.json tsconfig.base.json packages apps/daemon && git commit -m "feat: add hazel shared types, auth, pairing"`

---

### Task 2: OpenCode Adapter

**Files:**
- Create: `apps/daemon/src/opencode.ts`
- Test: `apps/daemon/src/opencode.test.ts`

**Interfaces:**
- Produces:
```ts
export interface OpenCodeEvent { id: string; type: string; created: number; data: Record<string, unknown>; }
export interface OpenCodePromptResult { id: string; sessionID: string; time: { created: number }; }
export interface OpenCodeAdapter {
  discover(): Promise<void>;
  isConnected(): boolean;
  listSessions(): Promise<SessionSummary[]>;
  prompt(input: { sessionID: string; text: string; id?: string }): Promise<OpenCodePromptResult>;
  listPermissions(): Promise<PermissionItem[]>;
  replyPermission(input: { sessionID: string; requestID: string; decision: "once" | "always" | "reject" }): Promise<void>;
  listMessages(sessionID: string): Promise<Array<Record<string, unknown>>>;
  subscribe(signal: AbortSignal): AsyncIterable<OpenCodeEvent>;
}
export function createLiveAdapter(): OpenCodeAdapter;
```
- Uses `Service.discover({ version: "2.6.7" })`, `headers(endpoint)`, `OpenCode.make({ baseUrl, headers })`.
- `listSessions()` fetches `client.session.list()` + `client.session.active()`, normalizes `title || "(untitled)"`, `directory: location.directory ?? ""`, `updatedAt: time.updated`, status `running` when id in active map else `idle`, sorted by `updatedAt` desc.
- `listPermissions()` calls `client.permission.request.list({})` and maps `data` items using `sessionTitle` fallback sessionID.
- `subscribe()` wraps `client.event.subscribe({ signal })` and yields `{ id, type, created, data }`.

- [ ] **Step 1: Write failing adapter tests with fake client**

```ts
test("normalize sessions sorts by updated and marks active as running", async () => {
  const adapter = createAdapterForTest({
    session: {
      list: async () => ({ data: [ { id: "b", projectID: "p", cost: 0, tokens: {} as any, time: { created: 1, updated: 20 }, location: { directory: "/b" } }, { id: "a", title: "Alpha", projectID: "p", cost: 0, tokens: {} as any, time: { created: 1, updated: 30 }, location: { directory: "/a" } } ], cursor: {} }),
      active: async () => ({ b: { type: "running" } }),
    },
  });
  const sessions = await adapter.listSessions();
  expect(sessions.map((s) => [s.id, s.status, s.title])).toEqual([["a", "idle", "Alpha"], ["b", "running", "(untitled)"]]);
});
```

Add second test: `prompt` forwards `{ sessionID, text, id }` and returns response; `replyPermission` forwards `{ sessionID, requestID, decision }`; `subscribe` maps async iterable events; `listPermissions` maps permission items.

- [ ] **Step 2: Human runs tests to verify failure**

Run: `bun test apps/daemon/src/opencode.test.ts`
Expected: FAIL missing adapter/test factory.

- [ ] **Step 3: Implement adapter**

Export `createAdapterForTest` (or typed factory taking minimal client) used by tests; implement live adapter; discover failure sets connected false and throws typed `OpenCodeUnavailableError`.

- [ ] **Step 4: Human runs tests**

Run: `bun test apps/daemon/src/opencode.test.ts`
Expected: PASS.

- [ ] **Step 5: Human commits**

`git add apps/daemon/src/opencode.ts apps/daemon/src/opencode.test.ts && git commit -m "feat: add opencode client adapter"`

---

### Task 3: Session Monitor + Event Hub

**Files:**
- Create: `apps/daemon/src/event-hub.ts`, `apps/daemon/src/session-monitor.ts`
- Test: `apps/daemon/src/session-monitor.test.ts`

**Interfaces:**
- Produces `EventHub`: `publish(event: ServerEvent): void`; `subscribe(listener: (event: ServerEvent) => void): () => void`.
- Produces `SessionMonitor`:
```ts
export class SessionMonitor {
  constructor(adapter: Pick<OpenCodeAdapter, "listSessions" | "listPermissions">, hub: EventHub);
  async refresh(): Promise<void>;
  handleEvent(event: OpenCodeEvent): void;
  getSessions(): SessionSummary[];
  getPermissions(): PermissionItem[];
  setPermissionList(items: PermissionItem[]): void;
}
```
- Status mapping: `session.execution.started` → running; `session.execution.succeeded|failed|interrupted` → idle; `permission.asked` → add permission item and mark session `needs_permission`; `permission.replied` → remove permission by `requestID` and rederive status (running if active else idle); `session.created|renamed|deleted|status|idle` update session list/status and sessionTitle on permissions.

- [ ] **Step 1: Write failing monitor tests**

```ts
test("permission events add and clear per-session permission and update status", async () => {
  const hub = new EventHub();
  const seen: ServerEvent[] = [];
  hub.subscribe((e) => seen.push(e));
  const monitor = new SessionMonitor(fakeAdapter([
    { id: "s1", title: "One", directory: "/one", status: "idle", updatedAt: 10, lastActivity: null },
  ], []), hub);
  await monitor.refresh();
  monitor.handleEvent({ id: "e1", type: "permission.asked", created: 1, data: { id: "perm1", sessionID: "s1", action: "bash", resources: ["rm -rf /tmp/x"], message: "Allow command?" } });
  expect(monitor.getPermissions()).toHaveLength(1);
  expect(monitor.getPermissions()[0]?.detail).toBe("rm -rf /tmp/x");
  expect(monitor.getSessions()[0]?.status).toBe("needs_permission");
  monitor.handleEvent({ id: "e2", type: "permission.replied", created: 2, data: { sessionID: "s1", requestID: "perm1", reply: "once" } });
  expect(monitor.getPermissions()).toHaveLength(0);
  expect(monitor.getSessions()[0]?.status).toBe("idle");
  expect(seen.some((e) => e.type === "permissions.updated")).toBe(true);
  expect(seen.some((e) => e.type === "sessions.updated")).toBe(true);
});
```

Add test: `session.execution.started` sets running; `session.execution.succeeded` sets idle; `refresh()` loads sessions + permissions and emits both events.

- [ ] **Step 2: Human runs tests to verify failure**

Run: `bun test apps/daemon/src/session-monitor.test.ts`
Expected: FAIL missing modules.

- [ ] **Step 3: Implement EventHub + SessionMonitor**

Implement in-memory maps; no polling; dedupe by event id within monitor if same id repeated; broadcast after each state change.

- [ ] **Step 4: Human runs tests**

Run: `bun test apps/daemon/src/session-monitor.test.ts`
Expected: PASS.

- [ ] **Step 5: Human commits**

`git add apps/daemon/src/event-hub.ts apps/daemon/src/session-monitor.ts apps/daemon/src/session-monitor.test.ts && git commit -m "feat: track sessions and permissions"`

---

### Task 4: Room Store (SQLite)

**Files:**
- Create: `apps/daemon/src/room-store.ts`
- Test: `apps/daemon/src/room-store.test.ts`

**Interfaces:**
- Produces:
```ts
export class RoomStore {
  constructor(dbPath: string);
  getUserByClientMessageId(clientMessageId: string): RoomMessage | null;
  createUserMessage(input: { clientMessageId: string; sessionId: string; sessionTitle: string; text: string; openCodeMessageId: string | null; createdAt: number }): RoomMessage;
  createAssistantMessage(input: { sessionId: string; sessionTitle: string; createdAt: number }): RoomMessage;
  updateMessage(id: string, patch: { parts?: TurnPart[]; status?: MessageStatus; openCodeMessageId?: string | null; sessionTitle?: string }): RoomMessage | null;
  getMessage(id: string): RoomMessage | null;
  listMessages(): RoomMessage[];
  close(): void;
}
```
- SQLite table `room_messages` with columns `id TEXT PRIMARY KEY, client_message_id TEXT UNIQUE, opencode_message_id TEXT, session_id TEXT NOT NULL, session_title TEXT NOT NULL, role TEXT NOT NULL, text TEXT, parts TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL, created_at INTEGER NOT NULL`; WAL mode; parent dirs created.

- [ ] **Step 1: Write failing store tests**

```ts
test("persists user and assistant messages and enforces unique clientMessageId", () => {
  const db = join(mkdtempSync(join(tmpdir(), "hazel-store-")), "room.sqlite");
  const store = new RoomStore(db);
  const user = store.createUserMessage({ clientMessageId: "c1", sessionId: "s1", sessionTitle: "One", text: "hi", openCodeMessageId: "om1", createdAt: 10 });
  expect(store.getUserByClientMessageId("c1")?.id).toBe(user.id);
  expect(() => store.createUserMessage({ clientMessageId: "c1", sessionId: "s1", sessionTitle: "One", text: "again", openCodeMessageId: null, createdAt: 11 })).toThrow();
  const assistant = store.createAssistantMessage({ sessionId: "s1", sessionTitle: "One", createdAt: 12 });
  store.updateMessage(assistant.id, { status: "running", parts: [{ kind: "text", id: "p1", text: "hel" }] });
  store.close();
  const reopened = new RoomStore(db);
  expect(reopened.listMessages().map((m) => [m.role, m.status])).toEqual([["user", "queued"], ["assistant", "running"]]);
  expect(reopened.getMessage(assistant.id)?.parts[0]).toEqual({ kind: "text", id: "p1", text: "hel" });
  reopened.close();
});
```

- [ ] **Step 2: Human runs tests to verify failure**

Run: `bun test apps/daemon/src/room-store.test.ts`
Expected: FAIL missing module.

- [ ] **Step 3: Implement RoomStore**

Use `bun:sqlite`; parse/stringify `parts`; list ordered by `created_at ASC, rowid ASC`; map rows to shared `RoomMessage`.

- [ ] **Step 4: Human runs tests**

Run: `bun test apps/daemon/src/room-store.test.ts`
Expected: PASS.

- [ ] **Step 5: Human commits**

`git add apps/daemon/src/room-store.ts apps/daemon/src/room-store.test.ts && git commit -m "feat: add sqlite room store"`

---

### Task 5: Room Projector (Event Correlation + Resync)

**Files:**
- Create: `apps/daemon/src/room-projector.ts`
- Test: `apps/daemon/src/room-projector.test.ts`

**Interfaces:**
- Produces `RoomProjector`:
```ts
export class RoomProjector {
  constructor(store: RoomStore, hub: EventHub, adapter: Pick<OpenCodeAdapter, "listMessages">, titleForSession: (sessionId: string) => string);
  registerPrompt(input: { userMessageId: string; sessionId: string; openCodeMessageId: string | null; startedAt: number }): void;
  handleEvent(event: OpenCodeEvent): void;
  async resyncActiveTurn(sessionId: string): Promise<void>;
  listMessages(): RoomMessage[];
  hasActiveTurn(sessionId: string): boolean;
}
```
- Behavior:
  - `seenEventIds` set ignores duplicate `event.id`.
  - Active turn keyed by `sessionID` until `session.execution.succeeded|failed|interrupted`; events for sessions with no active turn are ignored for room.
  - `session.text.delta` appends/creates text part id `${assistantMessageID}:${ordinal}` in first-seen order, status `running`.
  - `session.text.ended` sets part text to final `data.text`.
  - `session.tool.input.started` creates tool part with `id: data.id`, `name: data.name`, `label: data.name`, state `running`; `session.tool.progress` keeps running; `session.tool.success` sets completed; `session.tool.failed` sets failed. Never store tool input/output/reasoning.
  - `session.execution.succeeded` — create assistant message if none, status completed, remove active turn. `session.execution.failed` — status failed, text null, parts existing; remove active turn. `session.execution.interrupted` — status failed, remove turn.
  - Every update persists via `store.updateMessage` and emits `room.message.upserted`.
  - `resyncActiveTurn` only when active turn exists: fetch `adapter.listMessages(sessionId)`, take assistant messages with `time.created >= turn.startedAt` up to next user message, rebuild parts from content array (`text` parts -> TextPart, `tool` parts -> ActivityPart with name/label and state mapping completed/error/running/streaming), update assistant message.

- [ ] **Step 1: Write failing projector tests**

```ts
test("groups multiple assistant messages and tool activity into one turn, ignores duplicates", () => {
  const store = new RoomStore(":memory:");
  const hub = new EventHub();
  const projector = new RoomProjector(store, hub, fakeMessages([]), () => "One");
  const user = store.createUserMessage({ clientMessageId: "c1", sessionId: "s1", sessionTitle: "One", text: "fix bug", openCodeMessageId: "u1", createdAt: 10 });
  projector.registerPrompt({ userMessageId: user.id, sessionId: "s1", openCodeMessageId: "u1", startedAt: 10 });
  projector.handleEvent({ id: "e1", type: "session.text.delta", created: 11, data: { sessionID: "s1", assistantMessageID: "a1", ordinal: 0, delta: "Hel" } });
  projector.handleEvent({ id: "e1", type: "session.text.delta", created: 11, data: { sessionID: "s1", assistantMessageID: "a1", ordinal: 0, delta: "Hel" } });
  projector.handleEvent({ id: "e2", type: "session.tool.input.started", created: 12, data: { sessionID: "s1", assistantMessageID: "a1", id: "t1", name: "bash" } });
  projector.handleEvent({ id: "e3", type: "session.tool.success", created: 13, data: { sessionID: "s1", assistantMessageID: "a1", id: "t1", content: [], executed: true } });
  projector.handleEvent({ id: "e4", type: "session.text.delta", created: 14, data: { sessionID: "s1", assistantMessageID: "a2", ordinal: 0, delta: "Done" } });
  projector.handleEvent({ id: "e5", type: "session.execution.succeeded", created: 15, data: { sessionID: "s1" } });
  const assistant = projector.listMessages().find((m) => m.role === "assistant");
  expect(assistant?.status).toBe("completed");
  expect(assistant?.parts.map((p) => p.kind === "text" ? p.text : `${p.name}:${p.state}`)).toEqual(["Hel", "bash:completed", "Done"]);
  expect(projector.hasActiveTurn("s1")).toBe(false);
});
```

Add tests:
- tool fail sets state failed and label; reasoning events ignored.
- user message for another session: events for s2 without active turn ignored; permission events are not handled here.
- duplicate `clientMessageId` idempotency is coordinator/app test, not here.
- resync rebuilds active turn parts on SSE reconnect.

- [ ] **Step 2: Human runs tests to verify failure**

Run: `bun test apps/daemon/src/room-projector.test.ts`
Expected: FAIL missing module.

- [ ] **Step 3: Implement RoomProjector**

Keep active turn state in memory; update assistant message in place; emit hub update; ignore unknown event types/types missing `sessionID`.

- [ ] **Step 4: Human runs tests**

Run: `bun test apps/daemon/src/room-projector.test.ts`
Expected: PASS.

- [ ] **Step 5: Human commits**

`git add apps/daemon/src/room-projector.ts apps/daemon/src/room-projector.test.ts && git commit -m "feat: project opencode events into room turns"`

---

### Task 6: Daemon Coordinator (Prompt Idempotency, Permission Reply, SSE Loop)

**Files:**
- Create: `apps/daemon/src/coordinator.ts`
- Test: `apps/daemon/src/coordinator.test.ts`

**Interfaces:**
- Produces `Coordinator`:
```ts
export class Coordinator {
  constructor(deps: { adapter: OpenCodeAdapter; monitor: SessionMonitor; projector: RoomProjector; store: RoomStore; hub: EventHub; clock?: () => number });
  async start(): Promise<void>;
  stop(): void;
  async sendMessage(input: { sessionId: string; text: string; clientMessageId: string }): Promise<RoomMessage>;
  async replyPermission(input: { sessionId: string; requestId: string; decision: "once" | "always" | "reject" }): Promise<void>;
  isConnected(): boolean;
}
```
- `sendMessage`: if existing user message for `clientMessageId`, return it without prompting OpenCode. Else verify session exists in monitor (throw `SessionNotFoundError`), create user room message status `queued`, call `adapter.prompt({ sessionID: sessionId, text, id: clientMessageId })` (OpenCode idempotency), update openCodeMessageId/status running, `projector.registerPrompt`, emit upsert. On prompt failure update status failed and rethrow.
- `start()`: `adapter.discover()` then `monitor.refresh()`; launch background event loop consuming `adapter.subscribe(abortController.signal)`, feeding monitor.handleEvent then projector.handleEvent; on stream end/error: reconnect with backoff 1s→30s, `monitor.refresh()` and `projector.resyncActiveTurn(sessionId)` for active turns; publish initial snapshots.
- `replyPermission`: call adapter.replyPermission; monitor will clear on event; optimistic removal allowed only after API success.
- `stop()`: abort loop.

- [ ] **Step 1: Write failing coordinator tests**

Use fake adapter with async generator controllable push; tests:
```ts
test("duplicate clientMessageId returns original message and prompts once", async () => {
  const ... setup store/monitor/projector/coordinator with fake adapter counting prompt calls ...
  const first = await coordinator.sendMessage({ sessionId: "s1", text: "hi", clientMessageId: "c1" });
  const second = await coordinator.sendMessage({ sessionId: "s1", text: "hi again", clientMessageId: "c1" });
  expect(second.id).toBe(first.id);
  expect(promptCalls).toBe(1);
});
```
Add tests:
- unknown session throws `SessionNotFoundError` and does not prompt.
- prompt failure marks user message failed and rethrows.
- event loop routes events to monitor and projector; after generator ends, reconnects and calls monitor.refresh, resyncActiveTurn.
- replyPermission forwards decision to adapter.

- [ ] **Step 2: Human runs tests to verify failure**

Run: `bun test apps/daemon/src/coordinator.test.ts`
Expected: FAIL missing module.

- [ ] **Step 3: Implement Coordinator**

Handle `OpenCodeUnavailableError` by publishing sessions empty? Keep connected flag false; retry discovery. Emit `sessions.updated` initial; event hub already broadcasts from monitor/projector.

- [ ] **Step 4: Human runs tests**

Run: `bun test apps/daemon/src/coordinator.test.ts`
Expected: PASS.

- [ ] **Step 5: Human commits**

`git add apps/daemon/src/coordinator.ts apps/daemon/src/coordinator.test.ts && git commit -m "feat: coordinate prompts, events, permissions"`

---

### Task 7: Full HTTP API + SSE + Static Serving

**Files:**
- Modify: `apps/daemon/src/app.ts` (replace Task 1 signature with `createApp(deps)`)
- Modify: `apps/daemon/src/app.test.ts` (update Task 1 tests to full deps)
- Create: `apps/daemon/src/http-auth.ts`
- Test: `apps/daemon/src/http-api.test.ts`

**Interfaces:**
- `createApp(deps: { auth: AuthStore; coordinator: Coordinator; monitor: SessionMonitor; projector: RoomProjector; hub: EventHub; remoteMode: { get: () => boolean; set: (enabled: boolean) => Promise<void> }; port: number; remoteURL: string | null; staticDir?: string })`
- Auth middleware: accepts `Authorization: Bearer <token>` where token is valid device token OR admin token. Admin routes require admin token only. Public: `GET /api/health`, `POST /api/pair`, static assets.
- Routes:
  - `GET /api/health` → `{ ok: boolean; opencodeConnected: boolean; remoteMode: boolean }` (remoteMode optional but useful for PWA banner; keep public? maybe no auth can learn state; okay return only `{ ok: coordinator.isConnected() }` public; authenticated `/api/status`? Keep spec simple: public health `{ ok: true, opencodeConnected }`).
  - `GET /api/sessions` → `{ data: SessionSummary[] }`.
  - `GET /api/room/messages` → `{ messages: RoomMessage[]; permissions: PermissionItem[] }`.
  - `POST /api/room/messages` body `{ sessionId: string; text: string; clientMessageId: string }` → `201 { message }`, existing returns `200 { message }`; validation errors 400; missing session 404.
  - `POST /api/permissions/:sessionId/:requestId` body `{ decision: "once" | "always" | "reject" }` → `204`.
  - `GET /api/events` — SSE `text/event-stream`, sends initial `room.snapshot`, `sessions.updated`, `permissions.updated`, then hub events as `event: <type>\ndata: <json>\n\n`; heartbeat comment `: ping` every 20s; closes on client abort; requires auth header (no query token).
  - `POST /api/pair` body `{ code }` → `200 { token }` when remoteMode true, `403` when off, `401` invalid/expired.
  - Admin (`/api/admin/*`, admin bearer only):
    - `GET /api/admin/status` → `{ remoteMode, opencodeConnected, port, remoteURL }`
    - `POST /api/admin/remote-mode` body `{ enabled: boolean }` → `{ remoteMode }`
    - `POST /api/admin/pairing-code` → `{ code, expiresAt, url }` where `url = "${remoteURL}/#pair=${code}"`; 403 if remote mode off, 400 if `remoteURL` not configured
    - `POST /api/admin/revoke-devices` → `204`
  - Static: serve `staticDir` files with SPA fallback to `index.html` for non-`/api` GET; if `staticDir` unset return 404 for `/`.

- [ ] **Step 1: Write failing HTTP API tests**

Use Hono `app.request` with fake coordinator/projector; for SSE use `app.request('/api/events', { headers: { Authorization: ... }})` and read first chunks with AbortController; test:
- `/api/sessions` 401 without token, 200 with device token, sorted data.
- `/api/events` 401 without token; with token receives `room.snapshot` event and `sessions.updated`.
- duplicate `POST /api/room/messages` returns same `message.id` both times.
- permission route calls coordinator with decision; 204.
- admin routes rejected with device token, accepted with admin token; remote-mode set calls remoteMode.set.
- pairing 403 when remoteMode false, 200 after set true.

- [ ] **Step 2: Human runs tests to verify failure**

Run: `bun test apps/daemon/src/http-api.test.ts`
Expected: FAIL new routes/tests.

- [ ] **Step 3: Implement routes/middleware/SSE/static**

Use Hono `streamSSE`; parse JSON safely with 400 on invalid body; do not log Authorization headers or message text by default.

- [ ] **Step 4: Human runs tests**

Run: `bun test apps/daemon/src/http-api.test.ts`
Expected: PASS.

- [ ] **Step 5: Human commits**

`git add apps/daemon/src/app.ts apps/daemon/src/http-auth.ts apps/daemon/src/http-api.test.ts && git commit -m "feat: expose hazel http and sse api"`

---

### Task 8: Remote Mode Controller + Daemon Entrypoint

**Files:**
- Create: `apps/daemon/src/remote-mode.ts`, `apps/daemon/src/index.ts`
- Test: `apps/daemon/src/remote-mode.test.ts`, `apps/daemon/src/entry.test.ts`

**Interfaces:**
- Produces:
```ts
export interface CommandRunner { run(command: string, args: string[]): Promise<{ exitCode: number; stdout: string; stderr: string }>; }
export interface RemoteModeController { readonly enabled: boolean; setEnabled(enabled: boolean): Promise<void>; }
export class TailscaleServeController implements RemoteModeController {
  constructor(runner: CommandRunner, port: number, bin?: string);
  get enabled(): boolean;
  setEnabled(enabled: boolean): Promise<void>;
}
```
- `enable`: `runner.run(bin ?? "tailscale", ["serve", "--bg", \`http://127.0.0.1:${port}\`])`; non-zero exit throws `RemoteModeError` and leaves `enabled=false`; success sets true. `disable`: `runner.run(bin ?? "tailscale", ["serve", "reset"])`; success sets false; if already false no-op. On daemon startup call `setEnabled(false)` best-effort to reconcile OFF.
- Entrypoint `main()` in `index.ts`:
  - `export async function startDaemon(options: { config: DaemonConfig; adapter?: OpenCodeAdapter; controller?: RemoteModeController }): Promise<{ url: string; port: number; stop: () => Promise<void> }>`
  - Load config, open RoomStore at `${dataDir}/hazel.sqlite`, create adapter (default live), EventHub, SessionMonitor, RoomProjector, Coordinator. Reserve actual port before constructing controller/app: if `config.port === 0`, create `Bun.serve` with a delegating handler variable (`let handler: (req: Request) => Response | Promise<Response>`), read `server.port`, then build controller/app and assign `handler = (req) => app.fetch(req)`; if fixed port, construct directly. Create `TailscaleServeController(runner, actualPort)`, call `controller.setEnabled(false)` best-effort (reconciled OFF), create app with `port: actualPort`, `remoteURL: config.remoteURL`, `staticDir` = `apps/web/dist` if exists. Call `await coordinator.start()`. Write `runtime.json` `{ pid, port, startedAt }` in configDir mode 0600. `stop()` stops coordinator, calls `controller.setEnabled(false)` best-effort, closes store, stops server, deletes runtime.json. SIGINT/SIGTERM call stop and exit.
- Test RemoteMode args/failure/no-op; entry test: call `startDaemon({ config: loadConfig({ HAZEL_CONFIG_DIR: tempConfig, HAZEL_DATA_DIR: tempData, HAZEL_PORT: "0", HAZEL_REMOTE_URL: "https://mac.tail.ts.net" }), adapter: fakeAdapter, controller: fakeController })`; fetch `${url}/api/health` returns 200; runtime.json exists with returned port; `stop()` deletes runtime.json.

- [ ] **Step 1: Write failing remote-mode test**

```ts
test("enable runs tailscale serve, disable runs reset, failure stays off", async () => {
  const calls: string[][] = [];
  let fail = false;
  const runner = { async run(cmd: string, args: string[]) { calls.push([cmd, ...args]); return { exitCode: fail ? 1 : 0, stdout: "", stderr: fail ? "no tailscale" : "" }; } };
  const ctrl = new TailscaleServeController(runner, 4788);
  await ctrl.setEnabled(true);
  expect(calls[0]).toEqual(["tailscale", "serve", "--bg", "http://127.0.0.1:4788"]);
  expect(ctrl.enabled).toBe(true);
  await ctrl.setEnabled(false);
  expect(calls[1]).toEqual(["tailscale", "serve", "reset"]);
  expect(ctrl.enabled).toBe(false);
  fail = true;
  await expect(ctrl.setEnabled(true)).rejects.toThrow();
  expect(ctrl.enabled).toBe(false);
});
```

- [ ] **Step 2: Human runs tests to verify failure**

Run: `bun test apps/daemon/src/remote-mode.test.ts apps/daemon/src/entry.test.ts`
Expected: FAIL missing modules.

- [ ] **Step 3: Implement remote-mode + entrypoint**

Use `Bun.spawn` or `node:child_process` execFile wrapper for Python; handle missing binary error. Entry test: temp config/data dirs, env `HAZEL_PORT=0`, `HAZEL_SKIP_TAILSCALE=1`? For tests avoid calling real tailscale; use fake controller injection into `startDaemon`? Expose `startDaemon(options: { config: DaemonConfig; controller?: RemoteModeController; adapter?: OpenCodeAdapter })`. Default creates live. Test passes fake controller/adapter so no network/tailscale. Good.

- [ ] **Step 4: Human runs tests**

Run: `bun test apps/daemon/src/remote-mode.test.ts apps/daemon/src/entry.test.ts`
Expected: PASS.

- [ ] **Step 5: Human commits**

`git add apps/daemon/src/remote-mode.ts apps/daemon/src/index.ts apps/daemon/src/remote-mode.test.ts apps/daemon/src/entry.test.ts && git commit -m "feat: add remote mode controller and daemon entry"`

---

### Task 9: PWA Shell, API Client, Pairing, SSE Fetch Streaming

**Files:**
- Create: `apps/web/package.json`, `apps/web/tsconfig.json`, `apps/web/vite.config.ts`, `apps/web/index.html`
- Create: `apps/web/src/main.tsx`, `apps/web/src/App.tsx`, `apps/web/src/api.ts`, `apps/web/src/storage.ts`, `apps/web/src/styles.css`
- Test: `apps/web/src/api.test.ts`, `apps/web/src/App.test.tsx`, `apps/web/vitest.config.ts` (or in vite config)
- Modify: root `package.json` scripts `test:web`, `build:web`

**Interfaces:**
- `api.ts`:
```ts
export interface HazelApi {
  health(): Promise<{ ok: boolean; opencodeConnected: boolean }>;
  pair(code: string): Promise<{ token: string }>;
  getSessions(): Promise<SessionSummary[]>;
  getRoom(): Promise<{ messages: RoomMessage[]; permissions: PermissionItem[] }>;
  sendMessage(input: { sessionId: string; text: string; clientMessageId: string }): Promise<RoomMessage>;
  replyPermission(sessionId: string, requestId: string, decision: "once" | "always" | "reject"): Promise<void>;
  streamEvents(onEvent: (event: ServerEvent) => void, signal?: AbortSignal): Promise<void>;
}
export function createApi(baseUrl: string, token: string | null): HazelApi;
```
- `streamEvents` uses `fetch(new URL("/api/events", baseUrl), { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal })`, reads `response.body.getReader()` with `TextDecoder`, splits `\n\n` frames, parses `event:`/`data:` lines, JSON.parse data, calls onEvent. Never uses `EventSource`; throws on non-2xx.
- `storage.ts`: `getToken()`, `setToken(token)`, `clearToken()` localStorage key `hazel.deviceToken`; `consumePairCodeFromHash(locationHash): string | null`.
- `App.tsx`: pairing flow — on mount check `#pair=CODE`, exchange via unauthenticated base api, store token, clear hash; if no token show code entry form; after token show room shell (Task 10 components); connection indicator.
- PWA config: vite-plugin-pwa `registerType: "autoUpdate"`, manifest name `HazelChat`, display `standalone`, theme/background colors, `workbox.navigateFallbackDenylist: [/^\/api\//]` and `runtimeCaching: []` so API never cached.

- [ ] **Step 1: Write failing API tests**

```ts
test("streamEvents sends bearer header and parses chunked SSE frames", async () => {
  const frames = [
    'event: sessions.updated\ndata: {"type":"sessions.updated","sessions":[]}\n\n',
    'event: permissions.updated\ndata: {"type":"permissions.updated","permissions":[]}\n\n',
  ];
  let seenAuth = "";
  const api = createApi("http://localhost:4788", "tok");
  const events: ServerEvent[] = [];
  globalThis.fetch = (async (input: any, init: any) => {
    expect(String(input)).toBe("http://localhost:4788/api/events");
    seenAuth = init.headers.Authorization;
    const encoder = new TextEncoder();
    const chunks = frames.map((f) => encoder.encode(f));
    return new Response(new ReadableStream({ start(c) { chunks.forEach((ch) => c.enqueue(ch)); c.close(); } }), { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
  await api.streamEvents((e) => events.push(e));
  expect(seenAuth).toBe("Bearer tok");
  expect(events.map((e) => e.type)).toEqual(["sessions.updated", "permissions.updated"]);
});
```

Add tests: non-2xx stream rejects; `createApi` sends JSON body and Authorization on `sendMessage`; `App` consumes `#pair=123456`, calls `POST /api/pair`, stores token, removes hash; missing token shows pairing form; health offline shows disconnected banner. Mock fetch in App tests.

- [ ] **Step 2: Human runs tests to verify failure**

Run: `bun run --cwd apps/web test` (or root `bun run test:web`)
Expected: FAIL missing files.

- [ ] **Step 3: Implement PWA scaffold, api, storage, pairing shell**

Use Vite React TS; keep baseUrl relative `""` since daemon serves same origin. If fetch returns 401 clear token and show pairing screen.

- [ ] **Step 4: Human runs tests and build**

Run: `bun run --cwd apps/web test && bun run --cwd apps/web build`
Expected: tests PASS; `apps/web/dist/index.html` and `assets/` generated.

- [ ] **Step 5: Human commits**

`git add package.json apps/web && git commit -m "feat: scaffold hazelchat pwa and api client"`

---

### Task 10: Room UI — Session Picker, Composer, Timeline, Permissions

**Files:**
- Create: `apps/web/src/components/SessionPicker.tsx`, `Composer.tsx`, `MessageList.tsx`, `PermissionCard.tsx`, `RoomScreen.tsx`
- Modify: `apps/web/src/App.tsx`, `apps/web/src/styles.css`
- Test: `apps/web/src/RoomScreen.test.tsx`

**Interfaces:**
- `RoomScreen` props `{ api: HazelApi; onUnauthorized: () => void }`; owns state:
  - `sessions: SessionSummary[]`, `selectedSessionId: string | null` (default first session; last-used in `localStorage.hazel.lastSessionId` if still exists),
  - `messages: RoomMessage[]`, `permissions: PermissionItem[]`, `connected: boolean`, `error: string | null`.
- Mount: fetch `getSessions`, `getRoom`, start `streamEvents`; on `sessions.updated` set sessions and fix selected; on `room.snapshot` replace messages/permissions; on `room.message.upserted` replace/append by id; on `permissions.updated` set permissions; on stream error set connected false and retry every 2s until signal aborted.
- `SessionPicker`: button shows selected session title + status badge; menu items sorted as array order, each `title`, `directory`, status label; empty state "No recent sessions".
- `Composer`: textarea + session badge; send disabled when empty/no selected/offline? allow send when connected; on submit generates `clientMessageId = crypto.randomUUID()`, optimistic user bubble locally only after `api.sendMessage` response? Better optimistic with status queued and replace on response; on failure show retry retaining same clientMessageId. Simpler: call API then rely on response/event; button disabled while sending. Tests can assert `sendMessage` called with selected sessionId, text, nonempty clientMessageId. Retrying failed preserves clientMessageId (store pending `{text, clientMessageId}` in component state).
- `MessageList`: render user bubble text + session badge; assistant message bubble grouped per `TurnPart` order: text parts paragraphs, tool parts compact line `name — state` (or label). Ignore hidden fields. `aria-label` for status.
- `PermissionCard`: renders `title`, `detail`, session badge, buttons Allow once (`once`), Always (`always`), Deny (`reject`); calls `api.replyPermission`; disable while pending; on error show error text.
- Responsive mobile-first CSS; large tap targets (min 44px buttons), safe-area padding, wrap text, high contrast.

- [ ] **Step 1: Write failing RoomScreen tests**

Tests with fake `HazelApi`:
```tsx
test("selects session, sends tagged message, streams text and compact tool activity", async () => {
  // fake api returns two sessions (running/idle), empty room, controllable event queue
  // render RoomScreen; wait for session title "Alpha"
  // open picker, choose "Beta" (id s2); type "fix tests"; click Send
  // expect sendMessage called with { sessionId: "s2", text: "fix tests", clientMessageId: expect.any(String) }
  // push event room.message.upserted assistant with parts [{kind:"text",text:"Working"},{kind:"tool",name:"bash",label:"bash",state:"completed"}]
  // expect screen shows "Working" and "bash" + "completed", and user bubble has Beta badge
});
```
Add tests:
- permissions from `room.snapshot` for session s1 show card; clicking Deny calls `replyPermission("s1","perm1","reject")`; `permissions.updated` empty removes card.
- failed send shows error and retry preserves same clientMessageId.
- stream error shows disconnected banner and reconnect calls `streamEvents` again (use fake timers).
- empty session list shows "No recent sessions" and disabled send.

- [ ] **Step 2: Human runs tests to verify failure**

Run: `bun run --cwd apps/web test`
Expected: FAIL missing components/tests.

- [ ] **Step 3: Implement components + RoomScreen**

Keep all API access via `HazelApi` prop; no direct fetch in components. Use optimistic pending message? For retry test, implement pending state with same clientMessageId; on success clear pending; append returned message only if not already in list (dedupe by id). Keep message list scrolled to bottom on new message (jsdom no scrollIntoView unless stub; guard with optional call).

- [ ] **Step 4: Human runs tests and build**

Run: `bun run --cwd apps/web test && bun run --cwd apps/web build`
Expected: PASS and build succeeds.

- [ ] **Step 5: Human commits**

`git add apps/web && git commit -m "feat: add hazelchat room ui"`

---

### Task 11: Operator README + Manual Smoke Checklist

**Files:**
- Create: `README.md` (or append project section if exists)
- Test: manual smoke checklist

**Interfaces:**
- Documents prerequisites: Bun 1.4.5, OpenCode v2.6.7 service running (`opencode service status`), Tailscale app/CLI installed on Mac and phone (same tailnet) for remote mode, PWA served from daemon.
- Commands: `bun install`; `bun test`; `bun run --cwd apps/web build`; start daemon `bun run apps/daemon/src/index.ts` (env `HAZEL_PORT=4788`); run PWA dev `bun run --cwd apps/web dev`.
- Explains config dirs, `admin-token` file, pairing via admin API/menu app, Remote Mode starts OFF, `tailscale serve` commands, security notes, limitations (lid close sleeps, OpenCode API experimental pinned 2.6.7).
- Manual smoke steps (human-run):
  1. Start daemon, confirm `curl http://127.0.0.1:4788/api/health`.
  2. With admin token, `POST /api/admin/remote-mode {"enabled":true}`, `POST /api/admin/pairing-code`, open PWA via Tailscale HTTPS with `#pair=CODE`, confirm token stored and reload stays paired.
  3. Session picker lists recent sessions with status badges; pick a non-running/safe test session; send prompt; confirm streamed text + compact tool line appears; confirm same session in OpenCode TUI still works.
  4. Trigger/observe permission request if safe; from PWA deny/allow once; verify removed.
  5. Turn Remote Mode off; confirm phone cannot reach PWA; localhost still works.
  6. Verify PWA installable via browser manifest/service worker; verify `/api/room/messages` not in cache.
  7. SSE disconnect/reconnect test (kill/restart daemon or network) shows banner and resumes.

- [ ] **Step 1: Write README**

- [ ] **Step 2: Human runs full test suite + web build**

Run: `bun test && bun run --cwd apps/web test && bun run --cwd apps/web build`
Expected: all PASS.

- [ ] **Step 3: Human performs manual smoke checklist**

Record results in `README.md` checklist.

- [ ] **Step 4: Human commits**

`git add README.md && git commit -m "docs: add hazel daemon and pwa runbook"`

## Verification

- Human runs `bun test apps/daemon/src` — all daemon tests PASS.
- Human runs `bun run --cwd apps/web test` — all web tests PASS.
- Human runs `bun run --cwd apps/web build` — `apps/web/dist/index.html` generated.
- Human runs manual smoke checklist in `README.md` (T11).

## Daemon implementation addendum — 2026-12-29

Current reality after `feat/hazel-chat-pwa` merged: `apps/web/` PWA exists (Vite React, Vercel deployed, attachments/media/demo). Daemon work now targets `apps/daemon/` only; PWA tasks T9-T11 are already implemented. Deviations from earlier daemon steps:

- `apps/daemon` is standalone (own `package.json`, Bun + TypeScript + Hono); do **not** create root workspace `package.json` or `packages/shared`. Daemon-local types mirror `apps/web/src/types.ts`.
- No static PWA serving in daemon. Daemon serves JSON/SSE/upload API on `127.0.0.1` only; PWA on Vercel calls it over Tailscale Serve HTTPS.
- Add CORS middleware: allowed origins from `HAZEL_ALLOWED_ORIGINS` (comma-separated, exact match; also allow `http://localhost:5173` / `http://127.0.0.1:5173` for dev). Handle OPTIONS preflight; allow `Authorization, Content-Type`; methods GET/POST; no credentials.
- Config adds `pwaURL: string | null` from `HAZEL_PWA_URL` alongside `remoteURL`. Admin pairing-code response `{ code, expiresAt, url }`: if `pwaURL` set, `url = ${pwaURL}/#pair=${code}&api=${encodeURIComponent(remoteURL)}` (requires both pwaURL and remoteURL); else legacy `${remoteURL}/#pair=${code}`. Admin status returns `{ remoteMode, opencodeConnected, port, remoteURL, pwaURL }`.
- Uploads: `POST /api/uploads` (bearer auth, multipart field `file`) stores file under `${dataDir}/uploads/<attachmentId>/<safeName>` (20MB max), metadata in daemon storage; returns `{ attachment: { id, name, mime, size, url } }` where `url = /api/uploads/<id>?k=<secret>`. Add public `GET /api/uploads/:id?k=...` media route validating per-attachment secret, streaming bytes with correct `Content-Type` (no bearer required so `<img>/<video>` work; unguessable key + UUID id). Room send accepts `attachments: Attachment[]`; daemon maps ready attachments to OpenCode prompt `files: [{ uri: file://<storedPath>, name, description? }]`; store attachments on user room message; assistant/room events unchanged. Validate attachments exist/belong; max 10 per message.
- `POST /api/room/messages` body `{ sessionId, text, clientMessageId, attachments?: Attachment[] }`; existing idempotency by `clientMessageId`.
- Keep daemon README/runbook at `apps/daemon/README.md` with env vars (`HAZEL_PORT`, `HAZEL_REMOTE_URL`, `HAZEL_PWA_URL`, `HAZEL_ALLOWED_ORIGINS`) and manual smoke for Vercel PWA pairing over Tailscale.
