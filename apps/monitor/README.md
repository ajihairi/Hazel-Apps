# Hazel-Monitor

macOS menu bar app that supervises the Hazel daemon, shows power source, toggles Remote Mode and Prevent Sleep, lists OpenCode sessions, pairs devices, and opens HazelChat.

## Prerequisites

- macOS 14+
- Swift toolchain (Xcode or Xcode Command Line Tools; `swift test` needs an Xcode toolchain because the Command Line Tools alone lack XCTest)
- Bun (used to run the Hazel daemon)
- Tailscale (only needed for Remote Mode / pairing)

## Build and run

```sh
bash apps/monitor/scripts/build-app.sh
open apps/monitor/dist/Hazel-Monitor.app
```

The app launches as an accessory (`LSUIElement`), so it appears only in the menu bar with no Dock icon.

The daemon entrypoint defaults to the repo's `apps/daemon/src/index.ts` and falls back to `~/works/inari.id/Hazel-Apps/apps/daemon/src/index.ts`. Override it by passing an environment variable to the launched app:

```sh
open --env HAZEL_DAEMON_ENTRY=/path/to/apps/daemon/src/index.ts apps/monitor/dist/Hazel-Monitor.app
```

Remote Mode relies on Tailscale Serve. `HAZEL_REMOTE_URL` is inherited by the daemon this app launches, so it only takes effect for a fresh daemon; an already-running daemon must have been started with the same value for Remote Mode to resolve:

```sh
open --env HAZEL_REMOTE_URL=https://<host>.<tailnet>.ts.net apps/monitor/dist/Hazel-Monitor.app
```

## Tests

```sh
swift test --package-path apps/monitor
```

## Manual smoke checklist

1. Menu bar item appears with plug icon when plugged in; unplug/replug updates icon and Power row without relaunch.
2. Daemon starts on launch; sessions list populates from OpenCode service; statuses match running/idle/permissions.
3. Prevent Sleep ON → `pmset -g assertions` shows `PreventUserIdleSystemSleep` from HazelMonitor; screen can still lock; OFF/quit releases it.
4. Remote Mode OFF on launch; turning ON invokes daemon Tailscale Serve and shows error clearly if Tailscale missing; turning OFF disables.
5. Pair Device while Remote Mode OFF shows guidance and no code; ON shows QR/code/link; Copy Link copies pairing URL.
6. Open HazelChat opens `https://...` when ON, localhost when OFF.
7. Restart Daemon from menu returns new port; sessions refresh; sessions still visible.
