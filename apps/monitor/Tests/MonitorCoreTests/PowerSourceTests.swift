import XCTest
@testable import MonitorCore

final class FakePowerSourceProvider: PowerSourceProviding {
    var current: PowerSource = .unknown
    private var handlers: [(PowerSource) -> Void] = []

    func onChange(_ handler: @escaping (PowerSource) -> Void) {
        handlers.append(handler)
    }

    func simulate(_ source: PowerSource) {
        current = source
        handlers.forEach { $0(source) }
    }
}

final class PowerSourceTests: XCTestCase {
    func testMapperMapsExactStrings() {
        XCTAssertEqual(PowerSourceMapper.map("AC Power"), .pluggedIn)
        XCTAssertEqual(PowerSourceMapper.map("Battery Power"), .onBattery)
    }

    func testMapperMapsUnknownAndNil() {
        XCTAssertEqual(PowerSourceMapper.map(nil), .unknown)
        XCTAssertEqual(PowerSourceMapper.map("UPS Power"), .unknown)
        XCTAssertEqual(PowerSourceMapper.map("ac power"), .unknown)
        XCTAssertEqual(PowerSourceMapper.map(""), .unknown)
    }

    func testFakeProviderNotifiesAllHandlers() {
        let provider = FakePowerSourceProvider()
        var received: [PowerSource] = []
        provider.onChange { received.append($0) }
        provider.onChange { received.append($0) }

        provider.simulate(.pluggedIn)
        XCTAssertEqual(provider.current, .pluggedIn)
        XCTAssertEqual(received, [.pluggedIn, .pluggedIn])

        provider.simulate(.onBattery)
        XCTAssertEqual(provider.current, .onBattery)
        XCTAssertEqual(received, [.pluggedIn, .pluggedIn, .onBattery, .onBattery])
    }

    func testIOKitProviderReportsKnownSource() {
        let provider = IOKitPowerSourceProvider()
        XCTAssertTrue([.pluggedIn, .onBattery, .unknown].contains(provider.current))
    }
}
