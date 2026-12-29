import AppKit
import MonitorCore
import SwiftUI

@main
struct HazelMonitorApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

    var body: some Scene {
        MenuBarExtra {
            MenuContentView(model: appDelegate.model)
        } label: {
            MenuBarLabel(model: appDelegate.model)
        }
        .menuBarExtraStyle(.window)
    }
}

@MainActor
private struct MenuBarLabel: View {
    @ObservedObject var model: MenuViewModel

    var body: some View {
        Group {
            if let icon = MenuBarBrand.icon {
                Image(nsImage: icon)
            } else {
                Image(systemName: MenuBarStatus.icon(for: model.powerSource))
            }
        }
        .accessibilityLabel(labelText)
        .help(labelText)
    }

    private var labelText: String {
        var text = model.remoteMode ? "Hazel • Remote" : "Hazel"
        if let summary = MenuBarStatus.sessionSummary(model.sessions) {
            text += " \(summary)"
        }
        return text
    }
}

@MainActor
private enum MenuBarBrand {
    static let icon: NSImage? = {
        guard let url = Bundle.main.url(forResource: "MenuBarIcon", withExtension: "png"),
              let image = NSImage(contentsOf: url) else {
            return nil
        }
        image.size = NSSize(width: 18, height: 18)
        image.isTemplate = true
        return image
    }()
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    let model: MenuViewModel
    private let daemonManager: DaemonProcessManager
    private let supervisor: DaemonSupervisor
    private let sleepController: SleepController
    private var supervisionTask: Task<Void, Never>?
    private var refreshTask: Task<Void, Never>?

    override init() {
        let paths = HazelPaths()
        let sleepController = SleepController(manager: SystemSleepActivityManager(), defaults: .standard)
        let power = IOKitPowerSourceProvider()
        let entryPath = ProcessInfo.processInfo.environment["HAZEL_DAEMON_ENTRY"]
            ?? Self.defaultEntryPath()
        let daemonManager = DaemonProcessManager(paths: paths, entryPath: entryPath)
        let supervisor = DaemonSupervisor(manager: daemonManager)

        self.sleepController = sleepController
        self.daemonManager = daemonManager
        self.supervisor = supervisor
        self.model = MenuViewModel(
            clientProvider: {
                guard let runtime = try? paths.readRuntime(),
                      processIsHazelDaemon(pid: runtime.pid),
                      let adminToken = try? paths.readAdminToken(),
                      let baseURL = URL(string: "http://127.0.0.1:\(runtime.port)") else {
                    return nil
                }
                return DaemonClient(baseURL: baseURL, adminToken: adminToken)
            },
            daemonManager: daemonManager,
            paths: paths,
            power: power,
            sleep: sleepController,
            openURL: { url in _ = NSWorkspace.shared.open(url) }
        )
        super.init()
    }

    /// Prefer the daemon entrypoint next to this worktree checkout, so the built
    /// app supervises the same repo even outside `~/works/inari.id/Hazel-Apps`.
    private static func defaultEntryPath() -> String {
        let repoRoot = Bundle.main.bundleURL      // …/apps/monitor/dist/Hazel-Monitor.app
            .deletingLastPathComponent()          // dist
            .deletingLastPathComponent()          // monitor
            .deletingLastPathComponent()          // apps
            .deletingLastPathComponent()          // repo root
        let worktreeCandidate = repoRoot.appendingPathComponent("apps/daemon/src/index.ts")
        if FileManager.default.fileExists(atPath: worktreeCandidate.path) {
            return worktreeCandidate.path
        }
        return URL(fileURLWithPath: NSHomeDirectory())
            .appendingPathComponent("works/inari.id/Hazel-Apps/apps/daemon/src/index.ts").path
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        _ = NSApp.setActivationPolicy(.accessory)
        let model = self.model
        let supervisor = self.supervisor
        supervisionTask = Task {
            await model.start()
            await supervisor.run()
        }
        refreshTask = Task {
            while !Task.isCancelled {
                do {
                    try await Task.sleep(nanoseconds: 3_000_000_000)
                } catch {
                    return
                }
                await model.refresh()
            }
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        supervisionTask?.cancel()
        refreshTask?.cancel()
        daemonManager.stop()
        sleepController.release()
    }
}
