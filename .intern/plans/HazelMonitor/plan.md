---
status: draft
---

# Plan — HazelMonitor

> **HOW.** Step-by-step implementation plan. Steps map one-to-one to `task.md` entries T1..Tn. Repo rule: agent writes code/tests/docs only; human runs commands and commits.

**Goal:** Build the macOS SwiftUI menu bar app `Hazel-Monitor`: launch/supervise the Hazel daemon, show power source, toggle Remote Mode, toggle Prevent Sleep (screen lock allowed), show session monitor, and pair/open HazelChat.

**Architecture:** A Swift Package with a testable `MonitorCore` library (daemon HTTP client, runtime file discovery, child process supervision, power source provider, sleep controller, view model) and a thin SwiftUI `MenuBarExtra` executable target. The app talks only to the local daemon admin API; the daemon owns Tailscale Serve and OpenCode.

**Tech Stack:** Swift 6 / macOS 14+, SwiftUI `MenuBarExtra`, IOKit power source APIs, `ProcessInfo.beginActivity`, XCTest, swift build scripts.

**Spec:** `HazelMonitor/spec.md`

## Files

| Action | Path |
|--------|------|
| create | `apps/monitor/Package.swift` |
| create | `apps/monitor/Sources/MonitorCore/DaemonClient.swift` |
| create | `apps/monitor/Sources/MonitorCore/HazelPaths.swift` |
| test | `apps/monitor/Tests/MonitorCoreTests/DaemonClientTests.swift` |
| test | `apps/monitor/Tests/MonitorCoreTests/HazelPathsTests.swift` |
| create | `apps/monitor/Sources/MonitorCore/DaemonProcessManager.swift` |
| test | `apps/monitor/Tests/MonitorCoreTests/DaemonProcessManagerTests.swift` |
| create | `apps/monitor/Sources/MonitorCore/PowerSource.swift` |
| create | `apps/monitor/Sources/MonitorCore/SleepController.swift` |
| test | `apps/monitor/Tests/MonitorCoreTests/PowerSourceTests.swift` |
| test | `apps/monitor/Tests/MonitorCoreTests/SleepControllerTests.swift` |
| create | `apps/monitor/Sources/MonitorCore/MenuViewModel.swift` |
| test | `apps/monitor/Tests/MonitorCoreTests/MenuViewModelTests.swift` |
| create | `apps/monitor/Sources/HazelMonitor/HazelMonitorApp.swift` |
| create | `apps/monitor/Sources/HazelMonitor/MenuContentView.swift` |
| create | `apps/monitor/Resources/Info.plist` |
| create | `apps/monitor/scripts/build-app.sh` |
| create | `apps/monitor/README.md` |

## Global Constraints

- macOS 14+; Swift 6 language mode from `swift --version` (6.3.3 CLI toolchain), no Xcode project required — SwiftPM executable + app bundle script.
- Daemon spawn uses repo `apps/daemon/src/index.ts` via `bun run`; no installation step on human machine beyond Bun already present.
- Remote Mode UI starts OFF because daemon resets Remote Mode OFF at launch; UI reads daemon status.
- Prevent Sleep uses only `.idleSystemSleepDisabled`; allows display sleep/screen lock; lid close may still sleep.
- Pairing requires Remote Mode ON; menu bar shows guidance when OFF. "Open HazelChat" opens remote URL when ON else localhost PWA URL.
- Session monitor is display-only; permission approvals happen in PWA or OpenCode TUI.
- **Repo rule:** agent writes code/tests/docs only — human runs `swift test`, builds, launches app, and commits.

## Review Focus

- Daemon port changes after restart: menu view model must replace base URL/runtime and refresh status/sessions using the new port, not stale cached port.
- Tailscale/daemon unavailable: toggles must not lie — failed remote-mode toggle reverts UI and shows error; quit still releases sleep assertion.
- Remote Mode OFF pairing: button must show guidance and must not generate code or leak a stale pairing URL.
- Prevent Sleep toggling repeatedly and app quit/deinit must call `beginActivity` once and `endActivity` exactly once.
- Power source changes (plug/unplug) must update menu indicator without restart; missing/unknown raw power value maps to `.unknown`.

