import XCTest
@testable import MonitorCore

private struct SupervisorStop: Error {}

private final class SupervisorDaemonManager: DaemonManaging, @unchecked Sendable {
    private let lock = NSLock()
    private var running: Bool
    private var _restartCalls = 0
    var onRestart: (() -> Void)?

    init(running: Bool) {
        self.running = running
    }

    var isRunning: Bool {
        lock.withLock { running }
    }

    var restartCalls: Int {
        lock.withLock { _restartCalls }
    }

    func setRunning(_ value: Bool) {
        lock.withLock { running = value }
    }

    func start() async throws -> HazelRuntime {
        HazelRuntime(pid: 1, port: 4788, startedAt: 1)
    }

    func restart() async throws -> HazelRuntime {
        lock.withLock { _restartCalls += 1 }
        onRestart?()
        return HazelRuntime(pid: 2, port: 4788, startedAt: 2)
    }

    func stop() {}

    func currentRuntime() -> HazelRuntime? { nil }
}

private final class SupervisorProbe: @unchecked Sendable {
    private let lock = NSLock()
    private var current = Date(timeIntervalSince1970: 0)
    private var recorded: [TimeInterval] = []
    private var count = 0
    let sleepLimit: Int
    var onSleep: ((Int) -> Void)?

    init(sleepLimit: Int) {
        self.sleepLimit = sleepLimit
    }

    func now() -> Date {
        lock.withLock { current }
    }

    func sleep(_ delay: TimeInterval) throws {
        let call: Int = lock.withLock {
            recorded.append(delay)
            current = current.addingTimeInterval(delay)
            count += 1
            return count
        }
        onSleep?(call)
        if call >= sleepLimit {
            throw SupervisorStop()
        }
    }

    var delays: [TimeInterval] {
        lock.withLock { recorded }
    }
}

final class DaemonSupervisorTests: XCTestCase {
    func testRestartsDaemonWithBaseBackoffOnUnexpectedExit() async {
        let manager = SupervisorDaemonManager(running: false)
        manager.onRestart = { manager.setRunning(true) }
        let probe = SupervisorProbe(sleepLimit: 2)
        let supervisor = DaemonSupervisor(
            manager: manager,
            pollInterval: 0.5,
            stableRunDuration: 10,
            baseDelay: 1,
            maxDelay: 30,
            sleep: { try probe.sleep($0) },
            now: { probe.now() }
        )

        await supervisor.run()

        XCTAssertEqual(probe.delays, [1, 0.5])
        XCTAssertEqual(manager.restartCalls, 1)
        XCTAssertTrue(manager.isRunning)
    }

    func testBackoffEscalatesAndCapsWhileRestartsFail() async {
        let manager = SupervisorDaemonManager(running: false)
        let probe = SupervisorProbe(sleepLimit: 5)
        let supervisor = DaemonSupervisor(
            manager: manager,
            pollInterval: 0.5,
            stableRunDuration: 10,
            baseDelay: 1,
            maxDelay: 4,
            sleep: { try probe.sleep($0) },
            now: { probe.now() }
        )

        await supervisor.run()

        XCTAssertEqual(probe.delays, [1, 2, 4, 4, 4])
        XCTAssertEqual(manager.restartCalls, 4)
        XCTAssertFalse(manager.isRunning)
    }

    func testResetsBackoffAfterStableRun() async {
        let manager = SupervisorDaemonManager(running: false)
        manager.onRestart = { manager.setRunning(true) }
        let probe = SupervisorProbe(sleepLimit: 6)
        probe.onSleep = { call in
            if call == 5 {
                manager.setRunning(false)
            }
        }
        let supervisor = DaemonSupervisor(
            manager: manager,
            pollInterval: 0.5,
            stableRunDuration: 1.5,
            baseDelay: 1,
            maxDelay: 30,
            sleep: { try probe.sleep($0) },
            now: { probe.now() }
        )

        await supervisor.run()

        XCTAssertEqual(probe.delays, [1, 0.5, 0.5, 0.5, 0.5, 1])
        XCTAssertEqual(manager.restartCalls, 1)
    }

    func testStopsWithoutRestartWhenSleepIsCancelled() async {
        let manager = SupervisorDaemonManager(running: true)
        let supervisor = DaemonSupervisor(
            manager: manager,
            pollInterval: 1,
            sleep: { _ in throw CancellationError() },
            now: { Date(timeIntervalSince1970: 0) }
        )

        await supervisor.run()

        XCTAssertEqual(manager.restartCalls, 0)
    }
}
