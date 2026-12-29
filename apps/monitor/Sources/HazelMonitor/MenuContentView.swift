import AppKit
import CoreImage
import CoreImage.CIFilterBuiltins
import MonitorCore
import SwiftUI

@MainActor
struct MenuContentView: View {
    @ObservedObject var model: MenuViewModel

    var body: some View {
        ZStack {
            PanelBackground()
            VStack(alignment: .leading, spacing: 14) {
                header
                if let message = model.errorMessage {
                    errorBanner(message)
                }
                togglesSection
                sessionsSection
                connectionCard
                footer
            }
            .padding(16)
        }
        .frame(width: 460)
        .preferredColorScheme(.dark)
        .sheet(isPresented: pairingPresented) {
            if let pairing = model.pairing {
                PairingView(pairing: pairing) {
                    model.clearPairing()
                }
            }
        }
    }

    private var header: some View {
        HStack(alignment: .top, spacing: 11) {
            Image(nsImage: appIcon)
                .resizable()
                .interpolation(.high)
                .frame(width: 42, height: 42)
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .stroke(HazelTheme.accent.opacity(0.28), lineWidth: 1)
                )
                .shadow(color: HazelTheme.accent.opacity(0.22), radius: 10)
            VStack(alignment: .leading, spacing: 5) {
                HStack(alignment: .firstTextBaseline, spacing: 7) {
                    Text("Hazel-Monitor")
                        .font(.system(size: 19, weight: .bold))
                        .foregroundStyle(HazelTheme.text)
                    Text(versionText)
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(HazelTheme.muted)
                }
                HStack(spacing: 5) {
                    Circle()
                        .fill(model.opencodeConnected ? HazelTheme.accent : HazelTheme.warning)
                        .frame(width: 5, height: 5)
                    Text(statusPillText)
                        .font(.system(size: 10, weight: .semibold))
                        .tracking(0.5)
                        .lineLimit(1)
                }
                .foregroundStyle(HazelTheme.accent)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(HazelTheme.accent.opacity(0.08), in: RoundedRectangle(cornerRadius: 6))
                .overlay(
                    RoundedRectangle(cornerRadius: 6)
                        .stroke(HazelTheme.accent.opacity(0.25), lineWidth: 1)
                )
            }
            Spacer(minLength: 8)
            HeaderIconButton(systemName: "gearshape", help: "Pair device") {
                Task { await model.pairDevice() }
            }
            HeaderIconButton(systemName: "power", help: "Quit Hazel-Monitor") {
                NSApplication.shared.terminate(nil)
            }
        }
    }

    private var appIcon: NSImage {
        if let url = Bundle.main.url(forResource: "AppIcon", withExtension: "icns"),
           let image = NSImage(contentsOf: url) {
            return image
        }
        if let appImage = NSApp?.applicationIconImage {
            return appImage
        }
        return NSImage(systemSymbolName: "chevron.right.square", accessibilityDescription: "Hazel-Monitor") ?? NSImage()
    }

    private var versionText: String {
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0.1.0"
        return "v\(version)"
    }

    private var statusPillText: String {
        if model.remoteMode {
            return "REMOTE MODE · TAILSCALE"
        }
        return "LOCAL ONLY · 127.0.0.1:\(model.daemonPort ?? 4788)"
    }

    private var remoteModeBinding: Binding<Bool> {
        Binding(
            get: { model.remoteMode },
            set: { enabled in Task { await model.setRemoteMode(enabled) } }
        )
    }

    private var preventSleepBinding: Binding<Bool> {
        Binding(
            get: { model.preventSleep },
            set: { enabled in
                if enabled != model.preventSleep {
                    model.togglePreventSleep()
                }
            }
        )
    }

    private var pairingPresented: Binding<Bool> {
        Binding(
            get: { model.pairing != nil },
            set: { if !$0 { model.clearPairing() } }
        )
    }

    private var togglesSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionLabel("SYSTEM & CONTROL TOGGLES")
            VStack(spacing: 0) {
                toggleRow(
                    icon: "rectangle.connected.to.line.below",
                    tint: HazelTheme.accent,
                    title: "Remote Mode",
                    stateWord: model.remoteMode ? "ON" : "OFF",
                    stateActive: model.remoteMode,
                    detail: model.remoteMode
                        ? "Accepting HazelChat PWA connection"
                        : "Localhost only",
                    isOn: remoteModeBinding,
                    disabled: model.isUpdatingRemoteMode
                )
                rowDivider
                toggleRow(
                    icon: "moon.zzz.fill",
                    tint: HazelTheme.accent,
                    title: "Prevent Sleep",
                    stateWord: model.preventSleep ? "ON" : "OFF",
                    stateActive: model.preventSleep,
                    detail: model.preventSleep
                        ? "Prevent sleep, screen lock enabled"
                        : "Normal sleep",
                    isOn: preventSleepBinding,
                    disabled: false
                )
                rowDivider
                powerRow
            }
            .padding(.horizontal, 13)
            .padding(.vertical, 4)
            .background(cardSurface)
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .stroke(HazelTheme.border, lineWidth: 1)
            )
            .overlay(alignment: .top) {
                if model.remoteMode {
                    Capsule()
                        .fill(HazelTheme.accent.opacity(0.85))
                        .frame(width: 140, height: 2)
                        .blur(radius: 3)
                        .offset(y: 1)
                }
            }
        }
    }

    private func toggleRow(
        icon: String,
        tint: Color,
        title: String,
        stateWord: String,
        stateActive: Bool,
        detail: String,
        isOn: Binding<Bool>,
        disabled: Bool
    ) -> some View {
        HStack(spacing: 11) {
            IconTile(systemName: icon, tint: tint)
            VStack(alignment: .leading, spacing: 3) {
                Text(title)
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(HazelTheme.text)
                HStack(spacing: 4) {
                    Text(stateWord)
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(stateActive ? HazelTheme.accent : HazelTheme.muted)
                    Text("• \(detail)")
                        .font(.system(size: 11.5))
                        .foregroundStyle(HazelTheme.muted)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            Toggle(title, isOn: isOn)
                .labelsHidden()
                .toggleStyle(LimeToggleStyle())
                .disabled(disabled)
        }
        .padding(.vertical, 10)
    }

    private var powerRow: some View {
        HStack(spacing: 11) {
            IconTile(systemName: "bolt.fill", tint: HazelTheme.warning)
            VStack(alignment: .leading, spacing: 3) {
                Text("Power State")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(HazelTheme.text)
                HStack(spacing: 5) {
                    Image(systemName: "bolt.fill")
                        .font(.system(size: 10, weight: .bold))
                        .foregroundStyle(HazelTheme.warning)
                    Text(powerDetail)
                        .font(.system(size: 11.5))
                        .foregroundStyle(HazelTheme.muted)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 8)
        }
        .padding(.vertical, 10)
    }

    private var powerDetail: String {
        switch model.powerSource {
        case .pluggedIn:
            return model.preventSleep
                ? "AC Power Plugged (Keep Awake Active)"
                : "AC Power Plugged"
        case .onBattery:
            return "On Battery Power"
        case .unknown:
            return "Power Unknown"
        }
    }

    private var rowDivider: some View {
        Rectangle()
            .fill(Color.white.opacity(0.065))
            .frame(height: 1)
    }

    private var sessionsSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                sectionLabel("ACTIVE OPENCODE SESSIONS")
                Spacer()
                Text("\(model.sessions.count) \(model.sessions.count == 1 ? "Session" : "Sessions")")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(HazelTheme.text.opacity(0.85))
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(Color.white.opacity(0.07), in: Capsule())
                    .overlay(Capsule().stroke(Color.white.opacity(0.12), lineWidth: 1))
            }
            if model.sessions.isEmpty {
                emptySessions
            } else {
                ScrollView(.vertical, showsIndicators: false) {
                    LazyVStack(spacing: 9) {
                        ForEach(model.sessions) { session in
                            SessionCard(session: session)
                        }
                    }
                    .padding(.vertical, 1)
                }
                .frame(maxHeight: 300)
            }
        }
    }

    private var emptySessions: some View {
        HStack(spacing: 10) {
            IconTile(systemName: "terminal", tint: HazelTheme.muted)
            VStack(alignment: .leading, spacing: 2) {
                Text("No active sessions")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(HazelTheme.text)
                Text("OpenCode has no recent sessions to show.")
                    .font(.system(size: 11.5))
                    .foregroundStyle(HazelTheme.muted)
            }
            Spacer()
        }
        .padding(13)
        .background(cardSurface)
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(HazelTheme.border, lineWidth: 1)
        )
    }

    private var connectionCard: some View {
        HStack(alignment: .center, spacing: 10) {
            Circle()
                .fill(model.opencodeConnected ? HazelTheme.accent : HazelTheme.warning)
                .frame(width: 8, height: 8)
                .shadow(
                    color: (model.opencodeConnected ? HazelTheme.accent : HazelTheme.warning).opacity(0.6),
                    radius: 5
                )
            VStack(alignment: .leading, spacing: 3) {
                Text("HazelChat PWA • \(model.remoteMode ? "Remote Ready" : "Local Only")")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(HazelTheme.text)
                Text("OpenCode \(model.opencodeConnected ? "Connected" : "Offline") • Daemon 127.0.0.1:\(model.daemonPort ?? 4788)")
                    .font(.system(size: 11.5))
                    .foregroundStyle(HazelTheme.muted)
                    .lineLimit(1)
            }
            Spacer(minLength: 8)
        }
        .padding(.horizontal, 13)
        .padding(.vertical, 12)
        .background(cardSurface)
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(HazelTheme.border, lineWidth: 1)
        )
    }

    private var footer: some View {
        VStack(spacing: 12) {
            Rectangle()
                .fill(Color.white.opacity(0.06))
                .frame(height: 1)
            HStack(spacing: 7) {
                Button("Launch Dashboard") {
                    model.openChat()
                }
                .buttonStyle(PrimaryActionButtonStyle())
                Button("Pair Device") {
                    Task { await model.pairDevice() }
                }
                .buttonStyle(GlassActionButtonStyle())
                Button("Restart Daemon") {
                    Task { await model.restartDaemon() }
                }
                .buttonStyle(GlassActionButtonStyle())
                Spacer(minLength: 4)
                Button("Quit") {
                    NSApplication.shared.terminate(nil)
                }
                .buttonStyle(GlassActionButtonStyle())
            }
        }
    }

    private func errorBanner(_ message: String) -> some View {
        HStack(alignment: .top, spacing: 7) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(HazelTheme.warning)
                .font(.system(size: 12))
            Text(message)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(HazelTheme.text.opacity(0.92))
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            Button("Dismiss") {
                model.dismissError()
            }
            .buttonStyle(.plain)
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(HazelTheme.accent)
        }
        .padding(10)
        .background(HazelTheme.warning.opacity(0.1), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .stroke(HazelTheme.warning.opacity(0.3), lineWidth: 1)
        )
    }

    private func sectionLabel(_ text: String) -> some View {
        Text(text)
            .font(.system(size: 10.5, weight: .semibold))
            .tracking(1.1)
            .foregroundStyle(HazelTheme.muted)
    }

    private var cardSurface: some View {
        RoundedRectangle(cornerRadius: 14, style: .continuous)
            .fill(
                LinearGradient(
                    colors: [Color.white.opacity(0.065), Color.white.opacity(0.035)],
                    startPoint: .top,
                    endPoint: .bottom
                )
            )
    }
}

