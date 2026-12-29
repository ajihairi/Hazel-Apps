import Combine
import Foundation

public protocol SleepActivityManaging: AnyObject {
    func beginActivity() -> any NSObjectProtocol
    func endActivity(_ token: any NSObjectProtocol)
}

public final class SystemSleepActivityManager: SleepActivityManaging {
    public init() {}

    public func beginActivity() -> any NSObjectProtocol {
        ProcessInfo.processInfo.beginActivity(
            options: [.idleSystemSleepDisabled],
            reason: "Hazel Remote Mode"
        )
    }

    public func endActivity(_ token: any NSObjectProtocol) {
        ProcessInfo.processInfo.endActivity(token)
    }
}

public final class SleepController: ObservableObject {
    @Published public private(set) var isEnabled: Bool
    private let manager: any SleepActivityManaging
    private let defaults: UserDefaults
    private let key: String
    private var activityToken: (any NSObjectProtocol)?

    public init(manager: any SleepActivityManaging, defaults: UserDefaults, key: String = "preventSleep") {
        self.manager = manager
        self.defaults = defaults
        self.key = key
        let saved = defaults.bool(forKey: key)
        self.isEnabled = saved
        if saved {
            self.activityToken = manager.beginActivity()
        }
    }

    public func setEnabled(_ enabled: Bool) {
        guard enabled != isEnabled else { return }
        isEnabled = enabled
        defaults.set(enabled, forKey: key)
        if enabled {
            activityToken = manager.beginActivity()
        } else if let token = activityToken {
            manager.endActivity(token)
            activityToken = nil
        }
    }

    public func release() {
        guard let token = activityToken else { return }
        manager.endActivity(token)
        activityToken = nil
        isEnabled = false
    }

    deinit {
        if let token = activityToken {
            manager.endActivity(token)
        }
    }
}
