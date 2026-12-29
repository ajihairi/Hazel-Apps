import SwiftUI

enum HazelTheme {
    static let accent = Color(red: 167 / 255, green: 232 / 255, blue: 35 / 255)
    static let accentDark = Color(red: 58 / 255, green: 88 / 255, blue: 10 / 255)
    static let background = Color(red: 10 / 255, green: 14 / 255, blue: 12 / 255)
    static let card = Color.white.opacity(0.05)
    static let cardStrong = Color.white.opacity(0.075)
    static let border = Color.white.opacity(0.09)
    static let text = Color(red: 243 / 255, green: 248 / 255, blue: 242 / 255)
    static let muted = Color(red: 148 / 255, green: 162 / 255, blue: 154 / 255)
    static let warning = Color(red: 248 / 255, green: 198 / 255, blue: 66 / 255)
    static let danger = Color(red: 255 / 255, green: 111 / 255, blue: 92 / 255)
}

struct PanelBackground: View {
    var body: some View {
        ZStack {
            HazelTheme.background
            LinearGradient(
                colors: [
                    Color(red: 24 / 255, green: 34 / 255, blue: 29 / 255),
                    Color(red: 12 / 255, green: 17 / 255, blue: 15 / 255),
                    HazelTheme.background
                ],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            RadialGradient(
                colors: [HazelTheme.accent.opacity(0.15), .clear],
                center: .topLeading,
                startRadius: 0,
                endRadius: 340
            )
            RadialGradient(
                colors: [HazelTheme.accent.opacity(0.05), .clear],
                center: .bottomTrailing,
                startRadius: 0,
                endRadius: 360
            )
        }
    }
}

struct IconTile: View {
    let systemName: String
    let tint: Color

    var body: some View {
        Image(systemName: systemName)
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(tint)
            .frame(width: 32, height: 32)
            .background(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(Color.white.opacity(0.055))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .stroke(Color.white.opacity(0.09), lineWidth: 1)
            )
    }
}

struct HeaderIconButton: View {
    let systemName: String
    let help: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: systemName)
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(HazelTheme.muted)
                .frame(width: 30, height: 30)
                .background(Circle().fill(Color.white.opacity(0.04)))
                .overlay(Circle().stroke(Color.white.opacity(0.08), lineWidth: 1))
        }
        .buttonStyle(.plain)
        .help(help)
    }
}

struct LimeToggleStyle: ToggleStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        Button {
            withAnimation(.easeInOut(duration: 0.16)) {
                configuration.isOn.toggle()
            }
        } label: {
            ZStack {
                Capsule()
                    .fill(configuration.isOn ? HazelTheme.accent : Color.white.opacity(0.14))
                    .frame(width: 46, height: 26)
                    .overlay(
                        Capsule()
                            .stroke(Color.white.opacity(configuration.isOn ? 0 : 0.1), lineWidth: 1)
                    )
                    .shadow(
                        color: configuration.isOn ? HazelTheme.accent.opacity(0.55) : .clear,
                        radius: 8
                    )
                HStack(spacing: 0) {
                    if configuration.isOn { Spacer(minLength: 0) }
                    Circle()
                        .fill(Color.white)
                        .frame(width: 20, height: 20)
                        .shadow(color: .black.opacity(0.25), radius: 2, y: 1)
                    if !configuration.isOn { Spacer(minLength: 0) }
                }
                .padding(3)
            }
            .frame(width: 46, height: 26)
            .opacity(isEnabled ? 1 : 0.45)
        }
        .buttonStyle(.plain)
        .accessibilityValue(configuration.isOn ? "On" : "Off")
    }
}

struct PrimaryActionButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 12, weight: .bold))
            .lineLimit(1)
            .fixedSize(horizontal: true, vertical: false)
            .foregroundStyle(Color(red: 16 / 255, green: 24 / 255, blue: 7 / 255))
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .fill(HazelTheme.accent.opacity(configuration.isPressed ? 0.78 : 1))
            )
            .shadow(color: HazelTheme.accent.opacity(configuration.isPressed ? 0.15 : 0.35), radius: 8)
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
    }
}

struct GlassActionButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 12, weight: .semibold))
            .lineLimit(1)
            .fixedSize(horizontal: true, vertical: false)
            .foregroundStyle(HazelTheme.text.opacity(configuration.isPressed ? 0.72 : 0.92))
            .padding(.horizontal, 10)
            .padding(.vertical, 9)
            .background(
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .fill(Color.white.opacity(configuration.isPressed ? 0.035 : 0.065))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .stroke(Color.white.opacity(0.13), lineWidth: 1)
            )
    }
}
