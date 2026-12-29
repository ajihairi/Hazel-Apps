# Hazel Daemon

Local Bun/TypeScript backend for HazelChat. Binds `127.0.0.1` only and exposes an authenticated JSON, SSE, upload, and media API for the static HazelChat PWA. Remote access is only through Tailscale Serve HTTPS.

## Requirements

- Bun 1.4.5+
- OpenCode service `2.6.7` running locally (`opencode service status`)
- Tailscale app/CLI on the Mac and phone on the same tailnet (for Remote Mode)

## Run

```bash
cd apps/daemon
bun install
bun run src/index.ts
```

Optional scripts: `bun run start`, `bun test`, `bun run typecheck`.

## Environment variables

| Variable | Default | Purpose |
|----------|---------|---------|
| `HAZEL_PORT` | `4788` | Localhost port (`0` picks a free port). |
| `HAZEL_CONFIG_DIR` | `~/.config/hazel` | Private config dir (`0700`): `admin-token`, `auth.json`, `runtime.json`. |
| `HAZEL_DATA_DIR` | `~/.local/share/hazel` | Data dir: `hazel.sqlite` and `uploads/`. |
| `HAZEL_REMOTE_URL` | unset | Tailscale HTTPS base URL, e.g. `https://<mac>.<tailnet>.ts.net`. Required for pairing links. |
| `HAZEL_PWA_URL` | unset | Deployed PWA origin, e.g. `https://<app>.vercel.app`. Enables `#pair=CODE&api=...` links. |
| `HAZEL_ALLOWED_ORIGINS` | unset | Comma-separated exact CORS origins. `http://localhost:5173` and `http://127.0.0.1:5173` are always allowed for local dev. |

The PWA reads its daemon base URL from `VITE_HAZEL_API_URL` at build time (set it in the Vercel project environment, e.g. `https://<mac>.<tailnet>.ts.net`) or from the `api` value in the pairing hash / pairing screen.

## Tailscale Serve

Remote Mode is **OFF on every daemon launch**. The daemon reconciles it off at startup and only opens the Tailscale Serve route when enabled explicitly by the admin API (or manually):

```bash
tailscale serve --bg http://127.0.0.1:4788
tailscale serve reset   # turn off
```

Behind the scenes `POST /api/admin/remote-mode {"enabled":true}` runs `tailscale serve --bg http://127.0.0.1:<port>` and `{"enabled":false}` runs `tailscale serve reset`. If Tailscale fails, Remote Mode stays off and the admin call returns an error.

## Auth and pairing

- Admin token: `~/.config/hazel/admin-token` (mode `0600`). Never exposed to the PWA.
- All `/api/*` routes require `Authorization: Bearer <token>` except:
  - `GET /api/health`
  - `POST /api/pair`
  - `GET /api/uploads/:id?k=<secret>` (signed media URL)
- Admin routes (`/api/admin/*`) require the admin token; device tokens are rejected.
- Pairing codes are 6 digits, expire after 5 minutes, are single use, and require Remote Mode ON.

Pairing flow:

1. Turn Remote Mode on with the admin token:
   ```bash
   ADMIN=$(cat ~/.config/hazel/admin-token)
   curl -X POST http://127.0.0.1:4788/api/admin/remote-mode \
     -H "Authorization: Bearer $ADMIN" -H 'Content-Type: application/json' \
     -d '{"enabled":true}'
   ```
2. Request a pairing code:
   ```bash
   curl -X POST http://127.0.0.1:4788/api/admin/pairing-code \
     -H "Authorization: Bearer $ADMIN"
   ```
   Response: `{ "code", "expiresAt", "url" }`.
   - With `HAZEL_PWA_URL` and `HAZEL_REMOTE_URL`: `https://<vercel>/#pair=CODE&api=https%3A%2F%2F<mac>.<tailnet>.ts.net`
   - With only `HAZEL_REMOTE_URL`: `https://<mac>.<tailnet>.ts.net/#pair=CODE`
