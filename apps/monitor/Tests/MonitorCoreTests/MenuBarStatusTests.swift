import XCTest
@testable import MonitorCore

final class MenuBarStatusTests: XCTestCase {
    func testIconMapsThreeWayPowerSource() {
        XCTAssertEqual(MenuBarStatus.icon(for: .pluggedIn), "bolt.fill")
        XCTAssertEqual(MenuBarStatus.icon(for: .onBattery), "battery.75")
        XCTAssertEqual(MenuBarStatus.icon(for: .unknown), "questionmark.circle")
    }

    func testSessionSummaryNilWhenEmpty() {
        XCTAssertNil(MenuBarStatus.sessionSummary([]))
    }

    func testSessionSummaryCountsActiveAndNeedsPermission() {
        let sessions = [
            SessionSummary(id: "a", title: "A", directory: "/a", status: "running", updatedAt: 1, lastActivity: nil),
            SessionSummary(id: "b", title: "B", directory: "/b", status: "running", updatedAt: 1, lastActivity: nil),
            SessionSummary(id: "c", title: "C", directory: "/c", status: "idle", updatedAt: 1, lastActivity: nil),
            SessionSummary(id: "d", title: "D", directory: "/d", status: "needs_permission", updatedAt: 1, lastActivity: nil)
        ]
        XCTAssertEqual(MenuBarStatus.sessionSummary(sessions), "2/4 · 1 needs-permission")
    }

    func testSessionSummaryWithoutPermissionShowsActiveTotal() {
        let sessions = [
            SessionSummary(id: "a", title: "A", directory: "/a", status: "running", updatedAt: 1, lastActivity: nil),
            SessionSummary(id: "c", title: "C", directory: "/c", status: "idle", updatedAt: 1, lastActivity: nil)
        ]
        XCTAssertEqual(MenuBarStatus.sessionSummary(sessions), "1/2 active")
    }
}
