import SwiftUI

/// The clean style's few values and pieces. One place, so every screen matches.
enum Clean {
    static let card = Dial.box
    static let raised = Dial.raised
    static let dim = Dial.ink.opacity(0.68)
    static let radius: CGFloat = 20
    // The motion table of docs/COOL.md, in one place. Keyboard actions, typing, Send and scrolling stay instant.
    /// Opacity of a mark, and short exits.
    static let ink = Animation.easeOut(duration: 0.12)
    /// Details or one new group opening.
    static let reveal = Animation.timingCurve(0.23, 1, 0.32, 1, duration: 0.18)
    /// A nearby selection or an effort stop landing.
    static let snap = Animation.spring(duration: 0.15, bounce: 0)
    /// Making space under a folder, changing a pose.
    static let fold = Animation.spring(duration: 0.2, bounce: 0)
    /// Where a panel came from.
    static let panel = Animation.spring(duration: 0.22, bounce: 0)
    /// One confirmed handoff along a curve.
    static let pass = Animation.easeInOut(duration: 0.28)

    static func title(_ style: Font.TextStyle = .headline) -> Font {
        style == .subheadline || style == .caption2 ? Dial.text(style).weight(.semibold) : Dial.text(style).weight(.bold)
    }

    static func bytes(_ value: Double) -> String {
        ByteCountFormatter.string(fromByteCount: Int64(value), countStyle: .memory)
    }

    /// Calm until it matters.
    static func load(_ fraction: Double) -> Color { fraction >= 0.95 ? Dial.red : Dial.ink.opacity(fraction >= 0.85 ? 1 : 0.75) }
}

extension View {
    func cleanTarget() -> some View {
        frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
    }

    func cleanCard(padding: CGFloat = 16, radius: CGFloat = Clean.radius) -> some View {
        self.padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Clean.card, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
    }
}

/// A sheet exactly as high as what its scroll view holds, and the whole screen only when that is more.
private struct FitSheet: ViewModifier {
    @State private var height: CGFloat = 0
    func body(content: Content) -> some View {
        content
            .onScrollGeometryChange(for: CGFloat.self) {
                ($0.contentSize.height + $0.contentInsets.top + $0.contentInsets.bottom).rounded()
            } action: { _, new in height = new }
            .presentationDetents(height > 0 ? [.height(height)] : [.large])
    }
}

extension View {
    func fitSheet() -> some View { modifier(FitSheet()) }
}

struct CleanHeading: View {
    var text: String
    var body: some View {
        Text(text).font(Clean.title()).foregroundStyle(Dial.ink.opacity(0.9))
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityAddTraits(.isHeader)
    }
}

/// A quiet text action with the whole target inside the button label.
struct CleanTextAction: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.cleanTarget()
            .modifier(PressEffect(pressed: configuration.isPressed))
    }
}

extension EnvironmentValues {
    /// Buttons in a row that share its width, so they sit equally far apart.
    @Entry var wideButtons = false
}

/// A capsule button. `primary` is the one white button of a screen or card.
struct CleanButtonStyle: ButtonStyle {
    var primary = false
    var tint: Color = Dial.ink
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.wideButtons) private var wide
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Dial.text(.subheadline).weight(.semibold))
            .multilineTextAlignment(.center)
            .padding(.horizontal, 14)
            .frame(minWidth: 44, maxWidth: wide ? .infinity : nil, minHeight: 44)
            .foregroundStyle(primary ? Dial.page : tint)
            .background(primary ? Dial.ink : Dial.raised, in: Capsule())
            .opacity(isEnabled ? 1 : 0.35)
            .contentShape(Rectangle())
            .modifier(PressEffect(pressed: configuration.isPressed))
    }
}

