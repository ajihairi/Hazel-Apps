# Hazel-Apps — Design

**Date:** 2026-12-29
**Status:** Approved — 2026-12-29
**Repo:** `/Users/hamzhya/works/inari.id/Hazel-Apps`

## Intent and Why

Hamzhya runs multiple OpenCode sessions in iTerm2 tabs and wants to control and oversee them from another device and from the macOS menu bar. The existing attempt only works when the Mac and the PWA are on the same Wi-Fi/LAN with no open network path.

Two apps solve this:

- **Hazel-Monitor** — macOS menu bar app for power state, Remote Mode, sleep prevention, and session monitoring.
- **HazelChat** — installable PWA: one chat room where each message can tag a recent OpenCode session and receive that session's streamed reply.

The core requirement is preserving current OpenCode sessions and contexts already open in iTerm2, not starting over.

## Goals

- HazelChat PWA: one chat room, session tagging per message, streaming replies from the tagged OpenCode session.
- Session picker shows all recent sessions from the OpenCode shared service, not only iTerm2 tabs, sorted by last activity with running/idle badges.
- Hazel-Monitor menu bar app shows power source, toggles Remote Mode, toggles Prevent Sleep (screen lock allowed), and shows which sessions are running/idle/need attention.
- Remote access over Tailscale HTTPS, no public internet exposure.
- Preserve existing OpenCode session IDs and context; use the same sessions shown in iTerm2.
- App-level pairing/auth required for PWA access.

## Non-Goals / Anti-Goals

- No iTerm2 AppleScript/iTerm2 API dependency in v1; no tab focus/mapping.
- No per-session chat rooms.
- No tmux migration or separate session runtime in v1.
- No public internet exposure or unauthenticated LAN binding.
- No native iOS/Android app.
- No multi-user/team support; personal single-user Mac only.
- Not a replacement for the OpenCode TUI; HazelChat is a remote front-end over the same sessions.
- Not showing the full history of every OpenCode session inside the single room in v1; room timeline covers messages sent from HazelChat and their replies.

## Constraints

- OpenCode v2.6.7 runs a shared background service on a dynamic `127.0.0.1` port. Its HTTP API is marked experimental.
- OpenCode service is the owner of sessions, prompts, events, and permissions; Hazel must not edit its database directly.
- PWA install/service worker requires HTTPS on a non-localhost origin. Tailscale Serve provides trusted HTTPS on `*.ts.net`.
- macOS sleep prevention via `idleSystemSleepDisabled` prevents idle system sleep while allowing display sleep/screen lock. Closing the lid may still sleep the Mac.
- Menu bar app must launch/manage the daemon and report daemon errors.
- Repo already contains vault/intern scaffolding; application code goes under `apps/`.

## Approaches Considered

### 1. Direct iTerm2 control first

Drive iTerm2 tabs via AppleScript/iTerm2 Python API, scrape screen for output, inject keystrokes.

- Pros: matches existing iTerm tabs literally.
- Cons: fragile, tied to GUI, awkward under screen lock, OCR/screen parsing unreliable.
- Rejected after recon: not needed.

### 2. Owned tmux/OpenCode sessions first

Move sessions into tmux or headless OpenCode server before any UI.

- Pros: survives closing iTerm2, clean session ownership.
- Cons: migration effort before solving the immediate need; existing iTerm contexts must be carried over manually.
- Rejected for v1: OpenCode shared service already gives session control.

### 3. Chosen: OpenCode shared service API + Hazel daemon + PWA

Recon found OpenCode v2.6.7 shared service exposes:

- `GET /api/session` — session list with title, directory, busy/idle timestamps
- `GET /api/session/active` — currently running sessions
- `POST /api/session/{id}/prompt` — send prompt to a session
- `GET /api/event` — SSE event stream
- permission routes — list/reply to permission requests

Existing iTerm sessions are sessions in this same service. HazelChat can prompt those sessions through the API and stream replies without iTerm2 automation. Headless operation with iTerm2 closed follows naturally once the OpenCode service stays alive.

### Stack

- **Hazel-Monitor:** native SwiftUI `MenuBarExtra` app (macOS).
- **Hazel daemon:** TypeScript on Bun (Bun 1.4.5 installed); uses `@opencode/client`.
- **HazelChat:** Vite + React + TypeScript PWA, mobile-first, no SSR.
- **Remote access:** Tailscale Serve in front of daemon on localhost.

## Design

### Architecture

```
HazelChat PWA (phone/laptop browser, installable)
        │ HTTPS over Tailnet
        ▼
Tailscale Serve  https://<mac>.<tailnet>.ts.net  →  http://127.0.0.1:<port>
        ▼
Hazel daemon (Bun/TS, 127.0.0.1 only)
  ├ /api/* auth, pairing, Remote Mode state
  ├ proxies OpenCode sessions/prompt/events/permissions
  ├ room timeline store (bun:sqlite)
  └ serves built PWA static files
        │ local HTTP API
        ▼
OpenCode shared service (127.0.0.1:<dynamic>)
  └ sessions incl. existing iTerm2 OpenCode tabs
        ▲
Hazel-Monitor (SwiftUI menu bar app)
  ├ launches/supervises daemon
  ├ IOKit power source display
  ├ Prevent Sleep activity assertion
  ├ Remote Mode → Tailscale Serve on/off
  └ session monitor dropdown
```

