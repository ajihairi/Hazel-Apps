import Foundation

public final class DaemonSupervisor: Sendable {
    private let manager: any DaemonManaging
    private let pollInterval: TimeInterval
    private let stableRunDuration: TimeInterval
    private let baseDelay: TimeInterval
    private let maxDelay: TimeInterval
    private let sleep: @Sendable (TimeInterval) async throws -> Void
    private let now: @Sendable () -> Date

    public init(
        manager: any DaemonManaging,
        pollInterval: TimeInterval = 1.0,
        stableRunDuration: TimeInterval = 60.0,
        baseDelay: TimeInterval = 1.0,
        maxDelay: TimeInterval = 30.0,
        sleep: @escaping @Sendable (TimeInterval) async throws -> Void = { delay in
            try await Task.sleep(nanoseconds: UInt64(Swift.max(0, delay) * 1_000_000_000))
        },
        now: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.manager = manager
        self.pollInterval = pollInterval
        self.stableRunDuration = stableRunDuration
        self.baseDelay = baseDelay
        self.maxDelay = maxDelay
        self.sleep = sleep
        self.now = now
    }

    public func run() async {
        var attempt = 0
        var runningSince: Date?

        while !Task.isCancelled {
            if manager.isRunning {
                if runningSince == nil {
                    runningSince = now()
                }
                if let started = runningSince, now().timeIntervalSince(started) >= stableRunDuration {
                    attempt = 0
                    runningSince = now()
                }
                do {
                    try await sleep(pollInterval)
                } catch {
                    return
                }
                continue
            }

            runningSince = nil
            let delay = DaemonProcessManager.backoffDelay(attempt: attempt, base: baseDelay, max: maxDelay)
            do {
                try await sleep(delay)
            } catch {
                return
            }
            if Task.isCancelled { return }
            do {
                _ = try await manager.restart()
            } catch {
                // Leave attempt incremented so the next retry backs off further.
            }
            attempt += 1
        }
    }
}