@MainActor
private struct SessionCard: View {
    let session: SessionSummary

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Circle()
                    .fill(statusColor)
                    .frame(width: 8, height: 8)
                    .shadow(color: isActive ? statusColor.opacity(0.7) : .clear, radius: 5)
                Text(displayTitle)
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(isIdle ? HazelTheme.text.opacity(0.78) : HazelTheme.text)
                    .lineLimit(1)
                Spacer(minLength: 6)
                Text(statusLabel)
                    .font(.system(size: 10, weight: .bold))
                    .foregroundStyle(isActive ? Color(red: 15 / 255, green: 24 / 255, blue: 7 / 255) : HazelTheme.muted)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(isActive ? statusColor : Color.white.opacity(0.08), in: Capsule())
            }
            HStack(spacing: 6) {
                Circle()
                    .fill(statusColor)
                    .frame(width: 5, height: 5)
                Text(statusWord)
                    .font(.system(size: 10.5, weight: .bold))
                    .foregroundStyle(statusColor)
                Text("•")
                    .foregroundStyle(HazelTheme.muted)
                Text(detailText)
                    .font(.system(size: 11.5))
                    .foregroundStyle(HazelTheme.muted)
                    .lineLimit(1)
            }
            HStack(spacing: 6) {
                Image(systemName: "waveform.path.ecg")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(isActive ? HazelTheme.accent : HazelTheme.muted)
                Text(relativeTime)
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundStyle(HazelTheme.muted)
                Spacer(minLength: 6)
                if let tag = directoryTag {
                    Text(tag)
                        .font(.system(size: 10, weight: .medium))
                        .foregroundStyle(HazelTheme.muted)
                        .lineLimit(1)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 3)
                        .background(Color.white.opacity(0.045), in: RoundedRectangle(cornerRadius: 5, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 5, style: .continuous)
                                .stroke(Color.white.opacity(0.09), lineWidth: 1)
                        )
                }
            }
        }
        .padding(12)
        .background(cardBackground)
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(borderColor, lineWidth: isActive ? 1.2 : 1)
        )
        .shadow(color: glowColor, radius: isActive ? 8 : 0)
    }

    private var cardBackground: some View {
        RoundedRectangle(cornerRadius: 12, style: .continuous)
            .fill(
                LinearGradient(
                    colors: isActive
                        ? [statusColor.opacity(0.13), Color.white.opacity(0.045)]
                        : [Color.white.opacity(0.055), Color.white.opacity(0.03)],
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )
            )
    }

    private var borderColor: Color {
        if session.status == "running" { return HazelTheme.accent.opacity(0.72) }
        if session.status == "needs_permission" { return HazelTheme.warning.opacity(0.72) }
        return HazelTheme.border
    }

    private var glowColor: Color {
        if session.status == "running" { return HazelTheme.accent.opacity(0.22) }
        if session.status == "needs_permission" { return HazelTheme.warning.opacity(0.22) }
        return .clear
    }

    private var isActive: Bool {
        session.status == "running" || session.status == "needs_permission"
    }

    private var isIdle: Bool {
        session.status == "idle"
    }

    private var displayTitle: String {
        let trimmed = session.title.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            return "#\(session.id.suffix(6))"
        }
        return trimmed
    }

    private var statusWord: String {
        switch session.status {
        case "running": return "RUNNING"
        case "idle": return "IDLE"
        case "needs_permission": return "NEEDS APPROVAL"
        default: return "UNKNOWN"
        }
    }

    private var statusLabel: String {
        switch session.status {
        case "running": return "Active/Busy"
        case "idle": return "Idle"
        case "needs_permission": return "Needs Approval"
        default: return "Unknown"
        }
    }

    private var statusColor: Color {
        switch session.status {
        case "running": return HazelTheme.accent
        case "needs_permission": return HazelTheme.warning
        default: return HazelTheme.muted
        }
    }

    private var detailText: String {
        if let activity = session.lastActivity, !activity.isEmpty {
            return activity
        }
        if let tag = directoryTag {
            return tag
        }
        return session.status == "idle" ? "awaiting task" : "no recent activity"
    }

    private var directoryTag: String? {
        let trimmed = session.directory.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let name = URL(fileURLWithPath: trimmed).lastPathComponent
        return name.isEmpty ? trimmed : name
    }

    private var relativeTime: String {
        session.updatedDate.formatted(.relative(presentation: .named))
    }
}

