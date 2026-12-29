---
status: draft
---

# Task — HazelMonitor

> **WHO.** Task list per role, mapped to `plan.md` steps.

| # | Role | Task | Files | Done |
|---|------|------|-------|------|
| T1 | Engineer | Swift package, runtime discovery, daemon admin client | `apps/monitor/Package.swift`, `Sources/MonitorCore/{DaemonClient,HazelPaths}.swift` | [ ] |
| T2 | Engineer | Daemon process manager + backoff | `apps/monitor/Sources/MonitorCore/DaemonProcessManager.swift` | [ ] |
| T3 | Engineer | Power source provider + sleep controller | `apps/monitor/Sources/MonitorCore/{PowerSource,SleepController}.swift` | [ ] |
| T4 | Engineer | Menu view model (status, toggles, pairing, open chat) | `apps/monitor/Sources/MonitorCore/MenuViewModel.swift` | [ ] |
| T5 | Engineer | SwiftUI MenuBarExtra app, app bundle script, manual smoke | `apps/monitor/Sources/HazelMonitor/*`, `apps/monitor/scripts/build-app.sh`, `apps/monitor/README.md` | [ ] |

## Notes / snippets

- Repo rule: agent writes code/tests/docs only — human runs `swift test`, builds app, and commits.
- Remote Mode UI starts OFF; failed toggle reverts and shows error.
- Prevent Sleep uses only `.idleSystemSleepDisabled`; persistence via UserDefaults; release on disable/quit.
- Pairing requires Remote Mode ON; Open HazelChat uses remote URL when ON, localhost when OFF.