3. Open the link on the phone. The PWA exchanges the code via `POST /api/pair` for a long-lived device token stored in localStorage and clears the hash.
4. `POST /api/admin/revoke-devices` invalidates all device tokens.

## API summary

- `GET /api/health` → `{ ok, opencodeConnected }` (public)
- `POST /api/pair` `{ code }` → `{ token }` (`403` Remote Mode off, `401` bad/expired/reused code)
- `GET /api/sessions` → `{ data: SessionSummary[] }`
- `GET /api/sessions/:sessionId/context` → `{ data: ContextUsage | null }` (used/Limit/percent/compaction trigger from OpenCode context usage)
- `GET /api/room/messages` → `{ messages, permissions }`
- `POST /api/room/messages` `{ sessionId, text, clientMessageId, attachments? }` → `201 { message }`; same `clientMessageId` returns `200 { message }` without reprompting OpenCode
- `POST /api/uploads` multipart field `file` → `201 { attachment }` (20 MB max)
- `GET /api/uploads/:id?k=<secret>` → file bytes; supports `Range`, `206`, `Content-Disposition: inline` (signed key, no bearer)
- `POST /api/permissions/:sessionId/:requestId` `{ decision: "once" | "always" | "reject" }` → `204`
- `GET /api/events` SSE (`Authorization` header required; no query token): initial `room.snapshot`, `sessions.updated`, `permissions.updated`; heartbeat `: ping` every 20s
- Admin only: `GET /api/admin/status`, `POST /api/admin/remote-mode`, `POST /api/admin/pairing-code`, `POST /api/admin/revoke-devices`

## Uploads and media

Uploads live under `${HAZEL_DATA_DIR}/uploads/<attachmentId>/<safeName>` with metadata beside them; files are capped at 20 MB. Upload responses include `url: /api/uploads/<id>?k=<secret>`. Room messages may carry up to 10 attachments; the daemon maps stored files to OpenCode prompt `files` entries. The media route needs no bearer token so `<img>`, `<video>`, and `<audio>` work, relying on the unguessable UUID id plus secret key.

## Security notes

- Daemon binds `127.0.0.1` only; never expose it via port forwarding or `0.0.0.0`. Use Tailscale Serve for remote HTTPS.
- Remote Mode starts OFF on every launch; pairing is rejected while OFF.
- Device tokens are stored in `auth.json` (`0600`); admin token in `admin-token` (`0600`); config dir `0700`; runtime file `runtime.json` (`0600`).
- Never log Authorization headers or message contents.
- CORS is an exact-origin allowlist (`HAZEL_ALLOWED_ORIGINS` plus localhost Vite dev); token auth is still required.
- SSE uses `fetch` streaming with the `Authorization` header (not `EventSource`); do not add token query params.
- Service worker in the PWA must never cache `/api/*` responses or media.

## Manual smoke checklist

1. Start daemon; `curl http://127.0.0.1:4788/api/health` returns `200` with `ok: true`.
2. Pair on localhost PWA or run PWA dev on `http://localhost:5173`; verify pairing screen, token storage, reload stays paired.
3. With admin token enable Remote Mode, request pairing code, open `https://<vercel>/#pair=CODE&api=https://<mac>.<tailnet>.ts.net` on phone; verify pairing succeeds and reload stays paired.
4. Send a message to a safe test session; verify streamed assistant text and compact tool activity appear.
5. Attach an image/video/audio/file; verify upload succeeds, media renders inline, video/audio seeks (Range `206`), and generic file downloads.
6. Trigger/observe a permission request; answer Allow once / Always / Deny in PWA and verify the card clears (also clears when resolved in TUI).
7. Disable Remote Mode via admin API; verify phone cannot reach the daemon while localhost still works.
8. Restart daemon; verify Remote Mode is OFF and existing room history/uploads persist.
9. Kill/restart daemon with PWA open; verify SSE reconnects without duplicate messages.
10. Verify PWA manifest/service worker installs and `/api/room/messages` is not cached.
