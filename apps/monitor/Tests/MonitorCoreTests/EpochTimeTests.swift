import XCTest
@testable import MonitorCore

final class EpochTimeTests: XCTestCase {
    func testConvertsMillisecondsAndSessionUpdatedDate() {
        let date = EpochTime.date(milliseconds: 1_700_000_000_000)
        XCTAssertEqual(date.timeIntervalSince1970, 1_700_000_000, accuracy: 0.001)

        let session = SessionSummary(
            id: "s1",
            title: "Test",
            directory: "/tmp",
            status: "idle",
            updatedAt: 1_700_000_000_000,
            lastActivity: nil
        )
        XCTAssertEqual(session.updatedDate, date)
    }

    func testMillisecondsAreNotInterpretedAsSeconds() {
        let converted = EpochTime.date(milliseconds: 1_700_000_000_000)
        let asSeconds = Date(timeIntervalSince1970: 1_700_000_000_000)
        XCTAssertNotEqual(converted, asSeconds)
        XCTAssertEqual(converted, Date(timeIntervalSince1970: 1_700_000_000))
    }
}