### Repo layout

```
Hazel-Apps/
├── apps/
│   ├── daemon/        # Bun + TypeScript backend, OpenCode adapter, SQLite room store
│   ├── web/           # Vite React PWA
│   └── monitor/       # SwiftUI macOS menu bar app
├── docs/superpowers/specs/2026-12-29-hazel-apps-design.md
└── ...existing vault/intern scaffold
```

Exact package manager/scripts left to builder; Bun for daemon and web tooling preferred.

### Hazel daemon

**Responsibilities**

- Discover OpenCode service URL at startup (`opencode service status` or service state file); re-discover on failure/restart.
- Wrap OpenCode calls in one adapter module (`opencode.ts`) so experimental API changes are isolated. Pin the tested OpenCode version in docs/config.
- Normalize session data for PWA/menu bar: `id`, `title`, `directory`, `status` (`running | idle | needs_permission | unknown`), `updatedAt`, `lastActivity`.
- Merge `/api/session`, `/api/session/active`, and `/api/event` updates; reconnect SSE with backoff; fallback polling if SSE drops.
- Serve built PWA static assets and JSON/SSE API on localhost.
- Listen on `127.0.0.1` only; never bind `0.0.0.0`.
- Store config/settings in `~/.config/hazel/` (0600 permissions); store room timeline in `~/.local/share/hazel/hazel.sqlite` using `bun:sqlite`.

**Daemon HTTP API (own contract)**

- `GET /api/health` — daemon/OpenCode connection status.
- `GET /api/sessions` — normalized recent sessions, sorted by last activity, status included.
- `GET /api/room/messages` — room timeline (user prompts sent from HazelChat + streamed assistant replies).
- `POST /api/room/messages` — `{ sessionId, text, clientMessageId }` → calls OpenCode prompt for that session, records user message, returns server message id. Prompt sent while busy follows OpenCode API behavior; surface accepted/queued/failed state.
- `GET /api/events` — SSE stream for room message updates, streaming assistant text, session status changes, permission requests.
- `POST /api/permissions/{sessionId}/{requestId}` — reply allow/deny to a pending permission request; permission replies are explicit, never auto-approved.
- Auth endpoints for pairing.

**Room timeline**

- Single room. Each stored message carries `sessionId`, `sessionTitle`, `role` (user/assistant), `content` (assistant text + compact tool activity parts), `status`, timestamps, and OpenCode message id where available.
- **Assistant turn display (chosen):** ordered assistant text messages plus compact tool activity lines (tool name + state, e.g. `Read file`, `Running command`, `Needs approval`, `Completed`, `Failed`). Reasoning and raw tool outputs are hidden by default.
- Multiple assistant messages/parts produced by one user prompt group into one assistant turn under that user bubble, preserving text/activity order as events arrive.
- When a user sends from HazelChat, daemon maps the returned OpenCode message id and event updates to a local room message. Events from unrelated sessions do not add assistant replies to the room; they only update monitor status and pending permission prompts.
- v1 does not backfill old OpenCode session history into the room; existing context remains in the session itself.
- Room data remains on the Mac.
- **Concurrent clients:** OpenCode owns the session. There is no Hazel ownership lock; iTerm2 TUI and HazelChat may prompt the same session. The prompt endpoint queues the message and starts the agent when possible; HazelChat shows queued/running state and listens to session events. If OpenCode returns conflict/busy errors, surface clear retry state. Pending delivery items live in OpenCode's session inbox.

**Permissions**

- Pending permission requests from any session surface in the single room with a session badge, and persist in daemon state until answered, cancelled, or session ends. PWA shows Allow/Deny cards with explicit user action. Hazel-Monitor shows display-only "needs permission" count/status; approvals happen in PWA or OpenCode TUI.

### HazelChat PWA

**Screens and flow**

- Single chat room, mobile-first layout with large touch targets.
- Top bar: connection state + current Remote Mode indicator.
- Composer: session chip/button. Tapping it (or typing `@`) opens a session picker: recent sessions sorted by last activity, showing title, directory, running/idle/needs-permission badge. Default target = last used session; one target session per message.
- Sending a message adds a user bubble with a session badge. The assistant turn streams under it with the same session badge: ordered assistant text plus compact tool activity lines (reasoning and raw tool output hidden), status running/queued/error. If a permission request appears, show a compact permission card with Allow/Deny.
- Message composer supports enterprise-ish safety: no auto-permission approval, clear failed-send state/retry.
- Service worker caches only the app shell/static assets; never cache API responses or message content in offline cache.

**Pairing/auth**

