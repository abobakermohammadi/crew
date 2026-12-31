import SwiftUI

/// The two looks. The iPhone chooses; the watch can switch on its own. Clean is the default.
enum Face {
    static var clean: Bool {
        #if DEBUG
        if CleanDemo.on { return true }
        #endif
        return UserDefaults.standard.string(forKey: "style") != "cli"
    }

    /// Clean is the system font at its own styles, so it follows Dynamic Type; CLI is monospaced.
    static func font(_ style: Font.TextStyle, _ weight: Font.Weight = .regular) -> Font {
        guard clean else { return .system(style, design: .monospaced, weight: weight) }
        switch style {
        case .footnote, .caption, .caption2: return .system(.footnote, weight: weight)
        default: return .system(.body, weight: weight)
        }
    }

    /// Large numbers only: Ultra Light is too faint under 28 points.
    static func thin(_ size: CGFloat) -> Font { .system(size: max(28, size), weight: .ultraLight) }

    // Screens both looks share ask here; CLI keeps the colour it had.
    static var dim: Color { clean ? Clean.dim : Theme.dim }
    static var red: Color { clean ? Clean.red : Theme.red }
    static func loud(_ cli: Color) -> Color { clean ? Clean.cream : cli }
}

/// Neutral greys from `Ground` (docs/DIAL.md), on a pure black page. Red is only for real warnings.
/// `cream` is text and every light part, `ink` the dark words on such a part.
enum Clean {
    static let orange = Color(red: 217/255, green: 119/255, blue: 87/255)
    static let blue = Color(red: 74/255, green: 144/255, blue: 232/255)
    static let green = Color(red: 70/255, green: 185/255, blue: 143/255)
    static func accent(_ kind: AgentKind) -> Color {
        switch kind {
        case .claude: orange
        case .antigravity: blue
        case .codex: cream
        default: green
        }
    }
    static let page = Color.black
    static let ink = Ground.color(Ground.page)
    static let cream = Ground.color(Ground.text)
    static let card = Ground.color(Ground.box)
    static let knob = Ground.color(Ground.raised)
    static let red = Color(red: 1, green: 138 / 255, blue: 132 / 255)
    static let dim = cream.opacity(0.72)
    static let line = Color.white.opacity(Ground.line)

    static func tint(_ used: Double) -> Color { used >= 0.85 ? red : cream }
    static func creature(_ kind: AgentKind, tool: String) -> Color { cream }
}

struct WatchDetail: ShapeStyle {
    func resolve(in environment: EnvironmentValues) -> Color {
        Clean.cream.opacity(environment.colorSchemeContrast == .increased ? 0.9 : 0.72)
    }
}

/// An outline for raised shapes, only when the owner asks for more contrast.
struct WatchEdge: View {
    var radius: CGFloat
    @Environment(\.colorSchemeContrast) private var contrast

    var body: some View {
        if contrast == .increased {
            RoundedRectangle(cornerRadius: radius, style: .continuous)
                .strokeBorder(Clean.cream.opacity(0.6), lineWidth: 1)
                .allowsHitTesting(false)
        }
    }
}

struct Hairline: View {
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.displayScale) private var scale

    var body: some View {
        Rectangle().fill(contrast == .increased ? Clean.cream.opacity(0.5) : Clean.line)
            .frame(height: 1 / scale)
            .accessibilityHidden(true)
    }
}

extension View {
    func cleanCard(_ padding: CGFloat = 10, radius: CGFloat = 18) -> some View {
        self.padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Clean.card, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
            .overlay { WatchEdge(radius: radius) }
    }

    /// A row of a list: words on the page, a hairline above.
    func hairRow(_ padding: CGFloat = 7) -> some View {
        self.padding(.vertical, padding).padding(.horizontal, 4)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .overlay(alignment: .top) { Hairline() }
    }

    /// The black page, light words on it. CLI is left as it was.
    @MainActor @ViewBuilder func cleanScreen() -> some View {
        if Face.clean {
            self.foregroundStyle(Clean.cream)
                .font(Face.font(.body))
                .dynamicTypeSize(.large...)
                .containerBackground(Clean.page, for: .navigation)
        } else {
            self
        }
    }
}