## Steps

### Task 1: Swift Package, Runtime Discovery, Daemon Admin Client

**Files:**
- Create: `apps/monitor/Package.swift`, `apps/monitor/Sources/MonitorCore/DaemonClient.swift`, `apps/monitor/Sources/MonitorCore/HazelPaths.swift`
- Test: `apps/monitor/Tests/MonitorCoreTests/DaemonClientTests.swift`, `HazelPathsTests.swift`

**Interfaces:**
- Produces:
```swift
public struct DaemonStatus: Codable, Equatable, Sendable {
  public var remoteMode: Bool
  public var opencodeConnected: Bool
  public var port: Int
  public var remoteURL: String?
}
public struct SessionSummary: Codable, Equatable, Identifiable, Sendable {
  public var id: String
  public var title: String
  public var directory: String
  public var status: String // "running" | "idle" | "needs_permission" | "unknown"
  public var updatedAt: Int
  public var lastActivity: String?
}
public struct PairingCodeResponse: Codable, Equatable, Sendable {
  public var code: String
  public var expiresAt: Int
  public var url: String
}
public protocol HTTPTransport: Sendable {
  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
}
public struct URLSessionTransport: HTTPTransport { public init(); }
public protocol DaemonClientProtocol: Sendable {
  func status() async throws -> DaemonStatus
  func sessions() async throws -> [SessionSummary]
  func setRemoteMode(_ enabled: Bool) async throws -> Bool
  func createPairingCode() async throws -> PairingCodeResponse
  func revokeDevices() async throws -> Void
}
public struct DaemonClient: DaemonClientProtocol {
  public init(baseURL: URL, adminToken: String, transport: HTTPTransport = URLSessionTransport())
}
```
- HTTP calls (all set `Authorization: Bearer <adminToken>`; JSON content type on POST):
  - `GET /api/admin/status` → `DaemonStatus`
  - `GET /api/sessions` → decode `{ data: [SessionSummary] }`
  - `POST /api/admin/remote-mode` body `{ "enabled": bool }` → decode `{ remoteMode: Bool }`
  - `POST /api/admin/pairing-code` → `PairingCodeResponse`
  - `POST /api/admin/revoke-devices` → expect 204
- Errors: `DaemonClientError.badStatus(Int)`, `.invalidResponse`, `.decoding`.
- `HazelPaths`:
```swift
public struct HazelRuntime: Codable, Equatable, Sendable { public var pid: Int; public var port: Int; public var startedAt: Int }
public struct HazelPaths: Sendable {
  public var configDir: URL
  public init(configDir: URL = URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent(".config/hazel"))
  public var runtimeFile: URL { configDir.appendingPathComponent("runtime.json") }
  public var adminTokenFile: URL { configDir.appendingPathComponent("admin-token") }
  public func readRuntime() throws -> HazelRuntime
  public func readAdminToken() throws -> String
}
```

- [ ] **Step 1: Write failing Swift tests**

