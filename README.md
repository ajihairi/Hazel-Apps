# Hazel Apps

> **One room. Every session.** Command and monitor OpenCode sessions on your Mac from a native menu bar app and an installable PWA.

Hazel Apps is a two-part system:

- **Hazel-Monitor** — macOS menu bar app (SwiftUI) for power status, Remote Mode, Prevent Sleep, pairing, session overview, and launching HazelChat.
- **HazelChat** — installable PWA (Vite/React on Vercel) backed by a local Bun/TypeScript **Hazel daemon** on the Mac. One chat room with per-session tagging/filtering, streaming replies, tool activity, permissions, file attachments, and inline media viewing.

<p align="center">
  <img src="docs/assets/hazel-monitor-app.png" alt="Hazel-Monitor menu panel" width="420" />
  <img src="docs/assets/hazelchat-pairing.png" alt="HazelChat pairing screen" width="220" />
</p>

## Why

OpenCode sessions already run locally (including in iTerm2 tabs). Hazel Apps reuses the **OpenCode shared service API** directly instead of scraping terminal tabs:

```
OpenCode shared service (127.0.0.1)
        ▲
        │ @opencode/client
Hazel daemon (Bun + Hono, 127.0.0.1:4788) ◄── Hazel-Monitor (macOS menu bar)
        ▲
        │ Tailscale Serve HTTPS (private tailnet)
HazelChat PWA (Vercel static HTTPS)
        ▲
   iPhone / browser
```

- Daemon binds `127.0.0.1` only; Tailscale Serve is the only remote path.
- Vercel hosts only static PWA assets; sessions, tokens, uploads, room messages stay on the Mac.

## Features

- **Hazel-Monitor**: brand menu bar icon, Remote Mode toggle, Prevent Sleep (allows display sleep/lock), live power source, session monitor, pairing QR/code/link, daemon supervision/restart, Launch Dashboard.
- **HazelChat**: pairing code + daemon URL, session search, `All sessions` aggregate + per-session chat filter, latest-activity ordering, streaming assistant text + compact tool activity, permission cards, attachments (images/video/audio/files), media lightbox, drag/drop/paste uploads, browser demo workspace (`?demo=1`).
- **Daemon**: pairing auth, OpenCode adapter, session/permission monitor, SQLite room store, upload store with Range-capable signed media URLs, SSE event hub, Tailscale Serve remote mode, CORS allowlist.
- **PWA polish**: iOS standalone safe-area support, keyboard-aware viewport, pinch zoom disabled, service worker auto-updates, offline app shell only.

## Repo layout

```
apps/
├── daemon/    Bun + TypeScript + Hono backend (OpenCode adapter, SQLite room, uploads, SSE, remote mode)
├── monitor/   SwiftPM macOS menu bar app (MonitorCore + SwiftUI HazelMonitor)
└── web/       Vite + React + TypeScript PWA (Vercel root directory)
docs/          HAZEL-APPS.md complete guide + screenshots
.intern/       SDD specs, plans, task lists, daily logs
```

## Quick start

### 1. Prerequisites

- Bun 20+ (Bun 1.4.5+)
- macOS 14+ with Swift 6 toolchain
- OpenCode `2.6.7` shared service running (`opencode service status`)
- Tailscale on Mac + phone (same tailnet) for remote PWA pairing; enable MagicDNS + HTTPS Certificates

### 2. Configure daemon

Create `~/.config/hazel/config.json` (or pass env vars):

```json
{
  "port": 4788,
  "remoteURL": "https://<your-mac>.<your-tailnet>.ts.net",
  "pwaURL": "https://<your-project>.vercel.app",
  "allowedOrigins": ["https://<your-project>.vercel.app"]
}
```

Env vars override config file: `HAZEL_PORT`, `HAZEL_CONFIG_DIR`, `HAZEL_DATA_DIR`, `HAZEL_REMOTE_URL`, `HAZEL_PWA_URL`, `HAZEL_ALLOWED_ORIGINS`.

### 3. Run

```bash
# Build + launch Hazel-Monitor (auto-starts daemon)
cd apps/monitor && bash scripts/build-app.sh
open dist/Hazel-Monitor.app

# Or run daemon manually (dev)
cd apps/daemon && bun install && bun run src/index.ts
```

### 4. Deploy PWA to Vercel

- Import this repo, branch `main`
- **Root Directory:** `apps/web`
- Framework: Vite (auto), Node 22.x
- Optional env: `VITE_HAZEL_API_URL=https://<your-mac>.<your-tailnet>.ts.net`
- Build config lives in `apps/web/vercel.json` (`npm install` / `npm run build` / output `dist`)

### 5. Pair phone

1. In Hazel-Monitor: toggle **Remote Mode ON**, tap **Pair Device**.
2. Install PWA from the Vercel URL (Safari → Add to Home Screen), or use the link/QR (`#pair=CODE&api=...`).
3. Open session, send message/attachment.

Demo without daemon: `https://<project>.vercel.app/?demo=1`.

## Tests

```bash
# Daemon
cd apps/daemon && bun test && bunx tsc --noEmit

# Web
cd apps/web && bun run test && bun run build

# Monitor (needs Xcode toolchain if CLT lacks XCTest)
DEVELOPER_DIR=/Applications/Xcode-27.2.0.app/Contents/Developer \
  swift test --package-path apps/monitor
```

Current: daemon **44 tests**, monitor **83 tests**, web **3 tests**.

## Documentation

- **[docs/HAZEL-APPS.md](docs/HAZEL-APPS.md)** — complete guide: architecture, platform, workflows, API contracts, deployment, SDD process, security, troubleshooting, roadmap.
- **SDD specs/plans/tasks**:
  - `.intern/plans/HazelMonitor/{spec.md, plan.md, task.md}`
  - `.intern/plans/HazelChat/{spec.md, plan.md, task.md}`
- **Daily logs**: `.intern/daily/YYYY-MM-DD.md`

## Security

- Daemon binds `127.0.0.1` only; no public exposure.
- Pairing requires Remote Mode ON; codes TTL 5 minutes, single-use.
- Device tokens and admin token stored `0600`; revocable.
- CORS exact-origin allowlist.
- Signed capability URLs for media; uploads capped at 20 MB.
- Permissions are human-approved only.
- No secrets or session content in Vercel.

## License

Private / personal project (`ajihairi/Hazel-Apps`).
