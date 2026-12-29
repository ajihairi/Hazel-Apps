import XCTest
@testable import MonitorCore

final class FakeSleepManager: SleepActivityManaging {
    var begins = 0
    var ends = 0
    var begunTokens: [NSObject] = []
    var endedTokens: [NSObject] = []

    func beginActivity() -> any NSObjectProtocol {
        begins += 1
        let token = NSObject()
        begunTokens.append(token)
        return token
    }

    func endActivity(_ token: any NSObjectProtocol) {
        ends += 1
        if let object = token as? NSObject {
            endedTokens.append(object)
        }
    }
}

final class SleepControllerTests: XCTestCase {
    private func makeDefaults() -> UserDefaults {
        let name = "hazel-test-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        defaults.removePersistentDomain(forName: name)
        return defaults
    }

    func testPersistsAndReleasesExactlyOnce() {
        let defaults = makeDefaults()
        let manager = FakeSleepManager()
        let controller = SleepController(manager: manager, defaults: defaults)

        XCTAssertFalse(controller.isEnabled)
        XCTAssertEqual(manager.begins, 0)
        XCTAssertEqual(manager.ends, 0)

        controller.setEnabled(true)
        controller.setEnabled(true)
        XCTAssertTrue(controller.isEnabled)
        XCTAssertEqual(manager.begins, 1)
        XCTAssertTrue(defaults.bool(forKey: "preventSleep"))

        controller.setEnabled(false)
        controller.setEnabled(false)
        XCTAssertFalse(controller.isEnabled)
        XCTAssertEqual(manager.ends, 1)
        XCTAssertFalse(defaults.bool(forKey: "preventSleep"))
        XCTAssertEqual(manager.endedTokens.count, 1)
        XCTAssertTrue(manager.endedTokens[0] === manager.begunTokens[0])
    }

    func testInitWithSavedTrueBeginsImmediately() {
        let defaults = makeDefaults()
        defaults.set(true, forKey: "preventSleep")
        let manager = FakeSleepManager()

        let controller = SleepController(manager: manager, defaults: defaults)

        XCTAssertTrue(controller.isEnabled)
        XCTAssertEqual(manager.begins, 1)
        XCTAssertEqual(manager.ends, 0)
    }

    func testInitWithSavedTrueUsesCustomKey() {
        let defaults = makeDefaults()
        defaults.set(true, forKey: "customKey")
        let manager = FakeSleepManager()

        let controller = SleepController(manager: manager, defaults: defaults, key: "customKey")

        XCTAssertTrue(controller.isEnabled)
        XCTAssertEqual(manager.begins, 1)
        controller.setEnabled(false)
        XCTAssertFalse(defaults.bool(forKey: "customKey"))
        XCTAssertEqual(manager.ends, 1)
    }

    func testDeinitReleasesHeldActivity() {
        let defaults = makeDefaults()
        let manager = FakeSleepManager()
        var controller: SleepController? = SleepController(manager: manager, defaults: defaults)
        controller?.setEnabled(true)
        XCTAssertEqual(manager.begins, 1)

        controller = nil
        XCTAssertEqual(manager.ends, 1)
        XCTAssertTrue(manager.endedTokens[0] === manager.begunTokens[0])
    }

    func testDeinitAfterDisableDoesNotReleaseTwice() {
        let defaults = makeDefaults()
        let manager = FakeSleepManager()
        var controller: SleepController? = SleepController(manager: manager, defaults: defaults)
        controller?.setEnabled(true)
        controller?.setEnabled(false)

        controller = nil
        XCTAssertEqual(manager.ends, 1)
    }

    func testDeinitWhenDisabledNeverBeginsOrEnds() {
        let defaults = makeDefaults()
        let manager = FakeSleepManager()
        var controller: SleepController? = SleepController(manager: manager, defaults: defaults)
        controller?.setEnabled(false)

        controller = nil
        XCTAssertEqual(manager.begins, 0)
        XCTAssertEqual(manager.ends, 0)
    }

    func testReleaseEndsActivityOnceWithoutClearingSavedPreference() {
        let defaults = makeDefaults()
        defaults.set(true, forKey: "preventSleep")
        let manager = FakeSleepManager()
        let controller = SleepController(manager: manager, defaults: defaults)
        XCTAssertTrue(controller.isEnabled)

        controller.release()
        controller.release()

        XCTAssertFalse(controller.isEnabled)
        XCTAssertEqual(manager.ends, 1)
        XCTAssertTrue(defaults.bool(forKey: "preventSleep"))
    }
}