```swift
// Tests/MonitorCoreTests/DaemonClientTests.swift
import XCTest
@testable import MonitorCore

final class StubTransport: HTTPTransport, @unchecked Sendable {
  var requests: [URLRequest] = []
  var responder: (URLRequest) throws -> (Int, Data)
  init(responder: @escaping (URLRequest) throws -> (Int, Data)) { self.responder = responder }
  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    requests.append(request)
    let (code, data) = try responder(request)
    return (data, HTTPURLResponse(url: request.url!, statusCode: code, httpVersion: nil, headerFields: nil)!)
  }
}

func testAdminClientSendsBearerAndDecodes() async throws {
  let transport = StubTransport { req in
    XCTAssertEqual(req.value(forHTTPHeaderField: "Authorization"), "Bearer admin123")
    if req.url!.path == "/api/admin/status" {
      return (200, #"{"remoteMode":false,"opencodeConnected":true,"port":4788,"remoteURL":"https://mac.tail.ts.net"}"#.data(using: .utf8)!)
    }
    if req.url!.path == "/api/admin/remote-mode" {
      XCTAssertEqual(req.httpMethod, "POST")
      return (200, #"{"remoteMode":true}"#.data(using: .utf8)!)
    }
    return (404, Data())
  }
  let client = DaemonClient(baseURL: URL(string: "http://127.0.0.1:4788")!, adminToken: "admin123", transport: transport)
  let status = try await client.status()
  XCTAssertEqual(status.port, 4788)
  XCTAssertEqual(status.remoteURL, "https://mac.tail.ts.net")
  XCTAssertEqual(try await client.setRemoteMode(true), true)
}
```
Add tests: sessions decodes `{data:[...]}`; pairing decodes `{code,expiresAt,url}`; bad HTTP status throws `.badStatus(401)`; runtime/token file read from temp `configDir`; missing runtime file throws.

- [ ] **Step 2: Human runs tests to verify failure**

Run: `swift test --package-path apps/monitor`
Expected: FAIL/compile errors missing modules/types.

- [ ] **Step 3: Implement Package.swift, DaemonClient, HazelPaths**

Create `Package.swift` with macOS 14 platform, `MonitorCore` library, `HazelMonitor` executable target depending on MonitorCore, `MonitorCoreTests` test target. Use Foundation `URLSession` for transport; decode JSON with `JSONDecoder`.

- [ ] **Step 4: Human runs tests**

Run: `swift test --package-path apps/monitor`
Expected: PASS.

- [ ] **Step 5: Human commits**

`git add apps/monitor && git commit -m "feat: add monitor daemon client and runtime discovery"`

---

### Task 2: Daemon Process Manager

**Files:**
- Create: `apps/monitor/Sources/MonitorCore/DaemonProcessManager.swift`
- Test: `apps/monitor/Tests/MonitorCoreTests/DaemonProcessManagerTests.swift`