/// The one instrument: a ring of ticks, lit up to a real share. Drawn once, never moves by itself.
struct WatchDial: View {
    /// nil draws the empty ring: nothing is known.
    var fraction: Double?
    var ticks = 60
    var tint = Clean.cream
    @Environment(\.colorSchemeContrast) private var contrast

    var body: some View {
        Canvas { context, size in
            let unit = min(size.width, size.height) / 160
            let scale = max(unit, 0.45)
            let radius = min(size.width, size.height) / 2 - 2 * scale
            let share = min(1, max(0, fraction ?? 0))
            let lit = share > 0 ? max(1, Int((share * Double(ticks)).rounded())) : 0
            let off = tint.opacity(contrast == .increased ? 0.5 : 0.28)
            for i in 0..<ticks {
                let on = i < lit
                // The last lit ticks stand taller: that is where the share ends.
                let grow = on && ticks >= 40 ? max(0, 1 - abs(Double(i - lit + 2)) / 3) : 0
                let angle = Double(i) / Double(ticks) * 2 * .pi - .pi / 2
                let inner = radius - (9 + 8 * grow) * scale, outer = radius
                var path = Path()
                path.move(to: CGPoint(x: size.width / 2 + cos(angle) * inner, y: size.height / 2 + sin(angle) * inner))
                path.addLine(to: CGPoint(x: size.width / 2 + cos(angle) * outer, y: size.height / 2 + sin(angle) * outer))
                context.stroke(path, with: .color(on ? tint : off),
                               style: StrokeStyle(lineWidth: max(1, (2 + grow) * scale), lineCap: .round))
            }
        }
        .accessibilityHidden(true)
    }
}

struct SectionTitle: View {
    var text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(text).font(Face.font(.footnote, .semibold)).foregroundStyle(WatchDetail())
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, 4).padding(.top, 12)
            .accessibilityAddTraits(.isHeader)
    }
}

/// Always draw the current value. Unknown and zero share a track, never a label.
struct WatchArc: View {
    var fraction: Double?
    var tint: Color
    var width: CGFloat = 3

    var body: some View {
        ZStack {
            Circle().strokeBorder(Clean.cream.opacity(0.2), lineWidth: width)
            if let fraction, fraction > 0 {
                Circle().inset(by: width / 2).trim(from: 0, to: min(fraction, 1))
                    .stroke(tint, style: StrokeStyle(lineWidth: width, lineCap: .round))
                    .rotationEffect(.degrees(-90))
            }
        }
        .accessibilityHidden(true)
    }
}

struct WatchMark: View {
    var state: AgentState
    var body: some View {
        Group {
            switch state {
            case .working: WatchArc(fraction: 0.75, tint: Clean.cream, width: 2)
            case .done: Image(systemName: "checkmark").foregroundStyle(Clean.cream)
            case .waiting: Image(systemName: "questionmark.circle.fill").foregroundStyle(Clean.cream)
            case .failed: Image(systemName: "exclamationmark.triangle").foregroundStyle(Clean.red)
            case .idle: Color.clear
            }
        }
        .font(.caption2.weight(.semibold))
        .frame(width: 14, height: 14)
        .accessibilityHidden(true)
    }
}

/// Alfred, small, driven only by what Chief really does. Still with Reduce Motion, low power or a lowered wrist.
struct AlfredFace: View {
    var state: AlfredState = .idle
    var size: CGFloat = 44

    var body: some View {
        AlfredView(state: state, size: size, lowPower: true, compact: true)
    }

    /// What he is doing right now, from the chat's live turn.
    static func state(_ agent: Agent?, live: LiveTurn?, replied: Bool = false) -> AlfredState {
        if let verb = live?.verb.lowercased() { return verb.contains("read") || verb.contains("watch") ? .reading : .thinking }
        if agent?.state == .working { return .thinking }
        return replied ? .replying : .idle
    }
}
