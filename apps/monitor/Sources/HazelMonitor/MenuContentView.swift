import AppKit
import CoreImage
import CoreImage.CIFilterBuiltins
import MonitorCore
import SwiftUI

@MainActor
struct MenuContentView: View {
    @ObservedObject var model: MenuViewModel

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let message = model.errorMessage {
                errorBanner(message)
            }
            powerRow
            Divider()
            Toggle("Remote Mode", isOn: remoteModeBinding)
            Toggle("Prevent Sleep", isOn: preventSleepBinding)
            Divider()
            sessionsSection
            Divider()
            actions
        }
        .padding(12)
        .frame(width: 320)
        .task {
            while !Task.isCancelled {
                await model.refresh()
                try? await Task.sleep(nanoseconds: 3_000_000_000)
            }
        }
        .sheet(isPresented: pairingPresented) {
            if let pairing = model.pairing {
                PairingView(pairing: pairing) {
                    model.clearPairing()
                }
            }
        }
    }

    private var remoteModeBinding: Binding<Bool> {
        Binding(
            get: { model.remoteMode },
            set: { _ in Task { await model.toggleRemoteMode() } }
        )
    }

    private var preventSleepBinding: Binding<Bool> {
        Binding(
            get: { model.preventSleep },
            set: { _ in model.togglePreventSleep() }
        )
    }

    private var pairingPresented: Binding<Bool> {
        Binding(
            get: { model.pairing != nil },
            set: { if !$0 { model.clearPairing() } }
        )
    }

    private var powerRow: some View {
        HStack(spacing: 8) {
            Image(systemName: powerIcon)
                .foregroundStyle(model.powerSource == .pluggedIn ? .green : .secondary)
            VStack(alignment: .leading, spacing: 1) {
                Text("Power").font(.caption).foregroundStyle(.secondary)
                Text(powerText).font(.system(size: 13, weight: .medium))
            }
            Spacer()
            Label(
                model.opencodeConnected ? "OpenCode" : "OpenCode off",
                systemImage: model.opencodeConnected ? "checkmark.circle.fill" : "xmark.circle"
            )
            .font(.caption2)
            .foregroundStyle(model.opencodeConnected ? .green : .secondary)
        }
    }

    private var powerIcon: String {
        switch model.powerSource {
        case .pluggedIn: return "bolt.fill"
        case .onBattery: return "battery.75"
        case .unknown: return "questionmark.circle"
        }
    }

    private var powerText: String {
        switch model.powerSource {
        case .pluggedIn: return "Plugged in"
        case .onBattery: return "On battery"
        case .unknown: return "Unknown"
        }
    }

    private func errorBanner(_ message: String) -> some View {
        HStack(alignment: .top, spacing: 6) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.orange)
            Text(message)
                .font(.caption)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            Button("Dismiss") {
                model.dismissError()
            }
            .buttonStyle(.plain)
            .font(.caption)
        }
        .padding(8)
        .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 6))
    }

    private var sessionsSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("Sessions").font(.headline)
                Spacer()
                Text("\(model.sessions.count)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if model.sessions.isEmpty {
                Text("No active sessions")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .padding(.vertical, 8)
            } else {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 8) {
                        ForEach(model.sessions) { session in
                            SessionRow(session: session)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(maxHeight: 200)
            }
        }
    }

    private var actions: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Button("Pair Device") {
                    Task { await model.pairDevice() }
                }
                Button("Open HazelChat") {
                    model.openChat()
                }
                Spacer()
            }
            HStack {
                Button("Revoke Devices") {
                    Task { await model.revokeDevices() }
                }
                Button("Restart Daemon") {
                    Task { await model.restartDaemon() }
                }
                Spacer()
                Button("Quit") {
                    NSApplication.shared.terminate(nil)
                }
            }
        }
        .buttonStyle(.bordered)
    }
}

@MainActor
private struct SessionRow: View {
    let session: SessionSummary

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline) {
                Text(session.title.isEmpty ? "Untitled" : session.title)
                    .font(.system(size: 12, weight: .medium))
                    .lineLimit(1)
                Spacer(minLength: 6)
                statusBadge
            }
            Text(session.directory)
                .font(.caption2)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .truncationMode(.middle)
            HStack(spacing: 4) {
                Text(relativeTime)
                if let activity = session.lastActivity, !activity.isEmpty {
                    Text("•")
                    Text(activity).lineLimit(1)
                }
            }
            .font(.caption2)
            .foregroundStyle(.secondary)
        }
        .padding(.vertical, 2)
    }

    private var statusBadge: some View {
        Text(statusText)
            .font(.system(size: 10, weight: .semibold))
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(statusColor.opacity(0.18), in: Capsule())
            .foregroundStyle(statusColor)
    }

    private var statusText: String {
        switch session.status {
        case "running": return "Running"
        case "idle": return "Idle"
        case "needs_permission": return "Needs Permission"
        default: return "Unknown"
        }
    }

    private var statusColor: Color {
        switch session.status {
        case "running": return .green
        case "idle": return .gray
        case "needs_permission": return .orange
        default: return .secondary
        }
    }

    private var relativeTime: String {
        Date(timeIntervalSince1970: TimeInterval(session.updatedAt))
            .formatted(.relative(presentation: .named))
    }
}

@MainActor
private struct PairingView: View {
    let pairing: PairingCodeResponse
    let onClose: () -> Void
    @State private var copied = false

    var body: some View {
        VStack(spacing: 12) {
            Text("Pair Device")
                .font(.headline)
            if let image = Self.qrImage(for: pairing.url) {
                Image(nsImage: image)
                    .interpolation(.none)
                    .resizable()
                    .frame(width: 180, height: 180)
            }
            Text(pairing.code)
                .font(.system(size: 24, weight: .semibold, design: .monospaced))
                .textSelection(.enabled)
            Text(pairing.url)
                .font(.caption)
                .foregroundStyle(.secondary)
                .textSelection(.enabled)
                .multilineTextAlignment(.center)
            Text("Expires \(expiryText)")
                .font(.caption2)
                .foregroundStyle(.secondary)
            HStack {
                Button(copied ? "Copied" : "Copy Link") {
                    copyLink()
                }
                Button("Done", action: onClose)
            }
        }
        .padding(20)
        .frame(width: 300)
    }

    private var expiryText: String {
        // Daemon returns expiresAt as epoch milliseconds.
        Date(timeIntervalSince1970: TimeInterval(pairing.expiresAt) / 1000)
            .formatted(date: .omitted, time: .shortened)
    }

    private func copyLink() {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(pairing.url, forType: .string)
        copied = true
    }

    private static func qrImage(for string: String) -> NSImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(string.utf8)
        guard let output = filter.outputImage else { return nil }
        let scaled = output.transformed(by: CGAffineTransform(scaleX: 8, y: 8))
        guard let cgImage = CIContext().createCGImage(scaled, from: scaled.extent) else { return nil }
        return NSImage(cgImage: cgImage, size: NSSize(width: scaled.extent.width, height: scaled.extent.height))
    }
}