**Interfaces:**
- Produces:
```swift
public protocol ChildProcess: Sendable { var isRunning: Bool { get }; func terminate(); func waitUntilExit() }
public protocol DaemonLaunching: Sendable {
  func launch(entryPath: String, environment: [String: String]) throws -> any ChildProcess
}
public struct ProcessLauncher: DaemonLaunching { public init(); }
public protocol DaemonManaging: Sendable {
  func start() async throws -> HazelRuntime
  func restart() async throws -> HazelRuntime
  func stop()
  func currentRuntime() -> HazelRuntime?
}
public final class DaemonProcessManager: DaemonManaging, @unchecked Sendable {
  public init(paths: HazelPaths, entryPath: String, launcher: any DaemonLaunching = ProcessLauncher(),
              runtimePollInterval: TimeInterval = 0.05, runtimeTimeout: TimeInterval = 10.0, restartDelay: TimeInterval = 1.0)
  public static func backoffDelay(attempt: Int, base: TimeInterval = 1.0, max: TimeInterval = 30.0) -> TimeInterval
}
```
- `ProcessLauncher` runs `/bin/zsh -lc 'exec bun run "$0"' <entryPath>` with inherited env plus overrides (`HAZEL_CONFIG_DIR`, `HAZEL_DATA_DIR`, `HAZEL_PORT`).
- `start()`: if child exists and running and runtime readable with matching pid return runtime; else launch and poll `paths.runtimeFile` until readable and `runtime.pid == child.pid` (wait pid unknown before launch? runtime file's pid equals launched child pid; expose `ChildProcess.pid` in protocol for test + check) within timeout; timeout throws `DaemonProcessError.runtimeTimeout`. Remove stale runtime file before launch.
- `restart()`: stop current child, wait brief, launch again; return new runtime. `stop()` terminates child and blocks until exit, cancels monitoring. `currentRuntime()` returns readable runtime regardless of child pid (used to attach to already-running daemon).
- Add `var pid: Int32 { get }` to `ChildProcess`.
- `backoffDelay`: `min(max, base * pow(2, Double(max(0, attempt))))`.

- [ ] **Step 1: Write failing tests**

```swift
final class FakeChild: ChildProcess, @unchecked Sendable {
  let pid: Int32
  var running = true
  var terminated = false
  func terminate() { terminated = true; running = false }
  func waitUntilExit() {}
  init(pid: Int32) { self.pid = pid }
}
final class FakeLauncher: DaemonLaunching, @unchecked Sendable {
  var launched: [(String, [String: String])] = []
  var children: [FakeChild] = []
  var onLaunch: ((Int32, URL) -> Void)?
  var paths: HazelPaths!
  func launch(entryPath: String, environment: [String: String]) throws -> any ChildProcess {
    let child = FakeChild(pid: Int32(1000 + children.count))
    children.append(child)
    launched.append((entryPath, environment))
    return child
  }
}
func testStartWaitsForRuntimeAndRestartReplacesChild() async throws {
  let dir = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("hazel-test-\(UUID().uuidString)")
  let paths = HazelPaths(configDir: dir)
  let launcher = FakeLauncher(); launcher.paths = paths
  let manager = DaemonProcessManager(paths: paths, entryPath: "/tmp/index.ts", launcher: launcher, runtimePollInterval: 0.01, runtimeTimeout: 1.0)
  // background task writes runtime.json after 0.05s with pid matching launched child
  // await start, assert runtime.port; restart terminates first and returns new pid
}
```
Add tests: timeout when runtime file never appears; stale runtime file removed before launch; backoff sequence returns `[1,2,4,8,16,30,30]`.

- [ ] **Step 2: Human runs tests to verify failure**

Run: `swift test --package-path apps/monitor`
Expected: FAIL missing types.

- [ ] **Step 3: Implement process manager**

Use `Process` with `/bin/zsh -lc`; environment merges `ProcessInfo.processInfo.environment` with overrides; ensure child termination on deinit. Guard concurrent start/restart with actor or lock (simple `NSLock`). Runtime polling uses `Task.sleep(nanoseconds:)`.

- [ ] **Step 4: Human runs tests**

Run: `swift test --package-path apps/monitor`
Expected: PASS.

- [ ] **Step 5: Human commits**

`git add apps/monitor && git commit -m "feat: supervise hazel daemon from menu bar"`

---

### Task 3: Power Source Monitor + Sleep Controller

**Files:**
- Create: `apps/monitor/Sources/MonitorCore/PowerSource.swift`, `SleepController.swift`
- Test: `apps/monitor/Tests/MonitorCoreTests/PowerSourceTests.swift`, `SleepControllerTests.swift`

**Interfaces:**
```swift
public enum PowerSource: Equatable, Sendable { case pluggedIn, onBattery, unknown }
public enum PowerSourceMapper {
  public static func map(_ raw: String?) -> PowerSource // "AC Power" -> .pluggedIn, "Battery Power" -> .onBattery, else .unknown
}
public protocol PowerSourceProviding: AnyObject {
  var current: PowerSource { get }
  func onChange(_ handler: @escaping (PowerSource) -> Void)
}
public final class IOKitPowerSourceProvider: PowerSourceProviding {
  public init() // reads IOPSGetProvidingPowerSourceType; observes IOPSNotificationCreateRunLoopSource
  public var current: PowerSource { get }
  public func onChange(_ handler: @escaping (PowerSource) -> Void)
}
public protocol SleepActivityManaging: AnyObject {
  func beginActivity() -> any NSObjectProtocol
  func endActivity(_ token: any NSObjectProtocol)
}
public final class SystemSleepActivityManager: SleepActivityManaging {
  public init() // ProcessInfo.processInfo.beginActivity(options: [.idleSystemSleepDisabled], reason: "Hazel Remote Mode")
}
public final class SleepController: ObservableObject {
  @Published public private(set) var isEnabled: Bool
  public init(manager: any SleepActivityManaging, defaults: UserDefaults, key: String = "preventSleep")
  public func setEnabled(_ enabled: Bool)
  deinit // end activity if token held
}
```
- `SleepController` restores saved bool from defaults on init (starts activity if true), persists on `setEnabled`, idempotent, releases token on disable/deinit.
- Note: `NSObjectProtocol` token from `beginActivity`; store as `NSObjectProtocol?`.
- `IOKitPowerSourceProvider` imports IOKit.ps; implement `current` with `IOPSGetProvidingPowerSourceType(nil)` + `takeRetainedValue`/`takeUnretainedValue` as appropriate; add run loop source via `IOPSNotificationCreateRunLoopSource`; callback maps to `PowerSource` on main and calls handlers.

- [ ] **Step 1: Write failing tests**

```swift
final class FakeSleepManager: SleepActivityManaging {
  var begins = 0; var ends = 0
  func beginActivity() -> any NSObjectProtocol { begins += 1; return NSObject() }
  func endActivity(_ token: any NSObjectProtocol) { ends += 1 }
}
func testSleepControllerPersistsAndReleasesExactlyOnce() {
  let defaults = UserDefaults(suiteName: "hazel-test-\(UUID().uuidString)")!
  let manager = FakeSleepManager()
  let c = SleepController(manager: manager, defaults: defaults)
  XCTAssertFalse(c.isEnabled); XCTAssertEqual(manager.begins, 0)
  c.setEnabled(true); c.setEnabled(true)
  XCTAssertTrue(c.isEnabled); XCTAssertEqual(manager.begins, 1); XCTAssertTrue(defaults.bool(forKey: "preventSleep"))
  c.setEnabled(false); c.setEnabled(false)
  XCTAssertFalse(c.isEnabled); XCTAssertEqual(manager.ends, 1)
}
```
Add tests: init with saved `true` begins immediately; power mapper maps exact strings + nil/unknown to `.unknown`; fake provider callback updates current.

- [ ] **Step 2: Human runs tests to verify failure**

Run: `swift test --package-path apps/monitor`
Expected: FAIL missing types.

- [ ] **Step 3: Implement PowerSource + SleepController**

- [ ] **Step 4: Human runs tests**

Run: `swift test --package-path apps/monitor`
Expected: PASS.

- [ ] **Step 5: Human commits**

`git add apps/monitor && git commit -m "feat: add power source and prevent sleep controls"`

---

### Task 4: Menu View Model

**Files:**
- Create: `apps/monitor/Sources/MonitorCore/MenuViewModel.swift`
- Test: `apps/monitor/Tests/MonitorCoreTests/MenuViewModelTests.swift`

**Interfaces:**
```swift
@MainActor
public final class MenuViewModel: ObservableObject {
  @Published public private(set) var powerSource: PowerSource
  @Published public private(set) var remoteMode: Bool
  @Published public private(set) var preventSleep: Bool
  @Published public private(set) var sessions: [SessionSummary]
  @Published public private(set) var opencodeConnected: Bool
  @Published public private(set) var errorMessage: String?
  @Published public private(set) var pairing: PairingCodeResponse?
  @Published public private(set) var daemonPort: Int?
  public init(clientProvider: @escaping () async -> DaemonClientProtocol?, paths: HazelPaths,
              power: any PowerSourceProviding, sleep: SleepController,
              openURL: @escaping (URL) -> Void)
  public func start() async
  public func refresh() async
  public func toggleRemoteMode() async
  public func togglePreventSleep()
  public func pairDevice() async
  public func revokeDevices() async
  public func openChat()
  public func clearPairing()
  public func dismissError()
}
```
- `clientProvider` returns a client for current daemon port (from runtime file/admin token), allowing restart/new port (Review Focus 1). `MenuViewModel.start()` reads runtime via `paths.readRuntime()`; if missing attempts daemon manager? Hmm app wiring handles manager; view model can take `daemonManager: (any DaemonManaging)?` too. Let's include `daemonManager: (any DaemonManaging)?` and `clientForRuntime: () -> DaemonClientProtocol?`; `start()` tries `clientForRuntime()`, if nil calls `daemonManager?.start()`, then client; loops refresh.
  Simplify signature:
```swift
public init(clientProvider: @escaping () -> (any DaemonClientProtocol)?,
            daemonManager: (any DaemonManaging)?,
            paths: HazelPaths,
            power: any PowerSourceProviding,
            sleep: SleepController,
            openURL: @escaping (URL) -> Void)
```
`start()`: if clientProvider() nil -> try await daemonManager?.start(); client = clientProvider(); refresh status/sessions; subscribe power change updating powerSource; maybe periodic refresh timer handled by app calling `refresh()`.
- `refresh()`: calls client.status -> remoteMode/opencodeConnected/daemonPort; `client.sessions()` -> sessions; on error sets errorMessage but keeps UI; reads `sleep.isEnabled` syncing `preventSleep`.
- `toggleRemoteMode()`: target = !remoteMode; call client.setRemoteMode(target); on success remoteMode = returned; refresh sessions; on failure errorMessage, remoteMode unchanged.
- `togglePreventSleep()`: sleep.setEnabled(!sleep.isEnabled); preventSleep = sleep.isEnabled.
- `pairDevice()`: if !remoteMode { errorMessage = "Turn on Remote Mode to pair"; pairing = nil; return }; call client.createPairingCode(); set pairing; on error set errorMessage/pairing nil.
- `openChat()`: if remoteMode, use `status.remoteURL` stored from last status + "/" else `http://127.0.0.1:\(daemonPort ?? 4788)/`; call openURL. Need store `remoteURL: String?` in view model.
- `revokeDevices()`: client.revokeDevices; clear pairing; errors set.
- Fakes for tests: `FakeDaemonClient`, `FakePowerProvider`.

Tests:
- start with client returning status remoteMode false, opencodeConnected true, port 4788, remoteURL; sessions populated; powerSource updated from fake power listener.
- toggleRemoteMode success updates; failure sets error and leaves state; new client after daemon restart with different port used on next refresh (port updated).
- pairDevice off shows guidance and `createPairingCode` count 0; after toggle on returns pairing.
- togglePreventSleep calls SleepController fake manager / uses real SleepController with fake manager and defaults.
- openChat off opens `http://127.0.0.1:4788/`; on opens `https://mac.tail.ts.net/`.

- [ ] **Step 1: Write failing tests (as above)**

- [ ] **Step 2: Human runs tests to verify failure**

Run: `swift test --package-path apps/monitor`
Expected: FAIL missing MenuViewModel.

- [ ] **Step 3: Implement MenuViewModel**

Mark `@MainActor`; avoid retain cycles with power callback `[weak self]`. Catch all client errors into user-readable `errorMessage` (`error.localizedDescription`).

- [ ] **Step 4: Human runs tests**

Run: `swift test --package-path apps/monitor`
Expected: PASS.

- [ ] **Step 5: Human commits**

`git add apps/monitor && git commit -m "feat: add monitor menu view model"`

---

### Task 5: SwiftUI MenuBarExtra App + Bundle Script + Manual Smoke

**Files:**
- Create: `apps/monitor/Sources/HazelMonitor/HazelMonitorApp.swift`, `Sources/HazelMonitor/MenuContentView.swift`
- Create: `apps/monitor/Resources/Info.plist`, `apps/monitor/scripts/build-app.sh`
- Create: `apps/monitor/README.md`
- Test: manual smoke (view model logic already tested)

**Interfaces:**
- `HazelMonitorApp`:
```swift
@main struct HazelMonitorApp: App {
  @NSApplicationDelegateAdaptor(AppDelegate.self) var appDelegate
  var body: some Scene {
    MenuBarExtra { MenuContentView(model: appDelegate.model) } label: {
      Image(systemName: appDelegate.model.powerSource == .pluggedIn ? "bolt.fill" : "battery.75")
      Text(appDelegate.model.remoteMode ? "Hazel • Remote" : "Hazel")
    }
    .menuBarExtraStyle(.window)
  }
}
```
`AppDelegate` builds `HazelPaths()`, `SleepController`, `IOKitPowerSourceProvider`, `DaemonProcessManager(entryPath: default ~/works/inari.id/Hazel-Apps/apps/daemon/src/index.ts, or env HAZEL_DAEMON_ENTRY)`, client provider closure creating `DaemonClient(baseURL: http://127.0.0.1:\(runtime.port), adminToken: readAdminToken())`; starts model in `applicationDidFinishLaunching`; on terminate calls daemonManager.stop() and SleepController cleanup; app is accessory (`LSUIElement` true) so no dock icon.
- `MenuContentView`: SwiftUI sections matching spec: Power source row; Remote Mode `Toggle` bound to async action; Prevent Sleep `Toggle`; Sessions list (title, directory, status badge, updated relative) with empty state; Pair Device button showing QR? Use `CoreImage` `CIFilter.qrCodeGenerator` generated `Image(nsImage:)` in sheet/popover plus code text and Copy Link button (uses `pairing.url`); Open HazelChat button; Revoke Devices; Restart Daemon; Quit. Show error banner with Dismiss. Refresh timer `.task` loop every 3s calling `await model.refresh()` and observing power.
- `build-app.sh`: `set -euo pipefail`; compute repo root; `swift build -c release --package-path apps/monitor`; create `apps/monitor/dist/Hazel-Monitor.app/Contents/{MacOS,Resources}`; copy binary; copy `Info.plist` with `LSUIElement` true, `CFBundleExecutable=HazelMonitor`, `CFBundleIdentifier=com.inari.hazel-monitor`, `CFBundleName=Hazel-Monitor`, `CFBundlePackageType=APPL`, `LSMinimumSystemVersion=14.0`; `codesign --force --deep --sign -` ad hoc.
- `README.md`: run `bash apps/monitor/scripts/build-app.sh`; open `apps/monitor/dist/Hazel-Monitor.app`; prereqs Bun + Tailscale; env `HAZEL_DAEMON_ENTRY`; manual smoke checklist.

- [ ] **Step 1: Write app + views + build script + README**

- [ ] **Step 2: Human runs tests**

Run: `swift test --package-path apps/monitor`
Expected: PASS (all MonitorCore tests).

- [ ] **Step 3: Human builds app**

Run: `bash apps/monitor/scripts/build-app.sh`
Expected: `apps/monitor/dist/Hazel-Monitor.app` exists and `plutil -lint apps/monitor/dist/Hazel-Monitor.app/Contents/Info.plist` reports OK.

- [ ] **Step 4: Human manual smoke**

Launch app and verify:
1. Menu bar item appears with plug icon when plugged in; unplug/replug updates icon and Power row without relaunch.
2. Daemon starts on launch; sessions list populates from OpenCode service; statuses match running/idle/permissions.
3. Prevent Sleep ON → `pmset -g assertions` shows `PreventUserIdleSystemSleep` from HazelMonitor; screen can still lock; OFF/quit releases it.
4. Remote Mode OFF on launch; turning ON invokes daemon Tailscale Serve and shows error clearly if Tailscale missing; turning OFF disables.
5. Pair Device while Remote Mode OFF shows guidance and no code; ON shows QR/code/link; Copy Link copies pairing URL.
6. Open HazelChat opens `https://...` when ON, localhost when OFF.
7. Restart Daemon from menu returns new port; sessions refresh; sessions still visible.

- [ ] **Step 5: Human commits**

`git add apps/monitor && git commit -m "feat: add hazel-monitor menu bar app"`

## Verification

- Human runs `swift test --package-path apps/monitor` — all MonitorCore tests PASS.
- Human runs `bash apps/monitor/scripts/build-app.sh` — `apps/monitor/dist/Hazel-Monitor.app` exists; `plutil -lint` OK.
- Human runs manual smoke checklist in T5 / `apps/monitor/README.md`.
