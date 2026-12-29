---
status: fixed
owner: Engineer
updated: 2026-12-29
---

# SPEC — HazelChat

Status: Fixed
Owner: Engineer
References: local OpenCode shared service API (`@opencode/client@2.6.7`), Tailscale Serve

## Goal

HazelChat is an installable PWA that gives Hamzhya one chat room to command existing OpenCode sessions running on the Mac. Each message tags one recent session; assistant replies stream back with compact tool activity. The PWA is a simple chat app with file attachments and inline media viewing, deployable as a static Vercel site (`feat/hazel-chat-pwa`). A local Hazel daemon on the Mac owns auth, uploads, room history, OpenCode proxying, permissions, and Tailscale Remote Mode.

## Requirements

- [ ] Single chat room; user tags one recent OpenCode session per message via a session picker (`@` or chip button).
- [ ] Session picker lists all recent sessions from the OpenCode shared service (not only iTerm2 tabs), sorted by last activity, with title, directory, and running/idle/needs-permission/unknown status.
- [ ] Sending a message prompts the selected session through the OpenCode service and streams the reply into the room under that user bubble.
- [ ] Composer accepts file attachments (images, video, audio, generic files) via picker, drag/drop, or paste; uploads via `POST /api/uploads` (multipart `file`, returns `{ attachment }`) before sending; message send includes `attachments`.
- [ ] Messages render attachments inline: images as thumbnails opening a lightbox viewer, videos with controls, audio players, generic files as download cards; media lightbox supports Esc/arrows and multiple attachments.
- [ ] Assistant turn shows ordered visible assistant text plus compact tool activity lines (tool name + running/completed/failed/needs-approval); reasoning and raw tool outputs are hidden.
- [ ] Multiple assistant messages/parts from one prompt group into one assistant turn under the prompt.
- [ ] Pending permission requests from any session appear in the room with a session badge, persist in daemon state until answered/cancelled, and support explicit Allow once / Always / Deny actions.
- [ ] Never auto-approve permissions.
- [ ] One-time pairing code (5 min TTL, single use) exchanged for a long-lived device token; all API/SSE routes require bearer auth.
- [ ] Remote Mode is OFF by default on every daemon launch; pairing requires Remote Mode ON; OFF disables remote access route while localhost remains usable.
- [ ] PWA is installable (manifest + service worker) over HTTPS; service worker caches static app shell only, never API/message data; deployable as static site on Vercel with configurable daemon API base URL (`VITE_HAZEL_API_URL` / pairing field).
- [ ] PWA includes a browser-only demo workspace for previewing chat, attachments, permissions, and media viewing without daemon (also `?demo=1`).
- [ ] Concurrent iTerm2 TUI and HazelChat prompts are allowed on the same session; OpenCode owns queueing/serialization.
- [ ] Room history persists locally in SQLite on the Mac.
- [ ] Daemon binds `127.0.0.1` only; never `0.0.0.0`; Tailscale Serve is the only remote path.

## Behavior

### Session discovery and status
- Sessions come from OpenCode service list + active map, sorted by `updatedAt` descending.
- Status changes from OpenCode events: execution started → running; succeeded/failed/interrupted → idle; pending permission → needs-permission; permission replied/removed → rederive running/idle.
- Session title fallback `(untitled)`; directory from location or empty string.

### Chat flow
- Composer defaults to last-used session (persisted in PWA localStorage) if still present; otherwise first recent session; one target session per message.
- Empty session list shows `No recent sessions` and disables send.
- Send creates user message with `clientMessageId`; retry with same `clientMessageId` returns original room message and never sends a second prompt to OpenCode.
- Assistant activity updates in order as events arrive; duplicate event IDs are ignored.
- If a send fails, user message shows failed state with retry preserving `clientMessageId`.
- v1 does not backfill old OpenCode session history into the room; existing context stays in the session.
- Events from sessions with no active HazelChat turn update monitor status only; they do not add room replies.

### Attachments and media
- File picker, drag-drop, and paste add pending attachments; each uploads immediately and shows upload/failed/ready state; remove/retry supported.
- Send disabled while any upload is in flight or failed, or when text and ready attachments are both empty.
- Message attachments carry `{ id, name, mime, size, url }`; image/video lightbox; audio inline player; generic file download card.
- Demo mode uses browser object URLs/data URLs so attach + view media works offline without daemon.

