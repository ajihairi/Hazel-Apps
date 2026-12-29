import XCTest
@testable import MonitorCore

final class FakeChild: ChildProcess, @unchecked Sendable {
    let pid: Int32
    var running = true
    var terminated = false
    var waited = false
    var isRunning: Bool { running }
    func terminate() { terminated = true; running = false }
    func waitUntilExit() { waited = true }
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
        onLaunch?(child.pid, paths.runtimeFile)
        return child
    }
}

final class PidRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var pids: [Int] = []
    func append(_ pid: Int) { lock.withLock { pids.append(pid) } }
    var recorded: [Int] { lock.withLock { pids } }
}

final class DaemonProcessManagerTests: XCTestCase {
    private func makeTempConfigDir() throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("hazel-daemon-tests-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        addTeardownBlock {
            try? FileManager.default.removeItem(at: dir)
        }
        return dir
    }

    private func writeRuntime(_ runtime: HazelRuntime, to url: URL) {
        try? JSONEncoder().encode(runtime).write(to: url, options: .atomic)
    }

    func testStartWaitsForRuntimeAndRestartReplacesChild() async throws {
        let dir = try makeTempConfigDir()
        let paths = HazelPaths(configDir: dir)
        let launcher = FakeLauncher()
        launcher.paths = paths
        launcher.onLaunch = { pid, runtimeFile in
            DispatchQueue.global().asyncAfter(deadline: .now() + 0.05) {
                let runtime = HazelRuntime(pid: Int(pid), port: 4788 + Int(pid) - 1000, startedAt: 1)
                try? JSONEncoder().encode(runtime).write(to: runtimeFile, options: .atomic)
            }
        }
        let manager = DaemonProcessManager(
            paths: paths,
            entryPath: "/tmp/index.ts",
            launcher: launcher,
            runtimePollInterval: 0.01,
            runtimeTimeout: 1.0,
            restartDelay: 0.01
        )

        let runtime = try await manager.start()
        XCTAssertEqual(runtime, HazelRuntime(pid: 1000, port: 4788, startedAt: 1))
        XCTAssertEqual(launcher.launched.count, 1)
        XCTAssertEqual(launcher.launched[0].0, "/tmp/index.ts")
        XCTAssertEqual(launcher.launched[0].1["HAZEL_CONFIG_DIR"], dir.path)
        XCTAssertNotNil(launcher.launched[0].1["HAZEL_DATA_DIR"])
        XCTAssertEqual(launcher.launched[0].1["HAZEL_PORT"], "4788")
        XCTAssertEqual(manager.currentRuntime(), runtime)

        let again = try await manager.start()
        XCTAssertEqual(again, runtime)
        XCTAssertEqual(launcher.launched.count, 1)

        let restarted = try await manager.restart()
        XCTAssertEqual(restarted.pid, 1001)
        XCTAssertEqual(restarted.port, 4789)
        XCTAssertEqual(launcher.children.count, 2)
        XCTAssertTrue(launcher.children[0].terminated)
        XCTAssertTrue(launcher.children[0].waited)
        XCTAssertTrue(launcher.children[1].running)
        XCTAssertEqual(manager.currentRuntime(), restarted)

        manager.stop()
        XCTAssertTrue(launcher.children[1].terminated)
        XCTAssertTrue(launcher.children[1].waited)
    }

    func testStartTimesOutWhenRuntimeNeverAppears() async throws {
        let dir = try makeTempConfigDir()
        let paths = HazelPaths(configDir: dir)
        let launcher = FakeLauncher()
        launcher.paths = paths
        let manager = DaemonProcessManager(
            paths: paths,
            entryPath: "/tmp/index.ts",
            launcher: launcher,
            runtimePollInterval: 0.01,
            runtimeTimeout: 0.15
        )

        do {
            _ = try await manager.start()
            XCTFail("expected timeout")
        } catch {
            XCTAssertEqual(error as? DaemonProcessError, .runtimeTimeout)
        }
        XCTAssertEqual(launcher.children.count, 1)
        XCTAssertTrue(launcher.children[0].terminated)
        manager.stop()
    }

    func testStaleRuntimeFileRemovedBeforeLaunch() async throws {
        let dir = try makeTempConfigDir()
        let paths = HazelPaths(configDir: dir)
        try JSONEncoder().encode(HazelRuntime(pid: 999, port: 4000, startedAt: 1))
            .write(to: paths.runtimeFile)
        let launcher = FakeLauncher()
        launcher.paths = paths
        var staleExistedAtLaunch = true
        launcher.onLaunch = { pid, runtimeFile in
            staleExistedAtLaunch = FileManager.default.fileExists(atPath: runtimeFile.path)
            let runtime = HazelRuntime(pid: Int(pid), port: 4788, startedAt: 2)
            try? JSONEncoder().encode(runtime).write(to: runtimeFile, options: .atomic)
        }
        let manager = DaemonProcessManager(
            paths: paths,
            entryPath: "/tmp/index.ts",
            launcher: launcher,
            runtimePollInterval: 0.01,
            runtimeTimeout: 1.0
        )

        let runtime = try await manager.start()
        XCTAssertFalse(staleExistedAtLaunch)
        XCTAssertEqual(runtime.pid, 1000)
        manager.stop()
    }

    func testCurrentRuntimeReadsWithoutChild() throws {
        let dir = try makeTempConfigDir()
        let paths = HazelPaths(configDir: dir)
        let launcher = FakeLauncher()
        launcher.paths = paths
        let manager = DaemonProcessManager(paths: paths, entryPath: "/tmp/index.ts", launcher: launcher)

        XCTAssertNil(manager.currentRuntime())
        let external = HazelRuntime(pid: 555, port: 4788, startedAt: 3)
        writeRuntime(external, to: paths.runtimeFile)
        XCTAssertEqual(manager.currentRuntime(), external)
    }

    func testBackoffDelaySequence() {
        let delays = (0...6).map { DaemonProcessManager.backoffDelay(attempt: $0) }
        XCTAssertEqual(delays, [1, 2, 4, 8, 16, 30, 30])
        XCTAssertEqual(DaemonProcessManager.backoffDelay(attempt: -2), 1)
        XCTAssertEqual(
            (0...3).map { DaemonProcessManager.backoffDelay(attempt: $0, base: 0.5, max: 2) },
            [0.5, 1, 2, 2]
        )
    }

    func testIsRunningRejectsUnverifiedRuntimePID() throws {
        let dir = try makeTempConfigDir()
        let paths = HazelPaths(configDir: dir)
        let launcher = FakeLauncher(); launcher.paths = paths
        let manager = DaemonProcessManager(
            paths: paths, entryPath: "/tmp/index.ts", launcher: launcher,
            isDaemonProcessRunning: { _ in false }
        )
        writeRuntime(HazelRuntime(pid: 555, port: 4788, startedAt: 1), to: paths.runtimeFile)
        XCTAssertFalse(manager.isRunning)
    }

    func testIsRunningAcceptsVerifiedRuntimePID() throws {
        let dir = try makeTempConfigDir()
        let paths = HazelPaths(configDir: dir)
        let launcher = FakeLauncher(); launcher.paths = paths
        let manager = DaemonProcessManager(
            paths: paths, entryPath: "/tmp/index.ts", launcher: launcher,
            isDaemonProcessRunning: { $0 == 555 }
        )
        writeRuntime(HazelRuntime(pid: 555, port: 4788, startedAt: 1), to: paths.runtimeFile)
        XCTAssertTrue(manager.isRunning)
    }

    func testStopSignalsVerifiedExternalDaemonWhenNoChild() throws {
        let dir = try makeTempConfigDir()
        let paths = HazelPaths(configDir: dir)
        let launcher = FakeLauncher(); launcher.paths = paths
        let recorder = PidRecorder()
        let manager = DaemonProcessManager(
            paths: paths, entryPath: "/tmp/index.ts", launcher: launcher,
            isDaemonProcessRunning: { $0 == 777 },
            signalExternalProcess: { recorder.append($0) }
        )
        writeRuntime(HazelRuntime(pid: 777, port: 4788, startedAt: 1), to: paths.runtimeFile)

        manager.stop()

        XCTAssertEqual(recorder.recorded, [777])
        XCTAssertFalse(FileManager.default.fileExists(atPath: paths.runtimeFile.path))
    }

    func testRestartStopsVerifiedExternalDaemonBeforeRelaunch() async throws {
        let dir = try makeTempConfigDir()
        let paths = HazelPaths(configDir: dir)
        let launcher = FakeLauncher(); launcher.paths = paths
        launcher.onLaunch = { pid, runtimeFile in
            let runtime = HazelRuntime(pid: Int(pid), port: 4788, startedAt: 1)
            try? JSONEncoder().encode(runtime).write(to: runtimeFile, options: .atomic)
        }
        let recorder = PidRecorder()
        let manager = DaemonProcessManager(
            paths: paths, entryPath: "/tmp/index.ts", launcher: launcher,
            restartDelay: 0.01,
            isDaemonProcessRunning: { $0 == 777 },
            signalExternalProcess: { recorder.append($0) }
        )
        writeRuntime(HazelRuntime(pid: 777, port: 4788, startedAt: 1), to: paths.runtimeFile)

        let restarted = try await manager.restart()

        XCTAssertEqual(recorder.recorded, [777])
        XCTAssertEqual(restarted.pid, 1000)
        XCTAssertEqual(launcher.launched.count, 1)
    }

    func testStartThrowsExitedEarlyWhenChildDies() async throws {
        let dir = try makeTempConfigDir()
        let paths = HazelPaths(configDir: dir)
        let launcher = FakeLauncher(); launcher.paths = paths
        launcher.onLaunch = { _, _ in launcher.children.last?.running = false }
        let manager = DaemonProcessManager(
            paths: paths, entryPath: "/tmp/index.ts", launcher: launcher,
            runtimePollInterval: 0.01, runtimeTimeout: 1.0
        )

        do {
            _ = try await manager.start()
            XCTFail("expected exitedEarly")
        } catch {
            XCTAssertEqual(error as? DaemonProcessError, .exitedEarly)
        }
        XCTAssertTrue(launcher.children[0].terminated)
        XCTAssertTrue(launcher.children[0].waited)
    }

    func testProcessLauncherAugmentedPathPrependsBunAndHomebrew() {
        let home = NSHomeDirectory()
        let augmented = ProcessLauncher.augmentedPath("/usr/bin:/bin:/usr/sbin:/sbin")
        let parts = augmented.split(separator: ":").map(String.init)
        XCTAssertEqual(parts[0], "\(home)/.bun/bin")
        XCTAssertEqual(parts[1], "/opt/homebrew/bin")
        XCTAssertEqual(parts[2], "/usr/local/bin")
        XCTAssertTrue(augmented.hasSuffix("/usr/sbin:/sbin"))
    }

    func testProcessLauncherAugmentedPathDedupes() {
        let augmented = ProcessLauncher.augmentedPath("/usr/local/bin:/bin")
        let count = augmented.split(separator: ":").filter { $0 == "/usr/local/bin" }.count
        XCTAssertEqual(count, 1)
    }
}
