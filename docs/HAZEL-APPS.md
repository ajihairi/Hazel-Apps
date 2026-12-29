# Hazel Apps — Complete Guide

> **Hazel-Monitor** (macOS menu bar app) + **HazelChat** (PWA + local daemon) = one quiet room for every OpenCode session running on your Mac.

**Last updated:** 2026-12-29
**Repo:** `ajihairi/Hazel-Apps` ([GitHub](https://github.com/ajihairi/Hazel-Apps))

---

## Table of Contents

1. [What is Hazel Apps?](#1-what-is-hazel-apps)
2. [Screenshots](#2-screenshots)
3. [Product surface](#3-product-surface)
4. [Architecture](#4-architecture)
5. [Platform & requirements](#5-platform--requirements)
6. [Repo structure](#6-repo-structure)
7. [Runtime workflows](#7-runtime-workflows)
8. [API & data contracts](#8-api--data-contracts)
9. [Configuration & environment](#9-configuration--environment)
10. [Deployment](#10-deployment)
11. [Development workflow (SDD)](#11-development-workflow-sdd)
12. [Testing & verification](#12-testing--verification)
13. [Security model](#13-security-model)
14. [Design system & UI/UX notes](#14-design-system--uiux-notes)
15. [Troubleshooting](#15-troubleshooting)
16. [Known limitations & roadmap](#16-known-limitations--roadmap)

---

## 1. What is Hazel Apps?

Hazel Apps lets Hamzhya command and monitor **OpenCode** sessions running on a Mac from two places:

- **Hazel-Monitor** — native macOS menu bar app for power state, Remote Mode, Prevent Sleep, session overview, pairing, and launching HazelChat.
- **HazelChat** — an installable PWA (deployed on Vercel) backed by a local **Hazel daemon** on the Mac. One chat room with OpenCode sessions; select/tag one session per message; streams assistant text + compact tool activity; supports permissions, file attachments, and inline media viewing.

The core promise: **use the OpenCode sessions you already have**, including sessions opened in iTerm2 tabs, without scraping terminal output.

### Design principles

- **OpenCode is the source of truth.** Sessions, prompts, permissions, and events come from the local OpenCode shared service.
- **Localhost only on the Mac.** The daemon binds `127.0.0.1`; Tailscale Serve is the only remote path.
- **No public exposure.** Tailscale device membership + per-device bearer token + exact CORS allowlist.
- **Human-in-the-loop permissions.** Never auto-approve; permission cards are explicit.
- **Phone-first PWA.** Installable, safe-area aware, pinch-zoom locked, offline shell only (no API cache).
- **Simple room model.** Hybrid: one aggregate feed (`All sessions`) + per-session chat rooms filtered from the same room stream.
- **Local privacy.** Room history, uploads, tokens, and SQLite live on the Mac. Vercel hosts only the static PWA bundle.

---

## 2. Screenshots

### Hazel-Monitor — menu bar panel

![Hazel-Monitor menu bar panel](assets/hazel-monitor-app.png)

### HazelChat — installed PWA pairing screen

![HazelChat pairing screen](assets/hazelchat-pairing.png)

---

## 3. Product surface

### 3.1 Hazel-Monitor (macOS)

SwiftUI `MenuBarExtra` accessory app (`LSUIElement = true`, no Dock icon).

| Area | Behavior |
|---|---|
| Menu bar label | Brand logo mark only (template tinted, 18 pt) |
| Header | App icon, `Hazel-Monitor`, version, Remote Mode status pill (`REMOTE MODE · TAILSCALE` / `LOCAL ONLY · 127.0.0.1:4788`), gear (Pair Device), power (Quit) |
| Remote Mode | Toggle. ON enables Tailscale Serve `https://<mac>.<tailnet>.ts.net` → `127.0.0.1:<daemonPort>`. OFF resets Serve. Always starts OFF after daemon launch |
| Prevent Sleep | Toggle `NSProcessInfo.beginActivity(.idleSystemSleepDisabled)`; display may sleep/lock; persists in UserDefaults; releases once on disable/quit |
| Power State | Live IOKit power source indicator (AC plugged / battery / unknown) |
| Sessions | Live OpenCode sessions (title, status, last activity, relative time); display-only |
| Connection card | HazelChat PWA mode + OpenCode connection + daemon port |
| Footer | `Launch Dashboard` (opens configured Vercel PWA), `Pair Device` (QR/code/link, requires Remote Mode ON), `Restart Daemon`, `Quit` |
| Daemon lifecycle | Launches/supervises `apps/daemon/src/index.ts` via Bun, writes/reads `~/.config/hazel/runtime.json`, restarts with bounded backoff; supports attaching to an already-running verified Hazel daemon |
| Startup config | Reads persisted `~/.config/hazel/config.json` if env vars not provided |

### 3.2 HazelChat PWA

Vite + React + TypeScript, installable PWA (`vite-plugin-pwa`).

- **Pairing screen** — code + daemon URL (defaults to `VITE_HAZEL_API_URL` or built-in tailnet URL), QR/pair-link hash support, browser demo entry.
- **Demo workspace** — `?demo=1` or `Explore demo workspace`; in-memory API for previewing chat, attachments, permissions, media viewer without a daemon.
- **Session sidebar**
  - Search box (title, directory, id, status, activity)
  - `All sessions` aggregate feed
  - Per-session rooms: selecting a session filters the thread to that session only
  - Ordering: latest activity first (`max(session.updatedAt, latest message createdAt)`)
  - Status dots: running (pulsing lime), idle, needs approval
- **Chat thread**
  - One-room stream; every bubble carries a session chip
  - Assistant turn: ordered text + compact tool activity rows (`running` / `completed` / `failed`); reasoning/raw tool output hidden
  - User messages: lime bubble + attachment grid
  - Failed messages keep retry state; retry reconstructs payload from stored message + `clientMessageId`
- **Composer**
  - Auto-growing textarea; Enter sends, Shift+Enter newline
  - Attachments: picker, drag/drop, paste; uploads immediately; pending/failed/ready states, retry/remove
  - Target session indicator; disables send while uploads pending/failed or no session
  - Pinned to bottom; mobile inputs 16 px to prevent iOS auto-zoom
- **Media**
  - Images: inline thumbnails → lightbox (Esc/arrows/prev-next)
  - Video: inline player; Range requests supported by daemon
  - Audio: inline player
  - Generic files: download card
- **Permissions** — cards for any pending request across sessions; Allow once / Always / Deny; persists until resolved in PWA or OpenCode TUI
- **Top bar** — hamburger (mobile), current session title + status dot + updated time, context usage meter (`CTX 76%` + bar + compaction trigger; warns near/critical), connection pill (`live` / `reconnecting` / `demo`), settings gear. Sticky at top; viewport height tracks `visualViewport` so it stays visible when iOS keyboard opens.
- **Composer** — Enter inserts newline; `Ctrl/⌘+Enter` sends; send button too.
- **Settings overlay** — solid dark panel above chat: connection state, daemon URL, paired device state, `Reconnect stream`, `Disconnect device` / `Exit demo`
- **PWA behavior** — service worker precaches app shell only, never `/api/*`; auto-reloads on new service worker; auto update check on visibility; iOS standalone safe-area support; pinch-zoom disabled.

---

## 4. Architecture

```
┌──────────────────────────────────────────────────────────────────────────────┐
│                             Mac (hamzhyas-macbook-pro)                       │
│                                                                              │
│  ┌──────────────────────────────┐        ┌────────────────────────────────┐  │
│  │ Hazel-Monitor (SwiftUI)      │        │  OpenCode shared service       │  │
│  │  MenuBarExtra + MonitorCore  │        │  v2.6.7 · 127.0.0.1:<dynamic>  │  │
│  │  - power / sleep             │        │  sessions · prompts · events   │  │
│  │  - remote mode · pairing     │        │  permissions · messages        │  │
│  │  - daemon supervisor         │        └───────────────▲────────────────┘  │
│  └──────────────┬───────────────┘                        │ @opencode/client   │
│                 │ HTTP admin API (admin-token)           │ Service.discover   │
│                 ▼                                        │                    │
│  ┌───────────────────────────────────────────────────────┴────────────────┐  │
│  │ Hazel daemon — Bun + TypeScript + Hono — 127.0.0.1:4788                │  │
│  │  config/auth/cors · OpenCode adapter · SessionMonitor · EventHub       │  │
│  │  UploadStore (signed media) · RoomStore (SQLite) · RoomProjector       │  │
│  │  Coordinator (prompt idempotency, events, permissions, reconnect)      │  │
│  │  CAST: JSON API · SSE · multipart uploads · Range media · admin routes │  │
│  │  TailscaleServeController (tailscale serve / reset)                    │  │
│  └───────────────────────────┬────────────────────────────────────────────┘  │
│                              │ Tailscale Serve HTTPS                        │
│                              │ https://<mac>.<tailnet>.ts.net → :4788       │
└──────────────────────────────┼───────────────────────────────────────────────┘
                               │ (Tailscale peer-to-peer; same Wi-Fi uses LAN)
                               ▼
                 ┌──────────────────────────────────────────────┐
                 │ Vercel (static HTTPS PWA)                    │
                 │  HazelChat PWA — apps/web                    │
                 │  pairing · chat · sessions · attachments     │
                 └──────────────────┬───────────────────────────┘
                                    │ browser / installed PWA
                                    ▼
                         iPhone / other Tailscale devices
```

### Component boundaries

#### Hazel-Monitor (`apps/monitor`)
- `MonitorCore` library (testable):
  - `DaemonClient` + `HTTPTransport` — admin/status/session/client HTTP
  - `HazelPaths` — `runtime.json`, `admin-token`, config paths, PID/argv verification
  - `DaemonProcessManager` — launch, stop, restart, bounded terminate/SIGKILL, path timeout, env PATH augmentation for Bun/Tailscale
  - `DaemonSupervisor` — app-lifetime supervision with exponential backoff + reset after stable run
  - `PowerSource` / `IOKitPowerSourceProvider` — IOKit power source notifications + mapper
  - `SleepController` — Prevent Sleep activity token lifecycle
  - `MenuViewModel` — `@MainActor` UI state/actions (remote mode, pairing, open chat, restart, errors)
  - `MenuBarStatus` — pure menu bar icon/summary helpers; `EpochTime`
- `HazelMonitor` executable: `App`, `AppDelegate`, `MenuContentView`, `MonitorTheme`, `PairingView`
- Build: SwiftPM executable + `scripts/build-app.sh` → `dist/Hazel-Monitor.app` (ad-hoc signed, `Info.plist` with `CFBundleIconFile=AppIcon`, `LSUIElement=true`).

#### Hazel daemon (`apps/daemon`)
- `config.ts` — env + `~/.config/hazel/config.json` (`port`, `remoteURL`, `pwaURL`, `allowedOrigins`), private dirs, admin token.
- `auth.ts` — pairing codes (6 digits, 5 min, single use) → 64-char hex device tokens; revocation; admin token; `auth.json` mode 0600.
- `cors.ts` — exact-origin allowlist + localhost Vite dev; OPTIONS preflight.
- `opencode.ts` — `OpenCodeAdapter` contract; live adapter using `Service.discover({version: "2.6.7"})`, `Service.headers`, `OpenCode.make`; list/prompt/permissions/messages/subscribe. `prompt` accepts optional OpenCode prompt `files`.
- `event-hub.ts` — in-process pub/sub for `ServerEvent`.
- `session-monitor.ts` — normalized recent sessions + permissions, status derivation from OpenCode events, bumps `updatedAt` on activity.
- `uploads.ts` — multipart files ≤ 20 MB; files under `${dataDir}/uploads/files/<id>/<safeName>`, metadata in `meta/<id>.json`; public URL `/api/uploads/<id>?k=<secret>`; constant-time key check.
- `room-store.ts` — `bun:sqlite` table `room_messages` with parts + attachments JSON, unique `client_message_id`, WAL.
- `room-projector.ts` — maps OpenCode session events to assistant room turns (text parts + tool activity; duplicate event ids ignored; active turn per session; resync via OpenCode message list).
- `coordinator.ts` — sendMessage idempotency + retry failed messages + attachment→`file://` OpenCode prompt files + deterministic `msg_<clientMessageId>` ID; event loop with reconnect/backoff; permission reply; active-turn resync.
- `remote-mode.ts` — `TailscaleServeController`: `tailscale serve --bg http://127.0.0.1:<port>` / `tailscale serve reset`; failure leaves mode off.
- `app.ts` — Hono app + CORS + auth middleware + JSON/SSE/upload/media/admin routes.
- `index.ts` — `startDaemon()` constructs stores/adapters/app, binds 127.0.0.1 (supports port 0 tests), reconciles Remote Mode OFF, writes runtime file, handles SIGINT/SIGTERM.
- Standalone Bun package (`apps/daemon/package.json`, `bun.lock`).

#### HazelChat PWA (`apps/web`)
- Vite 8 + React 19 + TypeScript 7; `vite-plugin-pwa` (generateSW, autoUpdate, app-shell precache only).
- `App.tsx` — session bootstrap: `?demo=1`, `#pair=CODE&api=...`, stored token, pairing flow.
- `api.ts` — typed `HazelApi`: health, pair, sessions, room, send, upload, permission reply, SSE parser using `fetch` streaming with `Authorization` header (no `EventSource`); asset URL normalization; `ApiError` with server error message extraction.
- `storage.ts` — localStorage token, last session, API base default; pair hash parsing; `DEFAULT_API_BASE` tailnet URL.
- `demo.ts` — in-memory demo API with simulated streaming reply + sample image data URL; supports local file uploads via object URLs.
- `components/`
  - `ChatShell.tsx` — connection/effect loop, SSE + REST polling fallback, optimistic send/retry, permissions, media lightbox, settings overlay
  - `Sidebar.tsx` — search, All sessions, per-session filter, status list, ordering by latest activity
  - `ChatThread.tsx`, `MessageBubble.tsx`, `AttachmentView.tsx`, `MediaLightbox.tsx`
  - `Composer.tsx` — attachments/upload state/drag-drop/paste
  - `PermissionCard.tsx`, `PairingScreen.tsx`, `BrandMark.tsx`
- `styles.css` — custom brand design system (Bricolage Grotesque + Instrument Sans + IBM Plex Mono, dark graphite + `#A7E823` lime), responsive mobile layout, safe-area handling, reduced-motion support.
- Vercel root directory: `apps/web` (`apps/web/vercel.json`); static `dist`.

---

## 5. Platform & requirements

| Piece | Requirements |
|---|---|
| Mac | macOS 14+, Swift 6 toolchain (command-line tools or Xcode). On this machine Swift tests require `DEVELOPER_DIR=/Applications/Xcode-27.2.0.app/Contents/Developer` (CLT lacks XCTest) |
| Router/Tailscale | Tailscale app on Mac + phone, same tailnet; MagicDNS + HTTPS Certificates enabled; Tailscale CLI on PATH (`/usr/local/bin/tailscale`) |
| OpenCode | OpenCode `2.6.7` shared service running (`opencode service status`); sessions already opened in iTerm/terminal work |
| Daemon | Bun `1.4.5+` |
| PWA | Modern browser / iOS Safari 16+; Vercel HTTPS for installable PWA |
| Storage | Local SQLite + uploads under `~/.local/share/hazel`; config under `~/.config/hazel` |

> Tailscale is used as the trusted HTTPS transport. Same Wi-Fi alone is not enough for the Vercel HTTPS PWA because browsers block mixed-content `https://` → `http://192.168.x.x` calls. Tailscale traffic stays peer-to-peer on the same network when both devices are on the same Wi-Fi.

---

## 6. Repo structure

```
Hazel-Apps/
├── apps/
│   ├── daemon/                # Bun + TypeScript + Hono daemon
│   │   ├── src/               # config, auth, cors, opencode, session-monitor,
│   │   │                      # uploads, room-store, room-projector, coordinator,
│   │   │                      # remote-mode, app, index + tests
│   │   ├── README.md
│   │   └── package.json / bun.lock / tsconfig.json
│   ├── monitor/               # SwiftPM macOS menu bar app
│   │   ├── Package.swift
│   │   ├── Sources/MonitorCore/   # testable core
│   │   ├── Sources/HazelMonitor/  # SwiftUI app, theme, views
│   │   ├── Tests/MonitorCoreTests/
│   │   ├── Resources/         # Info.plist, AppIcon.icns, MenuBarIcon.png, Brand/
│   │   ├── scripts/build-app.sh
│   │   └── README.md
│   └── web/                   # Vite React PWA
│       ├── src/               # api, storage, demo, components, styles
│       ├── public/icons/      # PWA icons, favicon
│       ├── vite.config.ts, vercel.json, package.json, bun.lock
│       └── dist/              # build output (gitignored)
├── docs/
│   ├── HAZEL-APPS.md          # this guide
│   └── assets/                # screenshots
├── .intern/
│   ├── plans/
│   │   ├── HazelChat/{spec.md, plan.md, task.md}
│   │   ├── HazelMonitor/{spec.md, plan.md, task.md}
│   │   └── _template/AppFeatureName/{spec.md, plan.md, task.md}
│   ├── daily/YYYY-MM-DD.md
│   ├── roles/, rules.md
├── .vercelignore              # excludes non-web folders from Vercel upload
└── vercel/no root config — Vercel root is apps/web
```

> Root `vercel.json` was intentionally removed. Vercel **Root Directory must be `apps/web`** so `apps/web/vercel.json` drives install/build/output.

---

## 7. Runtime workflows

### 7.1 Mac startup (Hazel-Monitor → daemon)

1. Open `Hazel-Monitor.app`.
2. AppDelegate creates `HazelPaths`, `SleepController`, `IOKitPowerSourceProvider`, `DaemonProcessManager`, `DaemonSupervisor`, `MenuViewModel`.
3. `MenuViewModel.start()` reads `~/.config/hazel/runtime.json`:
   - If PID is a verified Hazel daemon, attach (HTTP client with admin token).
   - Otherwise `daemonManager.start()` launches `/bin/zsh -lc 'exec bun run <repo>/apps/daemon/src/index.ts'` with `HAZEL_CONFIG_DIR`, `HAZEL_DATA_DIR`, `HAZEL_PORT=4788`; waits for new runtime file matching child PID.
4. Daemon loads config from env + `~/.config/hazel/config.json`; creates dirs/tokens; loads SQLite/upload store; discovers OpenCode service; starts coordinator event loop; binds `127.0.0.1:4788`; writes `runtime.json`; reconciles Remote Mode OFF.
5. App starts supervision loop (bounded exponential restart backoff) and 3s refresh loop.
6. Menu bar appears; dropdown shows live sessions/power; header pill `LOCAL ONLY · 127.0.0.1:4788` until Remote Mode is ON.

### 7.2 Enable remote + pair phone

1. In Hazel-Monitor: toggle **Remote Mode ON** → daemon calls `tailscale serve --bg http://127.0.0.1:4788`; Tailscale maps `https://<mac>.<tailnet>.ts.net` → daemon.
2. Tap **Pair Device** (footer or gear):
   - Admin `POST /api/admin/pairing-code` → `{ code, expiresAt, url }`.
   - If `pwaURL` and `remoteURL` set:
     `https://<vercel-project>.vercel.app/#pair=CODE&api=https%3A%2F%2F<mac>.<tailnet>.ts.net`
   - Else `https://<mac>.<tailnet>.ts.net/#pair=CODE`
   - Shows QR + code + URL + Copy Link.
3. Phone (Tailscale ON) opens installed PWA:
   - If `#pair=CODE&api=...` hash present: PWA stores `api` base, `POST /api/pair {code}` → receives device token → localStorage (`hazel.deviceToken`), clears hash.
   - Or manually on pairing screen: daemon URL defaults to `VITE_HAZEL_API_URL` / built-in tailnet URL; enter code → Pair device.
4. Pairing rules: requires Remote Mode ON; code single-use; TTL 5 minutes; failures return localized messages (401/403/400).

### 7.3 Chat message flow

```
PWA composer
  │ 1. attach files → POST /api/uploads (multipart, bearer) → attachment {id,name,mime,size,url}
  │ 2. POST /api/room/messages {sessionId,text,clientMessageId,attachments}
  ▼
Hazel daemon
  │ 3. coordinator: idempotency check by clientMessageId (failed messages can retry)
  │ 4. validate session + attachments → store user message with attachments (status queued)
  │ 5. map attachments to OpenCode prompt files [{ uri: file://..., name }]
  │ 6. adapter.prompt({ sessionID, text, id: msg_<clientMessageId sanitized>, files })
  │ 7. OpenCode shared service queues prompt / starts agent
  │ 8. update room message running + openCodeMessageId; projector.registerPrompt
  ▼
OpenCode events (SSE to daemon)
  │ session.text.delta / session.tool.* / session.execution.* / permission.*
  │ SessionMonitor updates sessions/permissions + updatedAt
  │ RoomProjector builds assistant turn parts (text + compact tool lines)
  ▼
Hazel daemon EventHub → GET /api/events (SSE)
  │ room.snapshot · room.message.upserted · sessions.updated · permissions.updated
  ▼
PWA ChatShell
  │ applies events, updates thread/sidebar order, streams assistant turn
  └ if SSE fails/drops → REST polling fallback (sessions + room every 1.6s) keeps status live
```

### 7.4 Hybrid room behavior

- `All sessions` = aggregate feed of all room messages.
- Selecting a session filters messages to that session (`1 session = 1 chat room`).
- Selecting a session also sets it as the composer target; composer footer shows `to <session>`. In `All sessions`, target remains last selected session.
- Sidebar sort = `max(session.updatedAt, latest room message createdAt)` descending; sending bumps the session to top immediately.
- Search matches title, directory, session id, status, last activity.
- Permissions remain visible across views so pending approvals are not missed.

### 7.5 Permissions

- OpenCode `permission.asked` event → SessionMonitor adds `PermissionItem`, sets session status `needs_permission`, emits `permissions.updated`.
- PWA renders Allow once (`once`) / Always (`always`) / Deny (`reject`).
- Reply `POST /api/permissions/<sessionId>/<requestId>` → OpenCode reply; `permission.replied` clears item and rederives status.
- Resolving in OpenCode TUI also clears PWA card via event.

### 7.6 Attachments & media

- Upload: `POST /api/uploads` multipart `file` (max 20 MB) → stored locally with random id + secret; returns `{ attachment: { id, name, mime, size, url: /api/uploads/<id>?k=<secret> } }`.
- Media GET: `GET /api/uploads/<id>?k=...` public-by-signed-key (works in `<img>/<video>/<audio>` without bearer); supports Range `206` for seeking; `Content-Disposition: inline`.
- Message limit: max 10 attachments; each validated against UploadStore.
- Prompt mapping: each attachment becomes OpenCode prompt `files: [{ uri: file://<path>, name }]`.
- Images open in lightbox; video/audio inline controls; other files download.

### 7.7 Daemon restart & reconnect

- **Restart Daemon** in Hazel-Monitor: stops child/external verified daemon (SIGTERM, bounded wait, SIGKILL fallback), waits restart delay, launches new daemon, refreshes port/sessions. Background refresh is suppressed during restart to avoid transient `Daemon is not running`; Remote Mode resets OFF by design.
- **PWA Reconnect stream** (gear): aborts SSE, re-fetches sessions/room, restarts SSE loop.
- **Supervisor**: unexpected daemon exit restarts with `backoffDelay(attempt)` up to 30s; resets after stable run; stale/recycled PID detection uses process executable + argv matcher (`isHazelDaemon`).

### 7.8 Prevent Sleep / power

- `SleepController` persists `preventSleep` in UserDefaults; restores on init; `beginActivity` once on enable; `endActivity` once on disable/release/deinit.
- Uses only `.idleSystemSleepDisabled` → display can sleep/lock; lid close may still sleep.
- Power status live via `IOKitPowerSourceProvider` (IOPS notifications); menu panel shows AC/battery/unknown.

---

## 8. API & data contracts

### 8.1 Public/auth routes

| Method | Path | Auth | Notes |
|---|---|---|---|
| `GET` | `/api/health` | public | `{ ok, opencodeConnected }` |
| `POST` | `/api/pair` | public | `{ code }` → `{ token }`; 403 if Remote Mode off, 401 invalid/expired/reused |
| `GET` | `/api/uploads/:id?k=` | signed key | media stream; Range 206; no bearer |
| `GET` | `/api/sessions` | device or admin bearer | `{ data: SessionSummary[] }` sorted updatedAt desc |
| `GET` | `/api/sessions/:sessionId/context` | device or admin bearer | `{ data: ContextUsage \| null }` — `{ used, limit, percent, compactionTrigger, compactionTriggerPercent, compacted, compactionCount }` |
| `GET` | `/api/room/messages` | device or admin bearer | `{ messages, permissions }` |
| `POST` | `/api/room/messages` | device or admin bearer | body `{ sessionId, text, clientMessageId, attachments? }` → 201 new / 200 duplicate; failed existing can retry |
| `POST` | `/api/uploads` | device bearer? (auth) | multipart field `file` → `{ attachment }` (20 MB max) |
| `POST` | `/api/permissions/:sessionId/:requestId` | device or admin bearer | `{ decision: once \| always \| reject }` → 204 |
| `GET` | `/api/events` | bearer header (no query token) | SSE initial `room.snapshot`, `sessions.updated`, `permissions.updated`; heartbeat `: ping` 20s |
| `GET` | `/api/admin/status` | admin bearer | `{ remoteMode, opencodeConnected, port, remoteURL, pwaURL }` |
| `POST` | `/api/admin/remote-mode` | admin bearer | `{ enabled }` → `{ remoteMode }` |
| `POST` | `/api/admin/pairing-code` | admin bearer | `{ code, expiresAt, url }`; 403 remote off, 400 missing URL config |
| `POST` | `/api/admin/revoke-devices` | admin bearer | 204; clears device tokens |

### 8.2 Core types (`apps/web/src/types.ts` matches daemon local `types.ts`)

```ts
type SessionStatus = 'running' | 'idle' | 'needs_permission' | 'unknown'

interface SessionSummary {
  id: string; title: string; directory: string
  status: SessionStatus
  updatedAt: number        // epoch milliseconds
  lastActivity?: string | null
}

interface Attachment {
  id: string; name: string; mime: string; size: number; url: string
}

type TurnPart =
  | { kind: 'text'; id: string; text: string }
  | { kind: 'tool'; id: string; name: string; label: string; state: 'running' | 'completed' | 'failed' }

interface RoomMessage {
  id: string
  clientMessageId?: string | null
  sessionId: string; sessionTitle: string
  role: 'user' | 'assistant'
  text?: string | null
  parts?: TurnPart[]
  attachments?: Attachment[]
  status: 'queued' | 'running' | 'completed' | 'failed'
  createdAt: number
  openCodeMessageId?: string | null
}

type ServerEvent =
  | { type: 'sessions.updated'; sessions: SessionSummary[] }
  | { type: 'permissions.updated'; permissions: PermissionItem[] }
  | { type: 'room.snapshot'; messages: RoomMessage[]; permissions: PermissionItem[] }
  | { type: 'room.message.upserted'; message: RoomMessage }
  | { type: 'room.message.removed'; id: string }
```

### 8.3 OpenCode API touchpoints (pinned `2.6.7`)

- `Service.discover({ version: "2.6.7" })` + `Service.headers(endpoint)` → basic auth headers for local shared service.
- `OpenCode.make({ baseUrl, headers })`:
  - `session.list()`, `session.active()`, `session.prompt({ sessionID, text, id, files })`
  - `permission.request.list({})`, `permission.reply({ sessionID, requestID, decision })`
  - `message.list({ sessionID })`, `event.subscribe({ signal })`
- Prompt message ID must match `^msg_`; Hazel uses deterministic `msg_<sanitized clientMessageId>` for idempotent retries.
- Prompt `files` accepts `file:` URL on server; attachments are stored locally and passed via `pathToFileURL`.
- Event types projected: execution started/succeeded/failed/interrupted, idle/status, text/tool events, permission asked/replied, created/renamed/deleted.

---

## 9. Configuration & environment

### 9.1 Daemon env vars

| Var | Default | Purpose |
|---|---|---|
| `HAZEL_PORT` | `4788` | Localhost port (`0` = ephemeral for tests) |
| `HAZEL_CONFIG_DIR` | `~/.config/hazel` | `admin-token`, `auth.json`, `runtime.json`, `config.json` |
| `HAZEL_DATA_DIR` | `~/.local/share/hazel` | `hazel.sqlite`, `uploads/` |
| `HAZEL_REMOTE_URL` | — | Tailscale HTTPS URL e.g. `https://<mac>.<tailnet>.ts.net` |
| `HAZEL_PWA_URL` | — | Vercel PWA origin e.g. `https://hazel-pwa-eight.vercel.app` |
| `HAZEL_ALLOWED_ORIGINS` | — | Comma-separated exact CORS origins (localhost Vite dev origins always allowed) |

### 9.2 Persisted config (`~/.config/hazel/config.json`)

Used when env vars are not set (so Hazel-Monitor can launch daemon from menu bar without shell env):

```json
{
  "port": 4788,
  "remoteURL": "https://<mac>.<tailnet>.ts.net",
  "pwaURL": "https://<project>.vercel.app",
  "allowedOrigins": ["https://<project>.vercel.app"]
}
```

Mode `0600`; env vars override file values.

### 9.3 PWA env vars (Vercel, build-time)

| Var | Example | Notes |
|---|---|---|
| `VITE_HAZEL_API_URL` | `https://<mac>.<tailnet>.ts.net` | Baked at build; default daemon URL on pairing screen. Built-in fallback default currently points to the personal tailnet URL in `storage.ts`; override per environment |

### 9.4 Auth files

- `~/.config/hazel/admin-token` — 64-char hex, mode 0600; used by Hazel-Monitor/admin curl.
- `~/.config/hazel/auth.json` — device tokens + pairing state; mode 0600.
- `~/.config/hazel/runtime.json` — `{ pid, port, startedAt }`; mode 0600; removed on clean stop.

### 9.5 Hazel-Monitor UserDefaults

- `preventSleep` — restored on launch.
- `HAZEL_DAEMON_ENTRY` env override for daemon entry path; default probes repo-relative `apps/daemon/src/index.ts` from app bundle, fallback `~/works/inari.id/Hazel-Apps/apps/daemon/src/index.ts`.

---

## 10. Deployment

### 10.1 Vercel (PWA)

1. Import `ajihairi/Hazel-Apps`, branch `main`.
2. **Root Directory:** `apps/web` (required).
3. Framework: Vite (auto). Node 22.x.
4. Settings from `apps/web/vercel.json`:
   - install `npm install`
   - build `npm run build`
   - output `dist`
5. Env (Production): `VITE_HAZEL_API_URL=https://<mac>.<tailnet>.ts.net` (optional if pairing link carries `api` or user enters URL manually).
6. Deploy. Test UI without daemon at `https://<project>.vercel.app/?demo=1`.
7. PWA install: iPhone Safari → Share → Add to Home Screen.

### 10.2 Mac daemon + Tailscale

```bash
# Tailscale Mac + iPhone logged in to same tailnet
# Admin console → DNS → enable MagicDNS + HTTPS Certificates

# get DNS name
/Applications/Tailscale.app/Contents/MacOS/Tailscale status --json | jq -r '.Self.DNSName'
# e.g. hamzhyas-macbook-pro.tail830124.ts.net.

# write ~/.config/hazel/config.json with remoteURL/pwaURL/allowedOrigins
# launch Hazel-Monitor (auto-starts daemon)
open /Users/hamzhya/works/inari.id/Hazel-Apps/apps/monitor/dist/Hazel-Monitor.app
```

Manual remote control (debug only):
```bash
ADMIN=$(cat ~/.config/hazel/admin-token)
curl -X POST http://127.0.0.1:4788/api/admin/remote-mode \
  -H "Authorization: Bearer $ADMIN" -H 'Content-Type: application/json' -d '{"enabled":true}'
curl -X POST http://127.0.0.1:4788/api/admin/pairing-code -H "Authorization: Bearer $ADMIN"
```

Tailscale Serve equivalently:
```bash
tailscale serve --bg http://127.0.0.1:4788
tailscale serve reset
```

### 10.3 Build Hazel-Monitor

```bash
cd /Users/hamzhya/works/inari.id/Hazel-Apps
DEVELOPER_DIR=/Applications/Xcode-27.2.0.app/Contents/Developer \
  bash apps/monitor/scripts/build-app.sh
# → apps/monitor/dist/Hazel-Monitor.app
# copies Info.plist, AppIcon.icns, MenuBarIcon.png; ad-hoc codesign
```

### 10.4 Build PWA locally

```bash
cd apps/web
bun install
bun run dev --host 0.0.0.0     # LAN dev
bun run test
bun run build                  # dist + sw.js + manifest
```

---

## 11. Development workflow (SDD)

This repo uses **Spec-Driven Development** under `.intern/plans/<AppFeatureName>/`:

- `spec.md` — WHAT: requirements, behavior, acceptance criteria (fixed status).
- `plan.md` — HOW: ordered tasks, files, exact interfaces/tests.
- `task.md` — WHO: per-role task table mapping T/D tasks.

Existing plans:
- `.intern/plans/HazelMonitor/{spec.md, plan.md, task.md}`
- `.intern/plans/HazelChat/{spec.md, plan.md, task.md}` (plus daemon addendum)
- Template: `.intern/plans/_template/AppFeatureName/{spec.md, plan.md, task.md}`

### Roles & rules

- `.intern/roles/Engineer.md` — implementation from spec.
- `.intern/roles/DataEngineer.md` — data flow/API/storage ownership.
- `.intern/rules.md` — template rules; identity/signing clean; DRY; type propagation; no forced unwraps; no dead code.
- Agent identity rule: resolve operator from `git config user.email` → `.uteuk/identity-map.md`; never guess.

### Delivery approach used for HazelMonitor & daemon

- Subagent-driven development: one implementer per task + task review + fix loop + final whole-branch review.
- Feature work isolated on branches/worktrees (worktree temporary; merged then removed — repo remains single folder).
- Test evidence + reports in gitignored `.superpowers/sdd/plan/` workspace.
- Daily log in `.intern/daily/YYYY-MM-DD.md`; commit/push to `main` after each milestone.
- Conventional commits, **no AI co-author lines** (FOOLPROOF commit file method).

### Git commit method (vault rule)

```bash
cat > /tmp/msg.txt << 'EOF'
type: description
EOF
/usr/bin/git commit --file=/tmp/msg.txt
/usr/bin/git push
```

**Never** `git commit -m` directly; **never** add `Co-authored-by` for AI.

---

## 12. Testing & verification

| Area | Command | Current result |
|---|---|---|
| Daemon | `cd apps/daemon && bun test && bunx tsc --noEmit` | **44 tests pass**, tsc clean |
| Monitor | `DEVELOPER_DIR=/Applications/Xcode-27.2.0.app/Contents/Developer swift test --package-path apps/monitor` | **83 tests pass** |
| Monitor app bundle | `bash apps/monitor/scripts/build-app.sh` + `plutil -lint` + `codesign --verify --deep --strict` | Build OK, plist OK, codesign valid |
| PWA | `cd apps/web && bun run test && bun run build` | **3 tests pass**, build + PWA artifacts OK |

Manual smoke checklist:
- Mac Tailscale connected; `curl -s https://<mac>.<tailnet>.ts.net/api/health` → `{"ok":true,"opencodeConnected":true}`.
- Paired PWA on iPhone (Tailscale ON) sends message → appears in room + target OpenCode session; streamed assistant text/tool lines return.
- Attachment upload from Photos/Files → inline preview; image lightbox with arrows/Esc; video/audio playback; file download.
- Permission request appears; Allow/Deny clears; status updates.
- Remote Mode OFF blocks remote PWA; localhost still works.
- Prevent Sleep ON adds `PreventUserIdleSystemSleep` assertion (`pmset -g assertions`), screen still locks; OFF/quit releases.
- Haz-Monitor Restart Daemon recovers new port; sessions reload; Remote Mode resets OFF.

---

## 13. Security model

- Daemon binds **127.0.0.1 only** — never `0.0.0.0`; no public port forwarding.
- Tailscale Serve provides trusted HTTPS on `*.ts.net` only inside your tailnet.
- All API/SSE routes require `Authorization: Bearer <deviceToken|adminToken>`; admin routes admin only.
- Pairing codes: 6 digits, 5-minute TTL, single-use, require Remote Mode ON.
- Device tokens: 32-byte hex; stored in `auth.json` `0600`; revocable via admin.
- Media URLs are capability URLs (`UUID id` + 256-bit secret key) because `<img>/<video>` cannot send bearer headers; treat URLs as sensitive.
- CORS exact-origin allowlist (`HAZEL_ALLOWED_ORIGINS` + localhost dev); no wildcard.
- Uploads capped 20 MB, safe basename, stored under private data dir; attachment count cap 10/message.
- Service worker never caches API/room/media; only app-shell assets.
- No logging of Authorization headers or message text by default.
- Permissions explicit only; never auto-approve; menu bar display-only.
- PWA does not expose admin token; only device token in localStorage.

---

## 14. Design system & UI/UX notes

### Brand

- Figma identity: rounded `rx=40` `#161717` tile, lime `#A7E823` chevron, white H mark.
- Assets: `apps/monitor/Resources/Brand/{AppIcon,Logo,LogoMonochrome}.svg`, `AppIcon.icns`, `MenuBarIcon.png`; PWA icons in `apps/web/public/icons/`.
- Typography: **Bricolage Grotesque** (display), **Instrument Sans** (body), **IBM Plex Mono** (labels/fields).
- Palette: near-black green graphite `#080d0a` / `#0d1410`, lime `#a7e823`, muted sage `#93a297`, amber `#f6c445`, danger `#ff7460`.

### Hazel-Monitor visual notes

- Dark glass HUD panel ~460 wide; radial lime glow; gradient card surfaces; lime toggle switches with glow; active session card lime border + glow; permission warning tone.
- Menu bar label logo-only template; accessibility/help label still carries Remote/session summary.
- Settings/pairing sheet dark styled; QR white card; Copy Link.

### PWA visual notes

- Dark glass/lime chat workspace; sidebar 296px desktop → drawer on mobile.
- Mobile specifics:
  - `viewport-fit=cover`, `maximum-scale=1, user-scalable=no`
  - `html/body/#root/.chat-shell/.chat-main` `100dvh` in standalone display-mode
  - Top bar respects `env(safe-area-inset-top)` so it is visible under iOS status bar in standalone PWA
  - Composer pinned bottom with 8px padding; safe-area bottom only for sidebar/pairing
  - Inputs ≥16px on mobile to prevent iOS focus zoom
  - Pinch gesture blockers + CSS `touch-action: pan-x pan-y`
- Layer/stacking: settings overlay rendered at root `.chat-shell` (scrim z-50, menu z-60) with solid background; never inside `backdrop-filter` header stacking context.
- PWA update: `registerType: 'autoUpdate'`; main adds `controllerchange` reload + visibility update check.

---

## 15. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Installed PWA shows old UI / missing top bar | Service worker cached old bundle | Wait Vercel Ready, force-close/reopen twice; clear website data `hazel-pwa-eight.vercel.app` / reinstall; or test in Safari tab |
| Top bar hidden in standalone PWA | iOS status bar overlays content | Fixed with `env(safe-area-inset-top)`; ensure latest bundle |
| Composer too high in installed PWA | Safe-area bottom gap + standalone viewport | Fixed (`4e0646f`); standalone uses `100dvh`, composer padding bottom 8px |
| Status stuck `Reconnecting` | SSE dropped/blocked | New builds have REST polling fallback; tap gear → `Reconnect stream`; check Tailscale + Remote Mode |
| Settings panel looks transparent / chat text overlaps panel | Stacking context from header backdrop-filter; old 70% background | Fixed (`d40f728`): overlay moved to root, solid background, z-index above chat |
| Pairing code rejected | Expired (>5 min), reused, or Remote Mode OFF | Toggle Remote Mode ON, generate new code |
| Pairing fails from Vercel PWA | Origin not in `HAZEL_ALLOWED_ORIGINS`, or daemon URL wrong/Tailscale off | Add exact Vercel origin to config.json; check phone Tailscale & `https://<mac>.<tailnet>.ts.net/api/health` |
| `Daemon is not running` on Restart | Transient refresh race during restart | Fixed (`6538891`); reopen updated Hazel-Monitor app |
| Failed send, retry does nothing | Old UI stored failed payload only in memory | Fixed (`9a1b2de`): retry reconstructs from message + `clientMessageId`; daemon reprompts failed existing (`cdaef40`) |
| OpenCode rejects prompt ID | Message ID missing `msg_` prefix | Fixed (`cdaef40`): `msg_<sanitized clientMessageId>` |
| Swift tests fail `no such module XCTest` | CommandLineTools active instead of Xcode | Prefix commands with `DEVELOPER_DIR=/Applications/Xcode-27.2.0.app/Contents/Developer` |
| Vercel build fails `cd apps/web: No such file` | Root `vercel.json` applied while Root Directory `apps/web` | Removed root config; `apps/web/vercel.json`; set Root Directory `apps/web` |
| Attachments don't load | Media URL path relative to daemon; wrong API base | Ensure `apiBase` points to daemon; URLs normalized; signed key intact |
| Session order stale after chatting | Old `updatedAt` only | Fixed (`65d3d45`): PWA sorts by latest room message + daemon bumps updatedAt on events |

---

## 16. Known limitations & roadmap

### Current limitations

- OpenCode HTTP API is experimental; pinned to `2.6.7`; adapter isolates changes (`apps/daemon/src/opencode.ts`).
- Tailscale required for Vercel HTTPS PWA → localhost daemon (mixed-content/trusted cert); same WiFi alone insufficient without local HTTPS cert setup.
- Prevent Sleep uses `.idleSystemSleepDisabled`; lid close/clamshell may still sleep.
- Prompt while target session is busy depends on OpenCode queue/conflict behavior; PWA surfaces failed state + retry.
- Session list includes all recent OpenCode sessions across projects (can be long; search helps).
- Demo mode is browser-only in-memory; not persisted.
- No push notifications; background refresh relies on PWA open/polling/SSE.
- No iTerm2 tab focusing; OpenCode service sessions are used directly.
- No multi-user/team accounts; single-user personal Mac.
- Attachments uploaded via PWA are stored locally and passed to OpenCode as `file:` URLs; they are not re-uploaded to cloud.
- Media capability URLs are sensitive; treat room/attachment links as private.

### Possible next steps

1. Push notifications or PWA badge for permission requests / completed replies.
2. Session grouping/filtering per project directory; pinned sessions.
3. Inline markdown/rich text rendering with syntax highlighting in assistant messages.
4. Attachment upload progress bar for large media; image compression option.
5. Better unauthorized/reconnect UX (device revoke, re-pair guidance).
6. Optional local HTTPS mode (Caddy/mkcert) for no-Tailscale LAN setup.
7. Auto-start Hazel-Monitor at login (`SMAppService`).
8. Menu bar icon states (unread/permission indicator) while keeping brand mark.
9. iTerm2 tab focus integration (optional, not required for chat).
10. Cost/usage display from OpenCode session metadata.

---

*Maintained in `ajihairi/Hazel-Apps`. See `.intern/plans/` for the SDD specs and `.intern/daily/` for session logs.*