### Permissions
- Permission request from any session surfaces in room with session badge and detail (action/resources/message).
- Permission cards persist in daemon state and survive PWA reload; resolved in PWA or TUI clears them via permission-replied event.
- Actions: `once`, `always`, `reject`; failures show error and keep card.

### Auth and pairing
- Menu bar/admin requests code; response includes code, expiry, and pairing URL `${remoteURL}/#pair=CODE` (PWA pair URL may also carry `&api=<daemon URL>` when hosted separately).
- PWA consumes code (and optional api base) from URL fragment on load or manual entry; exchanges via `POST /api/pair`; stores device token in localStorage; clears hash. Pairing screen lets user edit daemon URL; `VITE_HAZEL_API_URL` sets default.
- Pairing rejected 403 when Remote Mode OFF; invalid/expired/reused code 401; 400 if remote URL not configured.
- Unauthorized API/SSE requests rejected; PWA clears token and returns to pairing screen.
- Device tokens can be revoked; admin token is separate and never exposed to PWA.

### Remote Mode and serving
- PWA is a static Vite build deployable to Vercel (`vercel.json`, `apps/web/dist`); daemon exposes JSON/SSE API on localhost behind Tailscale Serve. Daemon never needs to serve PWA assets in production; API base URL is configurable.
- Daemon must return CORS headers/preflight for allowed PWA origins (e.g. Vercel production/preview domains) with `Authorization`/`Content-Type`; token remains required. Localhost PWA dev may be same-origin or use `VITE_HAZEL_API_URL`.
- Remote Mode ON enables Tailscale Serve mapping to daemon port; OFF disables/resets it.
- Remote Mode failure leaves state OFF and surfaces error to menu/admin caller.
- SSE uses fetch streaming with `Authorization` header (not browser `EventSource`); disconnect shows reconnecting state and retries; reconnect resyncs sessions and active turn parts.

## Existing code references

| Path | Why |
|------|-----|
| local OpenCode shared service (`opencode service status`) | Source of sessions, prompts, events, permissions; v2.6.7 API is experimental so adapter isolates it |
| `@opencode/client@2.6.7` (`service.discover`, `service.headers`, `OpenCode.make`) | Discover local service URL/auth and call session/event/permission APIs |
| Tailscale Serve CLI | Optional remote HTTPS path to localhost daemon |
| `apps/daemon/` (new) | Local backend, auth, SQLite room store, OpenCode adapter, upload API, CORS for Vercel PWA |
| `apps/web/` (new) | Vite React PWA: chat room, attachments/media viewer, pairing, demo mode, Vercel deploy config |

## Out of scope

- iTerm2 AppleScript/API tab control or tab-to-session mapping.
- Per-session chat rooms; multi-user/team accounts; native mobile apps.
- tmux migration / separate OpenCode session runtime.
- Public internet exposure or self-signed cert flow.
- Backfilling all OpenCode history into the room.
- Approving permissions from menu bar app.
- Menu bar UI itself (separate `HazelMonitor` spec).

## Acceptance criteria

- [ ] `bun test` daemon tests + web tests pass; web production build succeeds.
- [ ] Daemon `GET /api/health` works on localhost; all other `/api/*` require valid device or admin bearer token.
- [ ] Pairing flow works via `#pair=CODE` on Tailscale HTTPS; reload remains paired; reused/expired codes fail.
- [ ] Session picker shows recent sessions with status badges; sending to selected session streams assistant text + compact tool activity grouped under prompt.
- [ ] Retry with same clientMessageId does not duplicate prompt or message.
- [ ] Permission request appears for any session, allow/deny works, and clears when resolved in TUI.
- [ ] Remote Mode OFF blocks remote PWA access; onboarding pairing guidance required; localhost still works.
- [ ] PWA installable; service worker does not cache API/room responses; Vercel `apps/web` build succeeds and deploys static assets.
- [ ] `?demo=1` shows chat workspace; attaching image/video/audio/file previews inline and opens media lightbox; mobile layout works.
- [ ] SSE reconnect resumes without duplicate text/tool parts.
