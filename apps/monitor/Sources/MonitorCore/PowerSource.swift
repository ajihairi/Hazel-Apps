import Foundation
import IOKit.ps

public enum PowerSource: Equatable, Sendable {
    case pluggedIn
    case onBattery
    case unknown
}

public enum PowerSourceMapper {
    public static func map(_ raw: String?) -> PowerSource {
        switch raw {
        case "AC Power":
            return .pluggedIn
        case "Battery Power":
            return .onBattery
        default:
            return .unknown
        }
    }
}

public protocol PowerSourceProviding: AnyObject {
    var current: PowerSource { get }
    func onChange(_ handler: @escaping (PowerSource) -> Void)
}

private func handlePowerSourceChange(_ context: UnsafeMutableRawPointer?) {
    guard let context else { return }
    let provider = Unmanaged<IOKitPowerSourceProvider>.fromOpaque(context).takeUnretainedValue()
    provider.notifyChange()
}

public final class IOKitPowerSourceProvider: PowerSourceProviding {
    private var handlers: [(PowerSource) -> Void] = []
    private var runLoopSource: CFRunLoopSource?

    public init() {
        let source = IOPSNotificationCreateRunLoopSource(
            handlePowerSourceChange,
            Unmanaged.passUnretained(self).toOpaque()
        )?.takeRetainedValue()
        if let source {
            runLoopSource = source
            CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
        }
    }

    deinit {
        if let runLoopSource {
            CFRunLoopRemoveSource(CFRunLoopGetMain(), runLoopSource, .commonModes)
        }
    }

    public var current: PowerSource {
        let raw = IOPSGetProvidingPowerSourceType(nil)?.takeUnretainedValue() as String?
        return PowerSourceMapper.map(raw)
    }

    public func onChange(_ handler: @escaping (PowerSource) -> Void) {
        handlers.append(handler)
    }

    fileprivate func notifyChange() {
        let source = current
        handlers.forEach { $0(source) }
    }
}
