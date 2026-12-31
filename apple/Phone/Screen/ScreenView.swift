// Your Mac's screen on the iPhone. Open with: ScreenView(machine: name, reason: hands?.reason)
import SwiftUI

struct ScreenView: View {
    let machine: String
    /// The agent's own words about why it wants you. Shown as text, never acted on.
    let reason: String?

    @State private var session = ScreenSession()
    @State private var keyboard = false
    @AppStorage("screen.trackpad") private var trackpad = false
    @AppStorage("style") private var style = "clean"
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase

    var body: some View {
        VStack(spacing: 0) {
            header
            ZStack {
                if session.phase == .live || session.phase == .connecting {
                    ScreenSurface(session: session, trackpad: trackpad, keyboard: $keyboard)
                }
                status
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            if session.phase == .live { bar }
        }
        .background(Color.black.ignoresSafeArea())
        .overlay { if phase != .active, session.phase == .live { Color.black.ignoresSafeArea() } }
        .preferredColorScheme(.dark)
        .persistentSystemOverlays(.hidden)
        .onAppear { session.start(machine: machine) }
        .onDisappear {
            session.end()
            UIApplication.shared.isIdleTimerDisabled = false
        }
        .onChange(of: session.phase) { _, now in
            UIApplication.shared.isIdleTimerDisabled = now == .live
            if now != .live { keyboard = false }
        }
        .onChange(of: phase) { _, now in
            if now == .background {
                session.end()
                dismiss()
            }
        }
    }

    private var header: some View {
        HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: machine + (session.phase == .live && !session.control ? ", view only" : ""))
                    .foregroundStyle(Theme.orange)
                if let reason, !reason.isEmpty {
                    Text(verbatim: "agent: \(reason)").foregroundStyle(Theme.dim).lineLimit(2)
                }
                if let notice = session.notice {
                    Text(verbatim: "! \(notice)").foregroundStyle(Theme.yellow).lineLimit(3)
                }
            }
            .font(font(.caption))
            .frame(maxWidth: .infinity, alignment: .leading)
            Button { close() } label: {
                Image(systemName: "xmark").frame(width: 44, height: 32)
            }
            .foregroundStyle(Theme.paper)
            .accessibilityLabel("Close the screen")
        }
        .padding(.leading, 12)
        .padding(.vertical, 4)
    }

    @ViewBuilder private var status: some View {
        switch session.phase {
        case .idle: line("locked")
        case .connecting:
            if let code = session.enrolCode { compare(code) } else { line("connecting…") }
        case .live: EmptyView()
        case .ended(let why):
            VStack(spacing: 16) {
                line(why)
                Button("open again") { session.start(machine: machine) }.buttonStyle(AnyButtonStyle(button()))
                Button("add this iPhone") { session.enrol(machine: machine) }.buttonStyle(AnyButtonStyle(button()))
                line("To add it, first open Crew Screen on the Mac and press \"Add my iPhone\".")
                Button("close") { close() }.buttonStyle(AnyButtonStyle(button()))
            }
            .padding(24)
        }
    }

    private func compare(_ code: String) -> some View {
        VStack(spacing: 16) {
            line("Does your Mac show this code?")
            Text(verbatim: code).font(.system(size: 44, weight: .bold, design: .monospaced)).foregroundStyle(Theme.orange)
            Button("yes, same code") { session.confirmEnrol(true) }.buttonStyle(AnyButtonStyle(button(primary: true)))
            Button("no") { session.confirmEnrol(false) }.buttonStyle(AnyButtonStyle(button(tint: Theme.red)))
        }
        .padding(24)
    }

    private func line(_ text: String) -> some View {
        Text(verbatim: text).font(font(.body)).foregroundStyle(Theme.dim).multilineTextAlignment(.center)
    }

    private var bar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 4) {
                if session.control {
                    key("⌨", "Keyboard", on: keyboard) { keyboard.toggle() }
                    modifier("⌘", "cmd", "Command")
                    modifier("⌥", "alt", "Option")
                    modifier("⌃", "ctrl", "Control")
                    modifier("⇧", "shift", "Shift")
                    key("esc", "Escape") { session.key("esc") }
                    key("tab", "Tab") { session.key("tab") }
                    key("←", "Left") { session.key("left") }
                    key("↑", "Up") { session.key("up") }
                    key("↓", "Down") { session.key("down") }
                    key("→", "Right") { session.key("right") }
                    key("⏎", "Return") { session.key("return") }
                    key("paste", "Paste from this iPhone") { session.paste() }
                    key("⌘⇥", "Switch app") { session.key("tab", extra: ["cmd"]) }
                    key(trackpad ? "pad" : "touch", "Pointer mode: \(trackpad ? "trackpad" : "direct touch")") { trackpad.toggle() }
                }
                if session.displays.count > 1 { key("⧉", "Next display") { session.nextDisplay() } }
            }
            .padding(.horizontal, 8)
        }
        .frame(height: 48)
        .background(Color.black)
    }

    private func modifier(_ symbol: String, _ name: String, _ label: String) -> some View {
        key(symbol, label, on: session.mods.contains(name)) {
            if session.mods.remove(name) == nil { session.mods.insert(name) }
        }
    }

    private func key(_ title: String, _ label: String, on: Bool = false, action: @escaping () -> Void) -> some View {
        Button {
            session.touched()
            action()
        } label: {
            Text(verbatim: title)
                .font(style == "cli" ? Theme.mono(.callout, .semibold) : .callout.weight(.semibold))
                .frame(minWidth: 40, minHeight: 40)
                .padding(.horizontal, 4)
                .foregroundStyle(on ? .black : Theme.paper)
                .background(on ? Theme.orange : Theme.panel, in: RoundedRectangle(cornerRadius: style == "cli" ? 8 : 14, style: .continuous))
        }
        .accessibilityLabel(label)
    }

    private func font(_ text: Font.TextStyle) -> Font { style == "cli" ? Theme.mono(text) : .system(text) }

    private func button(primary: Bool = false, tint: Color? = nil) -> any ButtonStyle {
        if style == "cli" { return CrewButtonStyle(filled: primary, color: tint ?? (primary ? Theme.orange : Theme.paper)) }
        return CleanButtonStyle(primary: primary, tint: tint ?? .white)
    }

    private func close() {
        session.end()
        dismiss()
    }
}

/// So one screen can wear either style's buttons.
private struct AnyButtonStyle: PrimitiveButtonStyle {
    private let body: (Configuration) -> AnyView
    init(_ style: any ButtonStyle) {
        func erase(_ style: some ButtonStyle) -> (Configuration) -> AnyView {
            { configuration in AnyView(Button(configuration).buttonStyle(style)) }
        }
        body = erase(style)
    }
    func makeBody(configuration: Configuration) -> some View { body(configuration) }
}
