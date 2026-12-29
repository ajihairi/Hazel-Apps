---
status: draft
---

# Task — HazelChat

> **WHO.** Task list per role, mapped to `plan.md` steps.

| # | Role | Task | Files | Done |
|---|------|------|-------|------|
| T1 | Engineer | Workspace, shared types, auth + pairing, minimal app | `packages/shared/src/types.ts`, `apps/daemon/src/{config,auth,app}.ts` | [ ] |
| T2 | Engineer | OpenCode adapter (discover, list/prompt/permissions/messages/subscribe) | `apps/daemon/src/opencode.ts` | [ ] |
| T3 | Engineer | Event hub + session monitor (status, permissions) | `apps/daemon/src/{event-hub,session-monitor}.ts` | [ ] |
| T4 | DataEngineer | Room store SQLite | `apps/daemon/src/room-store.ts` | [ ] |
| T5 | DataEngineer | Room projector (event correlation + resync) | `apps/daemon/src/room-projector.ts` | [ ] |
| T6 | Engineer | Coordinator (prompt idempotency, permission reply, SSE loop) | `apps/daemon/src/coordinator.ts` | [ ] |
| T7 | Engineer | Full HTTP API + SSE + static serving | `apps/daemon/src/{app,http-auth}.ts` | [ ] |
| T8 | Engineer | Remote mode controller + daemon entrypoint | `apps/daemon/src/{remote-mode,index}.ts` | [ ] |
| T9 | Engineer | PWA shell, API client, pairing, SSE fetch streaming | `apps/web/src/{api,storage,App}.tsx` | [ ] |
| T10 | Engineer | Room UI: session picker, composer, timeline, permission cards | `apps/web/src/components/*`, `RoomScreen.tsx` | [ ] |
| T11 | Engineer | Operator README + manual smoke checklist | `README.md` | [ ] |

## Notes / snippets

- Repo rule: agent writes code/tests/docs only — human runs tests/builds and commits.
- Daemon bind `127.0.0.1` only; auth bearer for all API except health/pair; admin token separate.
- Remote Mode starts OFF on every daemon launch; pairing/admin code requires Remote Mode ON + `HAZEL_REMOTE_URL`.
- Reminder: `apps/web/src/components/` paths live under `apps/web/src/components/`.

## Daemon-only execution (2026-12-29)

| # | Role | Task | Files | Done |
|---|------|------|-------|------|
| D1 | Engineer | Daemon package, config, auth/pairing, CORS skeleton | `apps/daemon/package.json`, `tsconfig.json`, `src/{config,auth,app,cors}.ts` | [ ] |
| D2 | Engineer | OpenCode adapter + event hub + session monitor | `apps/daemon/src/{opencode,event-hub,session-monitor}.ts` | [ ] |
| D3 | DataEngineer | Upload store + SQLite room store + projector + coordinator | `apps/daemon/src/{uploads,room-store,room-projector,coordinator}.ts` | [ ] |
| D4 | Engineer | Full HTTP/SSE/upload/media API + Tailscale remote mode + entrypoint + README | `apps/daemon/src/{app,index,remote-mode}.ts`, `apps/daemon/README.md` | [ ] |