@MainActor
private struct PairingView: View {
    let pairing: PairingCodeResponse
    let onClose: () -> Void
    @State private var copied = false

    var body: some View {
        ZStack {
            PanelBackground()
            VStack(spacing: 13) {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Pair Device")
                            .font(.system(size: 17, weight: .bold))
                            .foregroundStyle(HazelTheme.text)
                        Text("Scan with HazelChat PWA")
                            .font(.system(size: 11.5))
                            .foregroundStyle(HazelTheme.muted)
                    }
                    Spacer()
                    HeaderIconButton(systemName: "xmark", help: "Close", action: onClose)
                }
                if let image = Self.qrImage(for: pairing.url) {
                    Image(nsImage: image)
                        .interpolation(.none)
                        .resizable()
                        .frame(width: 180, height: 180)
                        .padding(10)
                        .background(Color.white, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                Text(pairing.code)
                    .font(.system(size: 24, weight: .bold, design: .monospaced))
                    .foregroundStyle(HazelTheme.accent)
                    .textSelection(.enabled)
                Text(pairing.url)
                    .font(.system(size: 11))
                    .foregroundStyle(HazelTheme.muted)
                    .textSelection(.enabled)
                    .multilineTextAlignment(.center)
                Text("Expires \(expiryText)")
                    .font(.system(size: 10.5))
                    .foregroundStyle(HazelTheme.muted)
                HStack(spacing: 9) {
                    Button(copied ? "Copied" : "Copy Link") {
                        copyLink()
                    }
                    .buttonStyle(PrimaryActionButtonStyle())
                    Button("Done", action: onClose)
                        .buttonStyle(GlassActionButtonStyle())
                }
            }
            .padding(20)
        }
        .frame(width: 320)
        .preferredColorScheme(.dark)
    }

    private var expiryText: String {
        EpochTime.date(milliseconds: pairing.expiresAt)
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
