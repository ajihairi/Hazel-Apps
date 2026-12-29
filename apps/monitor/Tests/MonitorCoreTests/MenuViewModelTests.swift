import XCTest
@testable import MonitorCore

final class FakePowerProvider: PowerSourceProviding {
    var current: PowerSource = .unknown
    private var handlers: [(PowerSource) -> Void] = []

    func onChange(_ handler: @escaping (PowerSource) -> Void) {
        handlers.append(handler)
    }

    func simulate(_ source: PowerSource) {
        current = source
        handlers.forEach { $0(source) }
    }
}

final class FakeDaemonClient: DaemonClientProtocol, @unchecked Sendable {
    var statusResult: Result<DaemonStatus, Error> = .success(
        DaemonStatus(remoteMode: false, opencodeConnected: false, port: 4788, remoteURL: nil)
    )
    var sessionsResult: Result<[SessionSummary], Error> = .success([])
    var setRemoteModeResult: Result<Bool, Error>?
    var pairingResult: Result<PairingCodeResponse, Error> = .success(
        PairingCodeResponse(code: "123456", expiresAt: 999, url: "https://mac.tail.ts.net/pair?code=123456")
    )
    var revokeError: Error?

    var statusCalls = 0
    var sessionsCalls = 0
    var setRemoteModeCalls: [Bool] = []
    var setRemoteModeHandler: ((Bool) async throws -> Bool)?
    var createPairingCodeCalls = 0
    var revokeCalls = 0

    func status() async throws -> DaemonStatus {
        statusCalls += 1
        return try statusResult.get()
    }

    func sessions() async throws -> [SessionSummary] {
        sessionsCalls += 1
        return try sessionsResult.get()
    }

    func setRemoteMode(_ enabled: Bool) async throws -> Bool {
        setRemoteModeCalls.append(enabled)
        if let setRemoteModeHandler {
            return try await setRemoteModeHandler(enabled)
        }
        if let setRemoteModeResult {
            return try setRemoteModeResult.get()
        }
        return enabled
    }

    func createPairingCode() async throws -> PairingCodeResponse {
        createPairingCodeCalls += 1
        return try pairingResult.get()
    }

    func revokeDevices() async throws {
        revokeCalls += 1
        if let revokeError {
            throw revokeError
        }
    }
}

final class FakeDaemonManager: DaemonManaging, @unchecked Sendable {
    var isRunning: Bool = true
    var startCalls = 0
    var restartCalls = 0
    var stopCalls = 0
    var restartError: Error?
    var onStart: (() -> HazelRuntime)?
    var onRestart: (() -> HazelRuntime)?

    func start() async throws -> HazelRuntime {
        startCalls += 1
        return onStart?() ?? HazelRuntime(pid: 42, port: 4788, startedAt: 1)
    }

    func restart() async throws -> HazelRuntime {
        restartCalls += 1
        if let restartError {
            throw restartError
        }
        return onRestart?() ?? HazelRuntime(pid: 42, port: 4788, startedAt: 1)
    }

    func stop() { stopCalls += 1 }

    func currentRuntime() -> HazelRuntime? { nil }
}

private final class TestGate: @unchecked Sendable {
    private let lock = NSLock()
    private var opened = false
    private var continuation: CheckedContinuation<Void, Never>?

    func wait() async {
        await withCheckedContinuation { continuation in
            lock.withLock {
                if opened {
                    continuation.resume()
                } else {
                    self.continuation = continuation
                }
            }
        }
    }

    func open() {
        let pending = lock.withLock { () -> CheckedContinuation<Void, Never>? in
            opened = true
            let current = continuation
            continuation = nil
            return current
        }
        pending?.resume()
    }
}

@MainActor
final class MenuViewModelTests: XCTestCase {
    private func makeSleepController() -> (SleepController, FakeSleepManager) {
        let name = "hazel-menu-test-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        defaults.removePersistentDomain(forName: name)
        let manager = FakeSleepManager()
        return (SleepController(manager: manager, defaults: defaults), manager)
    }

