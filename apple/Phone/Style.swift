import SwiftUI

extension View {
    /// Thin outline box, like the terminal.
    func crewBox(_ color: Color = Theme.orange, padding: CGFloat = 12) -> some View {
        self.padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(color, lineWidth: 1))
    }
    func crewScreen() -> some View {
        background(Color.black.ignoresSafeArea())
            .scrollContentBackground(.hidden)
            .toolbarBackground(.black, for: .navigationBar)
    }
}

/// Down at once, back in 160 ms; retargets if pressed again midway.
struct PressEffect: ViewModifier {
    var pressed: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    func body(content: Content) -> some View {
        content
            .scaleEffect(pressed && !reduceMotion ? 0.97 : 1)
            .opacity(pressed ? 0.65 : 1)
            .animation(pressed ? nil : .spring(duration: 0.16, bounce: 0), value: pressed)
    }
}

/// For rows and choices that draw themselves.
struct PressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.modifier(PressEffect(pressed: configuration.isPressed))
    }
}

/// Side by side, or stacked when large text does not fit.
struct ButtonRow<Content: View>: View {
    @ViewBuilder var content: Content
    @Environment(\.dynamicTypeSize) private var type
    var body: some View {
        if type.isAccessibilitySize { VStack(spacing: 8) { content } } else { HStack(spacing: 8) { content } }
    }
}

struct CrewButtonStyle: ButtonStyle {
    var filled = false
    var color = Theme.orange
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Theme.mono(.body, .semibold))
            .multilineTextAlignment(.center)
            .padding(.horizontal, 16)
            .frame(minWidth: 44, minHeight: 44)
            .foregroundStyle(filled ? .black : color)
            .background(filled ? color : Theme.panel, in: RoundedRectangle(cornerRadius: 8))
            .opacity(isEnabled ? 1 : 0.4)
            .contentShape(Rectangle())
            .modifier(PressEffect(pressed: configuration.isPressed))
    }
}

struct ErrorLine: View {
    var text: String?
    @State private var flicker = 0
    var body: some View {
        if let text {
            Text("! \(text)").font(Theme.mono(.footnote)).foregroundStyle(Theme.red)
                .frame(maxWidth: .infinity, alignment: .leading)
                .cellGlitch(trigger: flicker)
                .onAppear { flicker += 1 }
        }
    }
}

/// Offline, connecting and stale states, with the time of the last update.
struct LinkBanner: View {
    var model = AppModel.shared
    var body: some View {
        TimelineView(.periodic(from: .now, by: 10)) { context in
            let stale = model.lastUpdate.map { context.date.timeIntervalSince($0) > 90 } ?? true
            switch model.link {
            case .unpaired: EmptyView()
            case .connecting: banner("connecting…", Theme.yellow)
            case .offline(let why): banner("offline: \(why)", Theme.red)
            case .live: if stale { banner("no news for a while", Theme.yellow) }
            }
        }
    }
    private func banner(_ text: String, _ color: Color) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(text)
            if let at = model.lastUpdate {
                Text("last updated \(at.formatted(date: .omitted, time: .standard))").foregroundStyle(Theme.dim)
            } else if model.state.at > 0 {
                Text("showing saved data").foregroundStyle(Theme.dim)
            }
        }
        .font(Theme.mono(.footnote))
        .foregroundStyle(color)
        .crewBox(color, padding: 8)
        .accessibilityElement(children: .combine)
    }
}

/// A creature that hops while working, jumps while waiting, stands when done and sleeps while idle.
struct LiveCreature: View {
    var agent: Agent
    var size: CGFloat
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var visible = false
    @State private var backAtIt = 0

    private var moves: Bool { agent.state == .working || agent.state == .waiting }

    var body: some View {
        TimelineView(.animation(minimumInterval: agent.state == .waiting ? 0.3 : 0.45,
                                paused: !moves || reduceMotion || !visible || scenePhase != .active)) { context in
            let step = agent.state == .waiting ? 0.3 : 0.45
            let up = moves && !reduceMotion && Int(context.date.timeIntervalSinceReferenceDate / step) % 2 == 0
            Creature(kind: agent.kind, frame: up ? 1 : 0, asleep: agent.state == .idle)
                .frame(width: size, height: size * 0.75)
                .offset(y: up && agent.state == .waiting ? -size * 0.18 : 0)
        }
        .frame(width: size, height: size * 0.95, alignment: .bottom)
        .overlay(alignment: .topTrailing) { mark }
        // One hop when it gets back to work.
        .payoffHop(trigger: backAtIt)
        .onChange(of: agent.state) { old, new in
            if old == .waiting && new == .working { backAtIt += 1 }
        }
        .onAppear { visible = true }
        .onDisappear { visible = false }
    }

    @ViewBuilder private var mark: some View {
        switch agent.state {
        case .idle: Text("z").foregroundStyle(Theme.dim).font(.system(size: size * 0.22, design: .monospaced))
        case .waiting: Text("!").foregroundStyle(Theme.yellow).font(.system(size: size * 0.28, weight: .bold, design: .monospaced))
        case .failed: Text("x").foregroundStyle(Theme.red).font(.system(size: size * 0.28, weight: .bold, design: .monospaced))
        case .working, .done: EmptyView()
        }
    }
}