struct CleanError: View {
    var text: String?
    var body: some View {
        if let text {
            Label(text, systemImage: "exclamationmark.circle")
                .font(Dial.text(.footnote)).foregroundStyle(Dial.red)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// Whether the Mac has been silent for long enough to say so. Nothing for 6 seconds, one line, and after 45 what helps.
@MainActor @Observable final class Reach {
    static let shared = Reach()
    private(set) var stage = 0
    @ObservationIgnored private var silent: Set<String> = []
    @ObservationIgnored private var clock: Task<Void, Never>?

    /// `source` is whoever is asking the Mac: the state loop or one chat.
    func set(_ source: String, down: Bool) {
        if down { silent.insert(source) } else { silent.remove(source) }
        if silent.isEmpty {
            clock?.cancel()
            clock = nil
            if stage != 0 { stage = 0 }
        } else if clock == nil {
            clock = Task {
                try? await Task.sleep(for: .seconds(6))
                guard !Task.isCancelled else { return }
                stage = 1
                try? await Task.sleep(for: .seconds(39))
                guard !Task.isCancelled else { return }
                stage = 2
            }
        }
    }
}

/// Offline, connecting and stale, in one quiet line.
struct CleanBanner: View {
    var model = AppModel.shared
    var reach = Reach.shared
    var clean = CleanModel.shared
    var body: some View {
        TimelineView(.periodic(from: .now, by: 10)) { context in
            let stale = model.lastUpdate.map { context.date.timeIntervalSince($0) > 90 } ?? true
            if case .offline(let why) = model.link, why.contains("Pair again") { line(why) }
            else if reach.stage == 1 { line("Looking for your Mac…") }
            else if reach.stage == 2 {
                VStack(spacing: 6) {
                    line("Still looking. Check that your Mac is awake, Crew is open on it, and both are on the same Wi-Fi.")
                    Button(AwayAddressRule.offer) {
                        clean.settingsPage = .away
                        clean.sheet = .settings
                    }
                    .font(Dial.text(.footnote).weight(.semibold))
                    .foregroundStyle(Dial.ink)
                }
            }
            else if model.link == .live && stale { line("No news for a while") }
        }
    }
    private func line(_ text: String) -> some View {
        Text(text).font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity)
    }
}

struct Ring: View {
    var fraction: Double?
    var label: String
    var size: CGFloat = 34
    @ScaledMetric(relativeTo: .caption2) private var diameter: CGFloat = 34
    var body: some View {
        let side = min(44, diameter * size / 34)
        ZStack {
            Circle().stroke(Dial.ink.opacity(0.14), lineWidth: 2.5)
            if let fraction {
                Circle().trim(from: 0, to: max(0.02, min(1, fraction)))
                    .stroke(Clean.load(fraction), style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                    .rotationEffect(.degrees(-90))
            }
            Text(label).font(Clean.title(.caption2))
                .minimumScaleFactor(0.6).lineLimit(1).padding(4)
        }
        .frame(width: side, height: side)
        .cleanTarget()
    }
}

/// A calm horizontal bar with its name and value. No value, no bar.
struct MeterBar: View {
    var name: String
    var value: String
    var fraction: Double?
    @Environment(\.dynamicTypeSize) private var type
    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            let layout = type.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
                : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 8))
            layout {
                Text(name).foregroundStyle(Clean.dim)
                if !type.isAccessibilitySize { Spacer(minLength: 0) }
                Text(value).monospacedDigit().layoutPriority(1)
            }
            .font(Dial.text(.footnote))
            if let fraction {
                Capsule().fill(Dial.ink.opacity(0.1)).frame(height: 4)
                    .overlay(alignment: .leading) {
                        GeometryReader { geo in
                            Capsule().fill(Clean.load(fraction)).frame(width: max(0, geo.size.width * min(1, max(0, fraction))))
                        }
                    }
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// A tool's name as people write it, never the inside word.
func toolName(_ tool: String) -> String {
    switch tool.lowercased() {
    case "claude", "claude-code": "Claude"
    case "chief": "Alfred"
    default: tool.prefix(1).uppercased() + tool.dropFirst()
    }
}

/// What a session is called and how it is doing, in words and a colour.
extension AgentState {
    var cleanLabel: String { switch self { case .working: "Working"; case .waiting: "Needs you"; case .done: "Your turn"; case .idle: "Idle"; case .failed: "Failed" } }
    var cleanColor: Color { switch self { case .working: Dial.ink; case .waiting: Dial.ink; case .done: Dial.ink; case .idle: Clean.dim; case .failed: Dial.red } }
}

/// The one moving working mark: a turning ring, or four dots that fill. Core Animation moves it, and only while
/// it is in a window, the app is in front, and neither Low Power Mode nor Reduce Motion is on.
struct WorkingMark: View {
    enum Style { case ring, dots }
    var style = Style.ring
    @Environment(\.accessibilityReduceMotion) private var still
    @Environment(\.scenePhase) private var scenePhase
    @State private var lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled

    var body: some View {
        Layer(style: style, moving: !still && !lowPower && scenePhase == .active)
            .frame(width: style == .ring ? 12 : 25, height: style == .ring ? 12 : 4)
            .accessibilityHidden(true)
            .onReceive(NotificationCenter.default.publisher(for: .NSProcessInfoPowerStateDidChange).receive(on: RunLoop.main)) { _ in
                lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
            }
    }

    private struct Layer: UIViewRepresentable {
        var style: Style
        var moving: Bool
        func makeUIView(context: Context) -> MarkView { MarkView(style) }
        func updateUIView(_ view: MarkView, context: Context) {
            view.moving = moving
            view.animate()
        }
    }

    private final class MarkView: UIView {
        private let style: Style
        private var parts: [CALayer] = []
        var moving = false

        init(_ style: Style) {
            self.style = style
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            if style == .ring {
                let ring = CAShapeLayer()
                ring.frame = CGRect(x: 0, y: 0, width: 12, height: 12)
                ring.path = CGPath(ellipseIn: ring.bounds, transform: nil)
                ring.fillColor = nil
                ring.strokeColor = UIColor(white: 0.66, alpha: 1).cgColor
                ring.lineWidth = 1.8
                ring.lineCap = .round
                ring.strokeEnd = 0.72
                parts = [ring]
            } else {
                parts = (0..<4).map { i in
                    let dot = CALayer()
                    dot.frame = CGRect(x: CGFloat(i) * 7, y: 0, width: 4, height: 4)
                    dot.cornerRadius = 2
                    dot.backgroundColor = UIColor(Dial.ink).resolvedColor(with: traitCollection).cgColor
                    return dot
                }
            }
            parts.forEach(layer.addSublayer)
        }

        @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            animate()
        }

        func animate() {
            let go = moving && window != nil
            for (i, part) in parts.enumerated() {
                // Still: an open ring, or two dots of four.
                if style == .dots { part.opacity = i < 2 ? 0.75 : 0.2 }
                guard go else { part.removeAllAnimations(); continue }
                guard part.animation(forKey: "work") == nil else { continue }
                let work: CAAnimation
                if style == .ring {
                    let turn = CABasicAnimation(keyPath: "transform.rotation.z")
                    turn.fromValue = 0
                    turn.toValue = 2 * Double.pi
                    turn.duration = 1
                    work = turn
                } else {
                    let fill = CAKeyframeAnimation(keyPath: "opacity")
                    fill.values = [0.2, 0.75]
                    fill.keyTimes = [0, NSNumber(value: Double(i + 1) / 5), 1]
                    fill.calculationMode = .discrete
                    fill.duration = 1.4
                    work = fill
                }
                work.repeatCount = .infinity
                work.isRemovedOnCompletion = false
                part.add(work, forKey: "work")
            }
        }
    }
}
