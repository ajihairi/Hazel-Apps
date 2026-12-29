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
    private var pwaURL: String?
    private var isObservingPower = false
    private var isRestartingDaemon = false
    private var errorIsFromRefresh = false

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
        if let client = clientProvider() {
            // Health-check: a stale runtime.json PID (even a recycled Bun process)
            // yields a client that can't reach a live daemon; fall back to launching.
            do {
                _ = try await client.status()
            } catch {
                await launchDaemon()
                return
            }
            await refresh()
            return
        }
        await launchDaemon()
    }

    private func launchDaemon() async {
        do {
            _ = try await daemonManager?.start()
            pairing = nil
        } catch {
            setError(error.localizedDescription)
            return
        }
        await refresh()
    }

    public func refresh() async {
        guard !isRestartingDaemon else { return }
        preventSleep = sleep.isEnabled
        guard let client = clientProvider() else {
            setError("Daemon is not running", fromRefresh: true)
            return
        }
        do {
            let status = try await client.status()
            if !isUpdatingRemoteMode {
                remoteMode = status.remoteMode
                if !status.remoteMode { pairing = nil }
            }
            opencodeConnected = status.opencodeConnected
            daemonPort = status.port
            remoteURL = status.remoteURL
            pwaURL = status.pwaURL
            sessions = try await client.sessions()
            if errorIsFromRefresh {
                errorMessage = nil
                errorIsFromRefresh = false
            }
        } catch {
            setError(error.localizedDescription, fromRefresh: true)
        }
    }

    public func toggleRemoteMode() async {
        await setRemoteMode(!remoteMode)
    }

    public func setRemoteMode(_ enabled: Bool) async {
        guard !isUpdatingRemoteMode else { return }
        guard let client = clientProvider() else {
            setError("Daemon is not running")
            return
        }
        let previous = remoteMode
        remoteMode = enabled
        isUpdatingRemoteMode = true
        defer { isUpdatingRemoteMode = false }
        do {
            let result = try await client.setRemoteMode(enabled)
            remoteMode = result
            if !result { pairing = nil }
            errorMessage = nil
            errorIsFromRefresh = false
        } catch {
            remoteMode = previous
            setError(error.localizedDescription)
            return
        }
        do {
            // Refresh status-derived fields (port, connection, remote URL) and
            // sessions, keeping the toggle result as the authoritative remote mode.
            let status = try await client.status()
            opencodeConnected = status.opencodeConnected
            daemonPort = status.port
            remoteURL = status.remoteURL
            pwaURL = status.pwaURL
            sessions = try await client.sessions()
        } catch {
            setError(error.localizedDescription, fromRefresh: true)
        }
    }

    public func togglePreventSleep() {
        sleep.setEnabled(!sleep.isEnabled)
        preventSleep = sleep.isEnabled
    }

    public func pairDevice() async {
        guard remoteMode else {
            setError("Turn on Remote Mode to pair")
            pairing = nil
            return
        }
        guard let client = clientProvider() else {
            setError("Daemon is not running")
            pairing = nil
            return
        }
        do {
            pairing = try await client.createPairingCode()
            errorMessage = nil
            errorIsFromRefresh = false
        } catch {
            pairing = nil
            setError(error.localizedDescription)
        }
    }

    public func revokeDevices() async {
        guard let client = clientProvider() else {
            setError("Daemon is not running")
            return
        }
        do {
            try await client.revokeDevices()
            pairing = nil
            errorMessage = nil
            errorIsFromRefresh = false
        } catch {
            setError(error.localizedDescription)
        }
    }

    public func openChat() {
        let urlString: String
        if remoteMode, let pwaURL, !pwaURL.isEmpty {
            urlString = pwaURL.hasSuffix("/") ? pwaURL : pwaURL + "/"
        } else if remoteMode, let remoteURL, !remoteURL.isEmpty {
            urlString = remoteURL.hasSuffix("/") ? remoteURL : remoteURL + "/"
        } else {
            urlString = "http://127.0.0.1:\(daemonPort ?? 4788)/"
        }
        guard let url = URL(string: urlString) else { return }
        openURL(url)
    }

    public func restartDaemon() async {
        guard let daemonManager else {
            setError("Daemon manager unavailable")
            return
        }
        isRestartingDaemon = true
        do {
            _ = try await daemonManager.restart()
            pairing = nil
            errorMessage = nil
            errorIsFromRefresh = false
        } catch {
            isRestartingDaemon = false
            setError(error.localizedDescription)
            return
        }
        isRestartingDaemon = false
        await refresh()
    }

    public func clearPairing() {
        pairing = nil
    }

    public func dismissError() {
        errorMessage = nil
        errorIsFromRefresh = false
    }

    private func setError(_ message: String, fromRefresh: Bool = false) {
        errorMessage = message
        errorIsFromRefresh = fromRefresh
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
