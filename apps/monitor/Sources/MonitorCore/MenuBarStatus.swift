import Foundation

/// Pure helpers for the menu bar label so the presentation logic stays testable
/// outside the SwiftUI app target.
public enum MenuBarStatus: Sendable {
    public static func icon(for source: PowerSource) -> String {
        switch source {
        case .pluggedIn: return "bolt.fill"
        case .onBattery: return "battery.75"
        case .unknown: return "questionmark.circle"
        }
    }

    /// Compact session summary (e.g. "2/3 · 1 needs-permission"), or nil when empty.
    public static func sessionSummary(_ sessions: [SessionSummary]) -> String? {
        guard !sessions.isEmpty else { return nil }
        let total = sessions.count
        let active = sessions.filter { $0.status == "running" }.count
        let needsPermission = sessions.filter { $0.status == "needs_permission" }.count
        if needsPermission > 0 {
            return "\(active)/\(total) · \(needsPermission) needs-permission"
        }
        return "\(active)/\(total) active"
    }
}
