import Foundation

public enum DaemonProcessError: Error, Equatable, Sendable {
    case runtimeTimeout
}

public protocol ChildProcess: Sendable {
    var pid: Int32 { get }
    var isRunning: Bool { get }
    func terminate()
    func waitUntilExit()
}

public protocol DaemonLaunching: Sendable {
    func launch(entryPath: String, environment: [String: String]) throws -> any ChildProcess
}

public struct ProcessLauncher: DaemonLaunching {
    public init() {}

    public func launch(entryPath: String, environment: [String: String]) throws -> any ChildProcess {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/zsh")
        process.arguments = ["-lc", "exec bun run \"$0\"", entryPath]
        var env = ProcessInfo.processInfo.environment
        for (key, value) in environment {
            env[key] = value
        }
        process.environment = env
        try process.run()
        return ProcessChild(process: process)
    }
}

private final class ProcessChild: ChildProcess, @unchecked Sendable {
    private let process: Process

    init(process: Process) {
        self.process = process
    }

    var pid: Int32 { process.processIdentifier }
    var isRunning: Bool { process.isRunning }
    func terminate() { process.terminate() }
    func waitUntilExit() { process.waitUntilExit() }
}

public protocol DaemonManaging: Sendable {
    var isRunning: Bool { get }
    func start() async throws -> HazelRuntime
    func restart() async throws -> HazelRuntime
    func stop()
    func currentRuntime() -> HazelRuntime?
}

private actor OperationLock {
    private var locked = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func withLock<T: Sendable>(_ body: @Sendable () async throws -> T) async rethrows -> T {
        if locked {
            await withCheckedContinuation { waiters.append($0) }
        } else {
            locked = true
        }
        defer { release() }
        return try await body()
    }

    private func release() {
        if waiters.isEmpty {
            locked = false
        } else {
            waiters.removeFirst().resume()
        }
    }
}

public final class DaemonProcessManager: DaemonManaging, @unchecked Sendable {
    private let paths: HazelPaths
    private let entryPath: String
    private let launcher: any DaemonLaunching
    private let runtimePollInterval: TimeInterval
    private let runtimeTimeout: TimeInterval
    private let restartDelay: TimeInterval

    private let stateLock = NSLock()
    private var child: (any ChildProcess)?
    private let operations = OperationLock()

    public init(
        paths: HazelPaths,
        entryPath: String,
        launcher: any DaemonLaunching = ProcessLauncher(),
        runtimePollInterval: TimeInterval = 0.05,
        runtimeTimeout: TimeInterval = 10.0,
        restartDelay: TimeInterval = 1.0
    ) {
        self.paths = paths
        self.entryPath = entryPath
        self.launcher = launcher
        self.runtimePollInterval = runtimePollInterval
        self.runtimeTimeout = runtimeTimeout
        self.restartDelay = restartDelay
    }

    deinit {
        stateLock.withLock { child }?.terminate()
    }

    public static func backoffDelay(attempt: Int, base: TimeInterval = 1.0, max: TimeInterval = 30.0) -> TimeInterval {
        Swift.min(max, base * pow(2, Double(Swift.max(0, attempt))))
    }

    public func start() async throws -> HazelRuntime {
        try await operations.withLock {
            try await self.startLocked()
        }
    }

    public func restart() async throws -> HazelRuntime {
        try await operations.withLock {
            self.stopChildAndWait()
            try await Task.sleep(nanoseconds: Self.nanoseconds(self.restartDelay))
            return try await self.startLocked()
        }
    }

    public func stop() {
        stopChildAndWait()
    }

    public func currentRuntime() -> HazelRuntime? {
        try? paths.readRuntime()
    }

    public var isRunning: Bool {
        if let child = stateLock.withLock({ child }), child.isRunning {
            return true
        }
        if let runtime = try? paths.readRuntime(), processIsAlive(pid: runtime.pid) {
            return true
        }
        return false
    }

    private func startLocked() async throws -> HazelRuntime {
        let existing = stateLock.withLock { child }
        if let existing, existing.isRunning,
           let runtime = try? paths.readRuntime(), runtime.pid == Int(existing.pid) {
            return runtime
        }
        if let existing {
            existing.terminate()
            existing.waitUntilExit()
            stateLock.withLock { child = nil }
        }

        try? FileManager.default.removeItem(at: paths.runtimeFile)

        let environment = [
            "HAZEL_CONFIG_DIR": paths.configDir.path,
            "HAZEL_DATA_DIR": URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent(".local/share/hazel").path,
            "HAZEL_PORT": "4788",
        ]
        let launched = try launcher.launch(entryPath: entryPath, environment: environment)
        stateLock.withLock { child = launched }

        let deadline = Date().addingTimeInterval(runtimeTimeout)
        while true {
            if let runtime = try? paths.readRuntime(), runtime.pid == Int(launched.pid) {
                return runtime
            }
            if Date() >= deadline {
                launched.terminate()
                launched.waitUntilExit()
                stateLock.withLock { child = nil }
                throw DaemonProcessError.runtimeTimeout
            }
            try await Task.sleep(nanoseconds: Self.nanoseconds(runtimePollInterval))
        }
    }

    private func stopChildAndWait() {
        let current = stateLock.withLock { () -> (any ChildProcess)? in
            let current = child
            child = nil
            return current
        }
        guard let current else { return }
        current.terminate()
        current.waitUntilExit()
    }

    private static func nanoseconds(_ interval: TimeInterval) -> UInt64 {
        UInt64(Swift.max(0, interval) * 1_000_000_000)
    }
}
