import Darwin
import Foundation

public enum DaemonProcessError: Error, Equatable, Sendable, LocalizedError {
    case runtimeTimeout
    case exitedEarly

    public var errorDescription: String? {
        switch self {
        case .runtimeTimeout: return "Timed out waiting for the Hazel daemon to start"
        case .exitedEarly: return "The Hazel daemon exited before it could start"
        }
    }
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
        env["PATH"] = Self.augmentedPath(env["PATH"])
        process.environment = env
        try process.run()
        return ProcessChild(process: process)
    }

    /// Prepends Bun and Homebrew lookup paths so `bun` resolves even under the
    /// minimal launchd PATH inherited when the .app is opened via `open`/Finder.
    static func augmentedPath(_ current: String?) -> String {
        var seen = Set<String>()
        var parts: [String] = []
        func append(_ part: String) {
            let trimmed = part.trimmingCharacters(in: .whitespaces)
            guard !trimmed.isEmpty, !seen.contains(trimmed) else { return }
            seen.insert(trimmed)
            parts.append(trimmed)
        }
        let home = NSHomeDirectory()
        append("\(home)/.bun/bin")
        append("/opt/homebrew/bin")
        append("/usr/local/bin")
        for part in current?.split(separator: ":") ?? [] {
            append(String(part))
        }
        return parts.joined(separator: ":")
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
    private let isDaemonProcessRunning: @Sendable (Int) -> Bool
    private let signalExternalProcess: @Sendable (Int) -> Void

    private let stateLock = NSLock()
    private var child: (any ChildProcess)?
    private let operations = OperationLock()

    public init(
        paths: HazelPaths,
        entryPath: String,
        launcher: any DaemonLaunching = ProcessLauncher(),
        runtimePollInterval: TimeInterval = 0.05,
        runtimeTimeout: TimeInterval = 10.0,
        restartDelay: TimeInterval = 1.0,
        isDaemonProcessRunning: @escaping @Sendable (Int) -> Bool = { processIsHazelDaemon(pid: $0) },
        signalExternalProcess: @escaping @Sendable (Int) -> Void = { pid in _ = kill(pid_t(pid), SIGTERM) }
    ) {
        self.paths = paths
        self.entryPath = entryPath
        self.launcher = launcher
        self.runtimePollInterval = runtimePollInterval
        self.runtimeTimeout = runtimeTimeout
        self.restartDelay = restartDelay
        self.isDaemonProcessRunning = isDaemonProcessRunning
        self.signalExternalProcess = signalExternalProcess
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
        // Only trust an external runtime.json PID when its process is verified as
        // the Hazel daemon (not a recycled PID from an unrelated process).
        if let runtime = try? paths.readRuntime(), isDaemonProcessRunning(runtime.pid) {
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
            terminateChild(existing)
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
            if !launched.isRunning {
                terminateChild(launched)
                stateLock.withLock { child = nil }
                throw DaemonProcessError.exitedEarly
            }
            if Date() >= deadline {
                terminateChild(launched)
                stateLock.withLock { child = nil }
                throw DaemonProcessError.runtimeTimeout
            }
            do {
                try await Task.sleep(nanoseconds: Self.nanoseconds(runtimePollInterval))
            } catch {
                terminateChild(launched)
                stateLock.withLock { child = nil }
                throw error
            }
        }
    }

    /// Terminates a child with a bounded grace period, escalating to SIGKILL, so
    /// an uncooperative process cannot wedge Quit/restart in an unbounded wait.
    private func terminateChild(_ process: any ChildProcess) {
        let pid = process.pid
        process.terminate()
        let deadline = Date().addingTimeInterval(2.0)
        while process.isRunning {
            if Date() >= deadline {
                _ = kill(pid, SIGKILL)
                break
            }
            Thread.sleep(forTimeInterval: 0.05)
        }
        process.waitUntilExit()
    }

    private func stopChildAndWait() {
        let current = stateLock.withLock { () -> (any ChildProcess)? in
            let current = child
            child = nil
            return current
        }
        if let current {
            terminateChild(current)
            try? FileManager.default.removeItem(at: paths.runtimeFile)
            return
        }
        // Attached daemon: no child process, but runtime.json may reference a
        // verified running Hazel daemon. Stop it before relaunching so a second
        // daemon cannot collide on HAZEL_PORT, and so Quit stops an adopted daemon.
        guard let runtime = try? paths.readRuntime(), isDaemonProcessRunning(runtime.pid) else { return }
        signalExternalProcess(runtime.pid)
        waitForExternalExit(pid: runtime.pid)
        try? FileManager.default.removeItem(at: paths.runtimeFile)
    }

    private func waitForExternalExit(pid: Int) {
        let deadline = Date().addingTimeInterval(2.0)
        while processIsAlive(pid: pid) {
            if Date() >= deadline {
                _ = kill(pid_t(pid), SIGKILL)
                return
            }
            Thread.sleep(forTimeInterval: 0.05)
        }
    }

    private static func nanoseconds(_ interval: TimeInterval) -> UInt64 {
        UInt64(Swift.max(0, interval) * 1_000_000_000)
    }
}
