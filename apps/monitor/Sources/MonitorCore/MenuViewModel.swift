import Combine
import Foundation

@MainActor
public final class MenuViewModel: ObservableObject {
    @Published public private(set) var powerSource: PowerSource
    @Published public private(set) var remoteMode: Bool
    @Published public private(set) var preventSleep: Bool
    @Published public private(set) var sessions: [SessionSummary]
    @Published public private(set) var opencodeConnected: Bool
    @Published public private(set) var errorMessage: String?
    @Published public private(set) var pairing: PairingCodeResponse?
    @Published public private(set) var daemonPort: Int?
    @Published public private(set) var isUpdatingRemoteMode: Bool

    private let clientProvider: () -> (any DaemonClientProtocol)?
    private let daemonManager: (any DaemonManaging)?
    private let power: any PowerSourceProviding
    private let sleep: SleepController
    private let openURL: (URL) -> Void
    private var remoteURL: String?
    private var isObservingPower = false

    public init(
        clientProvider: @escaping () -> (any DaemonClientProtocol)?,
        daemonManager: (any DaemonManaging)?,
        paths: HazelPaths,
        power: any PowerSourceProviding,
        sleep: SleepController,
        openURL: @escaping (URL) -> Void
    ) {
        self.powerSource = power.current
        self.remoteMode = false
        self.preventSleep = sleep.isEnabled
        self.sessions = []
        self.opencodeConnected = false
        self.errorMessage = nil
        self.pairing = nil
        self.daemonPort = nil
        self.isUpdatingRemoteMode = false
        self.clientProvider = clientProvider
        self.daemonManager = daemonManager
        self.power = power
        self.sleep = sleep
        self.openURL = openURL
        observePowerIfNeeded()
    }

    public func start() async {
        observePowerIfNeeded()
        if clientProvider() == nil {
            do {
                _ = try await daemonManager?.start()
            } catch {
                errorMessage = error.localizedDescription
                return
            }
        }
        await refresh()
    }

    public func refresh() async {
        preventSleep = sleep.isEnabled
        guard let client = clientProvider() else {
            errorMessage = "Daemon is not running"
            return
        }
        do {
            let status = try await client.status()
            if !isUpdatingRemoteMode {
                remoteMode = status.remoteMode
            }
            opencodeConnected = status.opencodeConnected
            daemonPort = status.port
            remoteURL = status.remoteURL
            sessions = try await client.sessions()
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    public func toggleRemoteMode() async {
        await setRemoteMode(!remoteMode)
    }

    public func setRemoteMode(_ enabled: Bool) async {
        guard !isUpdatingRemoteMode else { return }
        guard let client = clientProvider() else {
            errorMessage = "Daemon is not running"
            return
        }
        let previous = remoteMode
        remoteMode = enabled
        isUpdatingRemoteMode = true
        defer { isUpdatingRemoteMode = false }
        do {
            let result = try await client.setRemoteMode(enabled)
            remoteMode = result
            errorMessage = nil
        } catch {
            remoteMode = previous
            errorMessage = error.localizedDescription
            return
        }
        do {
            sessions = try await client.sessions()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    public func togglePreventSleep() {
        sleep.setEnabled(!sleep.isEnabled)
        preventSleep = sleep.isEnabled
    }

    public func pairDevice() async {
        guard remoteMode else {
            errorMessage = "Turn on Remote Mode to pair"
            pairing = nil
            return
        }
        guard let client = clientProvider() else {
            errorMessage = "Daemon is not running"
            pairing = nil
            return
        }
        do {
            pairing = try await client.createPairingCode()
            errorMessage = nil
        } catch {
            pairing = nil
            errorMessage = error.localizedDescription
        }
    }

    public func revokeDevices() async {
        guard let client = clientProvider() else {
            errorMessage = "Daemon is not running"
            return
        }
        do {
            try await client.revokeDevices()
            pairing = nil
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    public func openChat() {
        let urlString: String
        if remoteMode, let remoteURL {
            urlString = remoteURL.hasSuffix("/") ? remoteURL : remoteURL + "/"
        } else {
            urlString = "http://127.0.0.1:\(daemonPort ?? 4788)/"
        }
        guard let url = URL(string: urlString) else { return }
        openURL(url)
    }

    public func restartDaemon() async {
        guard let daemonManager else {
            errorMessage = "Daemon manager unavailable"
            return
        }
        do {
            _ = try await daemonManager.restart()
        } catch {
            errorMessage = error.localizedDescription
            return
        }
        await refresh()
    }

    public func clearPairing() {
        pairing = nil
    }

    public func dismissError() {
        errorMessage = nil
    }

    private func observePowerIfNeeded() {
        guard !isObservingPower else { return }
        isObservingPower = true
        power.onChange { [weak self] source in
            MainActor.assumeIsolated {
                self?.powerSource = source
            }
        }
    }
}
