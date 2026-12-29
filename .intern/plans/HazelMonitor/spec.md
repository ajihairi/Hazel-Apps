---
status: fixed
owner: Engineer
updated: 2026-12-29
---

# SPEC — HazelMonitor

Status: Fixed
Owner: Engineer
References: HazelChat daemon admin API, `HazelChat/spec.md`, local OpenCode shared service

## Goal

HazelMonitor is a macOS menu bar app (SwiftUI `MenuBarExtra`) that supervises the Hazel daemon and gives Hamzhya at-a-glance control: power source indicator, Remote Mode toggle, Prevent Sleep toggle that still allows screen lock, agent session monitor, device pairing, and quick open of HazelChat.

## Requirements

- [ ] Runs as macOS accessory/menu bar app (`LSUIElement`), no dock icon.
- [ ] Menu bar item shows the brand logo mark only (no visible text); power source, Remote Mode, and session summary appear in the dropdown and the accessibility/help label.
- [ ] Launches and supervises Hazel daemon as child process; restarts with bounded backoff; quits/stops daemon cleanly.
- [ ] Power row shows live `Plugged in` / `On battery` state; updates on plug/unplug without relaunch.
- [ ] Remote Mode toggle starts OFF on every app/daemon launch; turning ON/OFF calls daemon admin API (which owns Tailscale Serve); failure shows error and reverts toggle.
- [ ] Pairing requires Remote Mode ON; OFF shows guidance and generates no code; ON displays QR/code/link and Copy Link.
- [ ] Open HazelChat opens remote Tailscale URL when Remote Mode ON, otherwise localhost daemon URL.
- [ ] Prevent Sleep toggle calls `beginActivity` with only `.idleSystemSleepDisabled`; screen can still lock/display sleep; toggle persists in UserDefaults; repeating toggles or quit releases assertion exactly once.
- [ ] Session monitor list shows recent sessions with title, directory, status badge, last activity; display-only (no permission approvals in menu bar).
- [ ] Restart Daemon action returns new port/runtime and refreshes status/sessions without stale port.
- [ ] Revoke Devices action clears paired PWA tokens via daemon admin API.
- [ ] Errors (daemon unavailable, Tailscale error, auth error) shown clearly in menu without crashing.

## Behavior

### Startup and lifecycle
- On launch read `~/.config/hazel/runtime.json` + `admin-token`; if daemon not running start it via Bun entrypoint, poll runtime file up to timeout, then create admin client on runtime port.
- Child process launch path defaults to repo `apps/daemon/src/index.ts` (overridable by `HAZEL_DAEMON_ENTRY`), passes config/data dirs env.
- Periodic refresh (status + sessions) and power change observer keep view model current.
- On app termination: stop daemon, release sleep assertion.

### Remote Mode and pairing
- Remote Mode state read from daemon; UI never assumes ON across launches.
- Toggle calls daemon admin endpoint; success updates UI from response; failure sets error message and keeps old state.
- Pair Device when OFF: error `Turn on Remote Mode to pair`, pairing panel stays empty.
- Pair Device when ON: show returned code, expiry, URL QR; Copy Link copies URL.
- Revoke devices clears pairing UI on success.

### Sleep
- Safe default OFF unless UserDefaults has saved `preventSleep = true`; then begin activity on init.
- `setEnabled(true)` begins once; `setEnabled(false)` ends once; repeated same value is no-op; `deinit` releases token if held.

### Power
- Map `"AC Power"` → pluggedIn, `"Battery Power"` → onBattery, anything/nil → unknown.
- IOKit notification source invokes handler on main; menu updates live.

## Existing code references

| Path | Why |
|------|-----|
| `apps/daemon/src/index.ts` (added by HazelChat plan) | Child daemon to launch |
| daemon admin API `/api/admin/*`, `/api/sessions` | Status, remote mode, pairing code, revoke devices, sessions |
| `~/.config/hazel/runtime.json`, `admin-token` | Runtime port and admin auth |
| `apps/monitor/` (new) | Swift package + menu bar app + build script |

## Out of scope

- Approving permissions from menu bar.
- Controlling OpenCode directly (daemon owns OpenCode/Tailscale).
- Mac App Store sandboxing/signing/notarization.
- Auto-enabling Remote Mode on startup.

## Acceptance criteria

- [ ] `swift test --package-path apps/monitor` passes all MonitorCore tests.
- [ ] `bash apps/monitor/scripts/build-app.sh` produces `dist/Hazel-Monitor.app` with valid `Info.plist` (`LSUIElement` true).
- [ ] Launching app shows the brand logo mark in the menu bar; plug/unplug updates the Power row in the dropdown live.
- [ ] Daemon starts on launch; sessions list matches running/idle/needs-permission state from daemon.
- [ ] Prevent Sleep ON shows `PreventUserIdleSystemSleep` assertion (`pmset -g assertions`); screen can lock; OFF/quit releases.
- [ ] Remote Mode OFF on launch; ON successfully enables Tailscale Serve or shows clear error if unavailable; OFF disables.
- [ ] Pair Device OFF shows guidance no code; ON shows QR/code/link; Copy Link works.
- [ ] Open HazelChat opens HTTPS URL when ON, localhost when OFF.
- [ ] Restart Daemon recovers with new port and refreshed sessions.
