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
        Image(systemName: model.powerSource == .pluggedIn ? "bolt.fill" : "battery.75")
        Text(model.remoteMode ? "Hazel • Remote" : "Hazel")
    }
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
            ?? URL(fileURLWithPath: NSHomeDirectory())
                .appendingPathComponent("works/inari.id/Hazel-Apps/apps/daemon/src/index.ts").path
        let daemonManager = DaemonProcessManager(paths: paths, entryPath: entryPath)
        let supervisor = DaemonSupervisor(manager: daemonManager)

        self.sleepController = sleepController
        self.daemonManager = daemonManager
        self.supervisor = supervisor
        self.model = MenuViewModel(
            clientProvider: {
                guard let runtime = try? paths.readRuntime(),
                      processIsAlive(pid: runtime.pid),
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