    private func makeError(_ message: String) -> NSError {
        NSError(domain: "MenuViewModelTests", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
    }

    private func makeModel(
        client: FakeDaemonClient,
        power: FakePowerProvider = FakePowerProvider(),
        sleep: SleepController? = nil,
        paths: HazelPaths = HazelPaths(configDir: URL(fileURLWithPath: NSTemporaryDirectory())),
        openURL: @escaping (URL) -> Void = { _ in }
    ) -> MenuViewModel {
        let sleepController = sleep ?? makeSleepController().0
        return MenuViewModel(
            clientProvider: { client },
            daemonManager: nil,
            paths: paths,
            power: power,
            sleep: sleepController,
            openURL: openURL
        )
    }

    func testStartLoadsStatusSessionsAndPowerSource() async {
        let client = FakeDaemonClient()
        client.statusResult = .success(
            DaemonStatus(
                remoteMode: false,
                opencodeConnected: true,
                port: 4788,
                remoteURL: "https://mac.tail.ts.net"
            )
        )
        let sessions = [
            SessionSummary(id: "s1", title: "Fix bug", directory: "/tmp/proj", status: "running", updatedAt: 1700000000, lastActivity: "editing"),
            SessionSummary(id: "s2", title: "Idle one", directory: "/tmp/other", status: "idle", updatedAt: 1700000001, lastActivity: nil)
        ]
        client.sessionsResult = .success(sessions)
        let power = FakePowerProvider()
        power.current = .onBattery
        let model = makeModel(client: client, power: power)

        XCTAssertEqual(model.powerSource, .onBattery)
        XCTAssertFalse(model.remoteMode)

        await model.start()

        XCTAssertFalse(model.remoteMode)
        XCTAssertTrue(model.opencodeConnected)
        XCTAssertEqual(model.daemonPort, 4788)
        XCTAssertEqual(model.sessions, sessions)
        XCTAssertNil(model.errorMessage)
        XCTAssertFalse(model.preventSleep)
        XCTAssertEqual(client.statusCalls, 2)
        XCTAssertEqual(client.sessionsCalls, 1)

        power.simulate(.pluggedIn)
        XCTAssertEqual(model.powerSource, .pluggedIn)
    }

    func testStartLaunchesDaemonWhenNoClientIsAvailable() async {
        let client = FakeDaemonClient()
        client.statusResult = .success(
            DaemonStatus(remoteMode: false, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        let manager = FakeDaemonManager()
        var box: FakeDaemonClient?
        manager.onStart = {
            box = client
            return HazelRuntime(pid: 42, port: 4788, startedAt: 1)
        }
        let model = MenuViewModel(
            clientProvider: { box },
            daemonManager: manager,
            paths: HazelPaths(configDir: URL(fileURLWithPath: NSTemporaryDirectory())),
            power: FakePowerProvider(),
            sleep: makeSleepController().0,
            openURL: { _ in }
        )

        await model.start()

        XCTAssertEqual(manager.startCalls, 1)
        XCTAssertTrue(model.opencodeConnected)
        XCTAssertEqual(model.daemonPort, 4788)
        XCTAssertNil(model.errorMessage)
    }

    func testToggleRemoteModeSuccessUpdatesState() async {
        let client = FakeDaemonClient()
        client.statusResult = .success(
            DaemonStatus(remoteMode: false, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        let model = makeModel(client: client)
        await model.start()
        client.setRemoteModeResult = .success(true)

        await model.toggleRemoteMode()

        XCTAssertTrue(model.remoteMode)
        XCTAssertEqual(client.setRemoteModeCalls, [true])
        XCTAssertNil(model.errorMessage)
    }

    func testToggleRemoteModeFailureSetsErrorAndKeepsState() async {
        let client = FakeDaemonClient()
        client.statusResult = .success(
            DaemonStatus(remoteMode: false, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        let model = makeModel(client: client)
        await model.start()
        client.setRemoteModeResult = .failure(makeError("remote mode failed"))

        await model.toggleRemoteMode()

        XCTAssertFalse(model.remoteMode)
        XCTAssertEqual(client.setRemoteModeCalls, [true])
        XCTAssertEqual(model.errorMessage, "remote mode failed")
    }

    func testRefreshUsesNewClientAfterDaemonRestart() async {
        let first = FakeDaemonClient()
        first.statusResult = .success(
            DaemonStatus(remoteMode: false, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        let second = FakeDaemonClient()
        second.statusResult = .success(
            DaemonStatus(remoteMode: true, opencodeConnected: true, port: 5001, remoteURL: nil)
        )
        var box: FakeDaemonClient? = first
        let model = MenuViewModel(
            clientProvider: { box },
            daemonManager: nil,
            paths: HazelPaths(configDir: URL(fileURLWithPath: NSTemporaryDirectory())),
            power: FakePowerProvider(),
            sleep: makeSleepController().0,
            openURL: { _ in }
        )

        await model.start()
        XCTAssertEqual(model.daemonPort, 4788)

        box = second
        await model.refresh()

        XCTAssertEqual(model.daemonPort, 5001)
        XCTAssertTrue(model.remoteMode)
        XCTAssertEqual(first.statusCalls, 2)
        XCTAssertEqual(second.statusCalls, 1)
    }

    func testRefreshFailureKeepsExistingUIState() async {
        let client = FakeDaemonClient()
        client.statusResult = .success(
            DaemonStatus(remoteMode: true, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        let sessions = [
            SessionSummary(id: "s1", title: "Fix bug", directory: "/tmp/proj", status: "running", updatedAt: 1700000000, lastActivity: nil)
        ]
        client.sessionsResult = .success(sessions)
        let model = makeModel(client: client)
        await model.start()

        client.statusResult = .failure(makeError("daemon down"))
        await model.refresh()

        XCTAssertEqual(model.errorMessage, "daemon down")
        XCTAssertTrue(model.remoteMode)
        XCTAssertTrue(model.opencodeConnected)
        XCTAssertEqual(model.daemonPort, 4788)
        XCTAssertEqual(model.sessions, sessions)
    }

    func testPairDeviceRequiresRemoteMode() async {
        let client = FakeDaemonClient()
        client.statusResult = .success(
            DaemonStatus(remoteMode: false, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        let model = makeModel(client: client)
        await model.start()

        await model.pairDevice()

        XCTAssertEqual(model.errorMessage, "Turn on Remote Mode to pair")
        XCTAssertNil(model.pairing)
        XCTAssertEqual(client.createPairingCodeCalls, 0)
    }

    func testPairDeviceReturnsCodeAfterRemoteModeEnabled() async {
        let client = FakeDaemonClient()
        client.statusResult = .success(
            DaemonStatus(remoteMode: false, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        client.setRemoteModeResult = .success(true)
        let model = makeModel(client: client)
        await model.start()

        await model.toggleRemoteMode()
        await model.pairDevice()

        XCTAssertEqual(client.createPairingCodeCalls, 1)
        XCTAssertEqual(
            model.pairing,
            PairingCodeResponse(code: "123456", expiresAt: 999, url: "https://mac.tail.ts.net/pair?code=123456")
        )
        XCTAssertNil(model.errorMessage)
    }

    func testPairDeviceFailureClearsPairingAndSetsError() async {
        let client = FakeDaemonClient()
        client.statusResult = .success(
            DaemonStatus(remoteMode: true, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        let model = makeModel(client: client)
        await model.start()
        await model.pairDevice()
        XCTAssertNotNil(model.pairing)

        client.pairingResult = .failure(makeError("pairing failed"))
        await model.pairDevice()

        XCTAssertNil(model.pairing)
        XCTAssertEqual(model.errorMessage, "pairing failed")
    }

    func testTogglePreventSleepUsesSleepController() {
        let (sleep, manager) = makeSleepController()
        let model = makeModel(client: FakeDaemonClient(), sleep: sleep)

        XCTAssertFalse(model.preventSleep)

        model.togglePreventSleep()
        XCTAssertTrue(model.preventSleep)
        XCTAssertTrue(sleep.isEnabled)
        XCTAssertEqual(manager.begins, 1)

        model.togglePreventSleep()
        XCTAssertFalse(model.preventSleep)
        XCTAssertFalse(sleep.isEnabled)
        XCTAssertEqual(manager.ends, 1)
    }

    func testRefreshSyncsPreventSleepFromController() async {
        let (sleep, _) = makeSleepController()
        let model = makeModel(client: FakeDaemonClient(), sleep: sleep)
        sleep.setEnabled(true)

        await model.refresh()

        XCTAssertTrue(model.preventSleep)
    }

    func testOpenChatOpensLocalhostWhenRemoteModeOff() async {
        let client = FakeDaemonClient()
        client.statusResult = .success(
            DaemonStatus(remoteMode: false, opencodeConnected: true, port: 4788, remoteURL: "https://mac.tail.ts.net")
        )
        var opened: [URL] = []
        let model = makeModel(client: client, openURL: { opened.append($0) })
        await model.start()

        model.openChat()

        XCTAssertEqual(opened.map(\.absoluteString), ["http://127.0.0.1:4788/"])
    }

    func testOpenChatOpensRemoteURLWhenRemoteModeOn() async {
        let client = FakeDaemonClient()
        client.statusResult = .success(
            DaemonStatus(remoteMode: true, opencodeConnected: true, port: 4788, remoteURL: "https://mac.tail.ts.net")
        )
        var opened: [URL] = []
        let model = makeModel(client: client, openURL: { opened.append($0) })
        await model.start()

        model.openChat()

        XCTAssertEqual(opened.map(\.absoluteString), ["https://mac.tail.ts.net/"])
    }

    func testOpenChatDefaultsToLocalhostPort4788BeforeRefresh() {
        var opened: [URL] = []
        let model = makeModel(client: FakeDaemonClient(), openURL: { opened.append($0) })

        model.openChat()

        XCTAssertEqual(opened.map(\.absoluteString), ["http://127.0.0.1:4788/"])
    }

    func testRevokeDevicesClearsPairingAndReportsFailure() async {
        let client = FakeDaemonClient()
        client.statusResult = .success(
            DaemonStatus(remoteMode: true, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        let model = makeModel(client: client)
        await model.start()
        await model.pairDevice()
        XCTAssertNotNil(model.pairing)

        await model.revokeDevices()
        XCTAssertEqual(client.revokeCalls, 1)
        XCTAssertNil(model.pairing)
        XCTAssertNil(model.errorMessage)

        client.revokeError = makeError("revoke failed")
        await model.revokeDevices()
        XCTAssertEqual(model.errorMessage, "revoke failed")
    }

    func testSetRemoteModeUsesRequestedValueAndGuardsInFlight() async {
        let client = FakeDaemonClient()
        client.statusResult = .success(
            DaemonStatus(remoteMode: false, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        let gate = TestGate()
        client.setRemoteModeHandler = { enabled in
            await gate.wait()
            return enabled
        }
        let model = makeModel(client: client)
        await model.start()

        let first = Task { await model.setRemoteMode(true) }
        for _ in 0..<100 where !model.isUpdatingRemoteMode {
            await Task.yield()
        }
        XCTAssertTrue(model.isUpdatingRemoteMode)
        XCTAssertTrue(model.remoteMode)

        client.statusResult = .success(
            DaemonStatus(remoteMode: false, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        await model.refresh()
        XCTAssertTrue(model.remoteMode)

        await model.setRemoteMode(false)
        XCTAssertEqual(client.setRemoteModeCalls, [true])

        gate.open()
        await first.value
        XCTAssertTrue(model.remoteMode)
        XCTAssertFalse(model.isUpdatingRemoteMode)
        XCTAssertNil(model.errorMessage)
    }

    func testSetRemoteModeFailureRevertsToPreviousValue() async {
        let client = FakeDaemonClient()
        client.statusResult = .success(
            DaemonStatus(remoteMode: true, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        let model = makeModel(client: client)
        await model.start()
        client.setRemoteModeResult = .failure(makeError("remote toggle failed"))

        await model.setRemoteMode(false)

        XCTAssertTrue(model.remoteMode)
        XCTAssertEqual(model.errorMessage, "remote toggle failed")
        XCTAssertFalse(model.isUpdatingRemoteMode)
    }

    func testRestartDaemonRefreshesNewPortAndSessions() async {
        let first = FakeDaemonClient()
        first.statusResult = .success(
            DaemonStatus(remoteMode: false, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        first.sessionsResult = .success([
            SessionSummary(id: "s1", title: "Old", directory: "/tmp/old", status: "idle", updatedAt: 1700000000, lastActivity: nil)
        ])
        let second = FakeDaemonClient()
        second.statusResult = .success(
            DaemonStatus(remoteMode: false, opencodeConnected: true, port: 5002, remoteURL: nil)
        )
        let fresh = SessionSummary(id: "s2", title: "Fresh", directory: "/tmp/new", status: "running", updatedAt: 1700000010, lastActivity: nil)
        second.sessionsResult = .success([fresh])
        var box: FakeDaemonClient? = first
        let manager = FakeDaemonManager()
        manager.onRestart = {
            box = second
            return HazelRuntime(pid: 43, port: 5002, startedAt: 2)
        }
        let model = MenuViewModel(
            clientProvider: { box },
            daemonManager: manager,
            paths: HazelPaths(configDir: URL(fileURLWithPath: NSTemporaryDirectory())),
            power: FakePowerProvider(),
            sleep: makeSleepController().0,
            openURL: { _ in }
        )
        await model.start()
        XCTAssertEqual(model.daemonPort, 4788)

        await model.restartDaemon()

        XCTAssertEqual(manager.restartCalls, 1)
        XCTAssertEqual(model.daemonPort, 5002)
        XCTAssertEqual(model.sessions, [fresh])
        XCTAssertNil(model.errorMessage)
    }

    func testRestartDaemonFailureSetsError() async {
        let client = FakeDaemonClient()
        client.statusResult = .success(
            DaemonStatus(remoteMode: false, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        let manager = FakeDaemonManager()
        manager.restartError = makeError("daemon restart failed")
        let model = MenuViewModel(
            clientProvider: { client },
            daemonManager: manager,
            paths: HazelPaths(configDir: URL(fileURLWithPath: NSTemporaryDirectory())),
            power: FakePowerProvider(),
            sleep: makeSleepController().0,
            openURL: { _ in }
        )
        await model.start()
        let statusCallsBefore = client.statusCalls

        await model.restartDaemon()

        XCTAssertEqual(model.errorMessage, "daemon restart failed")
        XCTAssertEqual(model.daemonPort, 4788)
        XCTAssertEqual(client.statusCalls, statusCallsBefore)
    }

    func testRestartDaemonWithoutManagerSetsError() async {
        let client = FakeDaemonClient()
        client.statusResult = .success(
            DaemonStatus(remoteMode: false, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        let model = makeModel(client: client)
        await model.start()

        await model.restartDaemon()

        XCTAssertEqual(model.errorMessage, "Daemon manager unavailable")
    }

    func testClearPairingAndDismissError() async {
        let client = FakeDaemonClient()
        client.statusResult = .success(
            DaemonStatus(remoteMode: true, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        let model = makeModel(client: client)
        await model.start()
        await model.pairDevice()
        XCTAssertNotNil(model.pairing)

        model.clearPairing()
        XCTAssertNil(model.pairing)

        client.setRemoteModeResult = .failure(makeError("failed"))
        await model.toggleRemoteMode()
        XCTAssertEqual(model.errorMessage, "failed")

        model.dismissError()
        XCTAssertNil(model.errorMessage)
    }

    func testUserActionErrorSurvivesRefreshSuccess() async {
        let client = FakeDaemonClient()
        client.statusResult = .success(
            DaemonStatus(remoteMode: true, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        let model = makeModel(client: client)
        await model.start()

        client.setRemoteModeResult = .failure(makeError("remote toggle failed"))
        await model.toggleRemoteMode()
        XCTAssertEqual(model.errorMessage, "remote toggle failed")

        // A successful periodic refresh must not erase a user-action error.
        await model.refresh()
        XCTAssertEqual(model.errorMessage, "remote toggle failed")
    }

    func testRefreshErrorClearedByLaterRefreshSuccess() async {
        let client = FakeDaemonClient()
        client.statusResult = .success(
            DaemonStatus(remoteMode: false, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        let model = makeModel(client: client)
        await model.start()

        client.statusResult = .failure(makeError("daemon down"))
        await model.refresh()
        XCTAssertEqual(model.errorMessage, "daemon down")

        client.statusResult = .success(
            DaemonStatus(remoteMode: false, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        await model.refresh()
        XCTAssertNil(model.errorMessage)
    }

    func testOpenChatFallsBackWhenRemoteURLMissingOrEmpty() async {
        let client = FakeDaemonClient()
        var opened: [URL] = []
        let model = makeModel(client: client, openURL: { opened.append($0) })

        client.statusResult = .success(
            DaemonStatus(remoteMode: true, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        await model.start()
        model.openChat()
        XCTAssertEqual(opened.map(\.absoluteString), ["http://127.0.0.1:4788/"])

        opened.removeAll()
        client.statusResult = .success(
            DaemonStatus(remoteMode: true, opencodeConnected: true, port: 4788, remoteURL: "")
        )
        await model.refresh()
        model.openChat()
        XCTAssertEqual(opened.map(\.absoluteString), ["http://127.0.0.1:4788/"])
    }

    func testSetRemoteModeOffClearsPairing() async {
        let client = FakeDaemonClient()
        client.statusResult = .success(
            DaemonStatus(remoteMode: true, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        client.setRemoteModeResult = .success(false)
        let model = makeModel(client: client)
        await model.start()
        await model.pairDevice()
        XCTAssertNotNil(model.pairing)

        await model.setRemoteMode(false)

        XCTAssertNil(model.pairing)
        XCTAssertFalse(model.remoteMode)
    }

    func testRefreshClearsPairingWhenRemoteModeTurnsOff() async {
        let client = FakeDaemonClient()
        client.statusResult = .success(
            DaemonStatus(remoteMode: true, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        let model = makeModel(client: client)
        await model.start()
        await model.pairDevice()
        XCTAssertNotNil(model.pairing)

        client.statusResult = .success(
            DaemonStatus(remoteMode: false, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        await model.refresh()

        XCTAssertNil(model.pairing)
        XCTAssertFalse(model.remoteMode)
    }

    func testSetRemoteModeRefreshesStatusFields() async {
        let client = FakeDaemonClient()
        client.statusResult = .success(
            DaemonStatus(remoteMode: false, opencodeConnected: false, port: 4788, remoteURL: nil)
        )
        client.setRemoteModeResult = .success(true)
        let model = makeModel(client: client)
        await model.start()
        XCTAssertFalse(model.opencodeConnected)

        client.statusResult = .success(
            DaemonStatus(remoteMode: true, opencodeConnected: true, port: 4788, remoteURL: "https://mac.tail.ts.net")
        )
        await model.setRemoteMode(true)

        XCTAssertTrue(model.remoteMode)
        XCTAssertTrue(model.opencodeConnected)
        XCTAssertEqual(model.daemonPort, 4788)
    }

    func testRestartDaemonClearsPairing() async {
        let client = FakeDaemonClient()
        client.statusResult = .success(
            DaemonStatus(remoteMode: true, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        let manager = FakeDaemonManager()
        let model = MenuViewModel(
            clientProvider: { client },
            daemonManager: manager,
            paths: HazelPaths(configDir: URL(fileURLWithPath: NSTemporaryDirectory())),
            power: FakePowerProvider(),
            sleep: makeSleepController().0,
            openURL: { _ in }
        )
        await model.start()
        await model.pairDevice()
        XCTAssertNotNil(model.pairing)

        await model.restartDaemon()

        XCTAssertNil(model.pairing)
        XCTAssertEqual(manager.restartCalls, 1)
    }

    func testStartFallsBackToLaunchWhenHealthCheckFails() async {
        let staleClient = FakeDaemonClient()
        staleClient.statusResult = .failure(makeError("connection refused"))
        let freshClient = FakeDaemonClient()
        freshClient.statusResult = .success(
            DaemonStatus(remoteMode: false, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        let manager = FakeDaemonManager()
        var box: FakeDaemonClient? = staleClient
        manager.onStart = {
            box = freshClient
            return HazelRuntime(pid: 42, port: 4788, startedAt: 1)
        }
        let model = MenuViewModel(
            clientProvider: { box },
            daemonManager: manager,
            paths: HazelPaths(configDir: URL(fileURLWithPath: NSTemporaryDirectory())),
            power: FakePowerProvider(),
            sleep: makeSleepController().0,
            openURL: { _ in }
        )

        await model.start()

        XCTAssertEqual(manager.startCalls, 1)
        XCTAssertTrue(model.opencodeConnected)
        XCTAssertEqual(model.daemonPort, 4788)
        XCTAssertNil(model.errorMessage)
    }

    func testSetRemoteModeRefreshErrorClearedByLaterRefresh() async {
        let client = FakeDaemonClient()
        client.statusResult = .success(
            DaemonStatus(remoteMode: false, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        client.setRemoteModeResult = .success(true)
        let model = makeModel(client: client)
        await model.start()

        // Post-toggle status/sessions refresh fails: should be refresh-origin.
        client.statusResult = .failure(makeError("daemon down"))
        await model.setRemoteMode(true)
        XCTAssertEqual(model.errorMessage, "daemon down")

        // A later successful refresh clears the refresh-origin error.
        client.statusResult = .success(
            DaemonStatus(remoteMode: true, opencodeConnected: true, port: 4788, remoteURL: nil)
        )
        await model.refresh()
        XCTAssertNil(model.errorMessage)
    }
}