- Menu bar app initiates pairing: generates one-time pairing code (short TTL), displays QR/copy link for the Tailscale HTTPS URL.
- Pairing requires Remote Mode ON. If OFF, "Pair device" guides/offers to enable Remote Mode first; no remote link is issued while Tailscale Serve is off.
- "Open HazelChat" in menu bar opens the Tailscale HTTPS URL when Remote Mode is ON, otherwise `http://127.0.0.1:<daemonPort>`.
- PWA opens link, exchanges one-time code via `POST /api/pair` for a long-lived device token. PWA stores token in local storage and sends `Authorization: Bearer <token>` on API/SSE requests.
- Daemon stores paired device tokens/settings (0600). Menu bar can revoke all devices/rotate.
- All `/api/*` routes except pairing/health require a valid token; static PWA assets may be public.

### Remote Mode + Tailscale

- Remote Mode ON: menu bar enables Tailscale Serve mapping `https://<mac>.<tailnet>.ts.net` → `http://127.0.0.1:<daemonPort>`.
- Remote Mode OFF: Tailscale Serve mapping is disabled/removed, so no remote route reaches the daemon. Localhost on the Mac remains usable.
- Remote Mode always starts OFF on app launch/restart; never auto-exposes on startup. User must toggle ON.
- Remote Mode and Prevent Sleep are independent toggles. Enabling Remote Mode does not auto-change Prevent Sleep. Prevent Sleep restores its last saved setting on app launch.
- Daemon remains authenticated and localhost-bound in both states.
- Exact Tailscale Serve CLI invocation and privilege behavior left to builder; isolate in one `TailscaleController` module with visible error surfaced in the menu bar.

### Hazel-Monitor menu bar app

- Menu bar icon reflects power source (plug/battery) and optionally session count/running state.
- Dropdown sections:
  1. Power: Plugged in / On battery (live updates via IOKit power source notifications).
  2. Remote Mode toggle + status/error (on/off; controls Tailscale Serve).
  3. Prevent Sleep toggle: on = `NSProcessInfo.beginActivity(options: [.idleSystemSleepDisabled], reason: "Hazel remote mode")`; display can still sleep/lock. Off/quit releases assertion.
  4. Sessions monitor: running/idle/needs-permission list with title, directory, last activity; summary count.
  5. Actions: Pair device (QR/copy link), Open HazelChat, Restart daemon, Revoke devices, Quit.
- Launches daemon as child process, passes/reads local port; restarts on crash with bounded backoff; quitting menu app stops daemon and restores sleep assertion.
- Persist Prevent Sleep preference in UserDefaults; Remote Mode persisted as OFF on launch and re-applied only by explicit user toggle (reconcile Tailscale Serve off at startup).
- Error states clearly shown (OpenCode service unreachable, Tailscale Serve failed, daemon crashed).

### Power / sleep behavior

- Power plugged is informational (indicator/note), does not auto-enable Prevent Sleep; user controls the toggle.
- Prevent Sleep blocks only idle system sleep, keeping screen lock/display sleep allowed.
- Known limitation: lid close/clamshell may still sleep; document in UI/README.

### Security

- No public exposure; daemon binds localhost; Tailscale is the only remote path.
- Tailscale ACL/device membership + Hazel device token are both required for remote access.
- Token rotation/revoke supported.
- Permission approvals in HazelChat are explicit user actions.
- Do not log tokens/prompts by default; redact sensitive values.
- HTTPS from Tailscale Serve is required for PWA install; no self-signed cert path in v1.

### Failure handling

- OpenCode service unavailable/restarting: daemon exposes disconnected status; PWA shows banner; auto rediscover URL/retry.
- SSE disconnect: reconnect with backoff; resync sessions/messages via GET; avoid duplicate room messages using OpenCode message ids/clientMessageId.
- Daemon crash: menu bar restarts and updates port; PWA reconnects.
- Tailscale off/unreachable: PWA connection error; menu bar shows Remote Mode error.

### Verification / testing

- Daemon: unit tests for OpenCode adapter normalization + room message mapping (mock service); integration smoke against real local OpenCode service with a throwaway session (no prompts to unrelated existing sessions unless explicitly chosen for manual test).
- PWA: component tests for session picker/composer/permission card; manual mobile viewport smoke.
- Menu bar: manual smoke for power display, toggles, daemon restart; verify `pmset -g assertions` exposes sleep assertion when Prevent Sleep on.
- End-to-end manual smoke: pair PWA via Tailscale HTTPS → list recent sessions → select session → send prompt → stream reply → permission allow/deny → Remote Mode off blocks remote access → Prevent Sleep on allows display lock but blocks idle sleep.

## Decisions Left to Builder

- Exact UI visual design/iconography/component library.
- HTTP/routing library inside Bun (Bun.serve vs Hono) and SSE implementation details.
- SQLite schema/indexes, event-to-message correlation details.
- Port selection/persistence and local control channel between menu app and daemon.
- QR generation library and pairing code UX details.
- Daemon packaging/launch method (bundled binary vs Bun script), log location/rotation.
- Test runner/framework choices.
- Session monitor polling fallback interval.
