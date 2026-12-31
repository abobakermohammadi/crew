import SwiftUI

extension View {
    /// The thin outline box of a CLI.
    @MainActor func box(_ color: Color = Theme.orange, fill: Color = .black) -> some View {
        let clean = Face.clean
        // Clean: a soft card, colour only when it warns.
        return padding(.horizontal, 10).padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(clean ? Clean.card : fill, in: RoundedRectangle(cornerRadius: clean ? 18 : 10, style: .continuous))
            .overlay {
                if clean { WatchEdge(radius: 18) }
                else { RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(color, lineWidth: 1) }
            }
    }
}

/// Answers the finger at once: a slight squeeze (none with Reduce Motion) and a dim.
private struct Press: ViewModifier {
    var down: Bool
    var prominent = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @ViewBuilder func body(content: Content) -> some View {
        if Face.clean {
            content.overlay {
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .fill((prominent ? Clean.ink : Clean.cream).opacity(down ? 0.16 : 0))
                    .allowsHitTesting(false)
            }
        } else {
            content
                .scaleEffect(down && !reduceMotion ? 0.97 : 1)
                .opacity(down ? 0.75 : 1)
                .animation(.easeOut(duration: 0.12), value: down)
        }
    }
}

/// For rows and cards that draw themselves.
struct PressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .frame(minHeight: Face.clean ? 44 : nil)
            .contentShape(Rectangle())
            .modifier(Press(down: configuration.isPressed))
    }
}
extension ButtonStyle where Self == PressStyle {
    static var press: PressStyle { PressStyle() }
}

extension View {
    /// A titled terminal box in the CLI style, a soft card in the clean one.
    @MainActor @ViewBuilder func styledBox(_ title: String, color: Color, padding: CGFloat, titleColor: Color) -> some View {
        if Face.clean {
            box(color)
        } else {
            terminalBox(title, color: color, padding: padding, titleColor: titleColor)
        }
    }
}

struct BlockButtonStyle: ButtonStyle {
    var prominent = false
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Face.font(.body, .semibold))
            .foregroundStyle(Face.clean ? (prominent ? Clean.ink : Clean.cream) : (prominent ? Color.black : .white))
            .multilineTextAlignment(.center)
            .padding(.horizontal, 8).padding(.vertical, 4)
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(Face.clean ? (prominent ? Clean.cream : Clean.card) : (prominent ? Theme.orange : Theme.panel),
                        in: RoundedRectangle(cornerRadius: Face.clean ? 22 : 10, style: .continuous))
            .overlay { if Face.clean { WatchEdge(radius: 22) } }
            .opacity(isEnabled ? 1 : 0.4)
            .modifier(Press(down: configuration.isPressed, prominent: prominent))
    }
}
extension ButtonStyle where Self == BlockButtonStyle {
    static var block: BlockButtonStyle { BlockButtonStyle() }
    static var blockProminent: BlockButtonStyle { BlockButtonStyle(prominent: true) }
}

/// Quiet pixel night. Only the top gap between the mic and the clock and the very edges,
/// so nothing ever runs behind a creature or a word.
struct Sky: View {
    var moon = true

    var body: some View {
        // The clean style is plain charcoal.
        Canvas { ctx, size in
            guard !Face.clean else { return }
            let px = max(2, (size.width / 66).rounded())
            func block(_ x: CGFloat, _ y: CGFloat, _ side: CGFloat, _ color: Color) {
                ctx.fill(Path(CGRect(x: x, y: y, width: side, height: side)), with: .color(color), style: FillStyle(antialiased: false))
            }
            for (x, y) in [(0.33, 0.1), (0.62, 0.13), (0.015, 0.36), (0.975, 0.45), (0.02, 0.66), (0.97, 0.72)] {
                block(size.width * x, size.height * y, px * 0.8, Theme.dim.opacity(0.6))
            }
            guard moon else { return }
            let mx = size.width * 0.86, my = size.height * 0.36
            for (row, line) in ["..###", ".##..", "##...", "##...", "##...", ".##..", "..###"].enumerated() {
                for (col, c) in line.enumerated() where c == "#" {
                    block(mx + CGFloat(col) * px, my + CGFloat(row) * px, px, Theme.paper.opacity(0.7))
                }
            }
        }
        .ignoresSafeArea()
        .accessibilityHidden(true)
        .allowsHitTesting(false)
    }
}

/// The star of each page. Working hops, waiting jumps under a "!", done stands pleased, idle sleeps.
struct LiveCreature: View {
    var kind: AgentKind
    var state: AgentState
    var animate = false
    var stale = false
    /// Workers standing behind a lead.
    var minis: [TeamSummary.Mini] = []
    var tint: Color? = nil
    /// Overrides the state's symbol; "" shows none.
    var mark: String? = nil
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let busy = state == .working || state == .waiting
        let moving = !Face.clean && animate && !stale && !reduceMotion && (busy || minis.contains { $0.state == .working })
        let step = state == .waiting ? 0.3 : 0.5
        TimelineView(.animation(minimumInterval: step, paused: !moving)) { timeline in
            let up = moving && Int(timeline.date.timeIntervalSinceReferenceDate / step) % 2 == 1
            Creature(kind: kind, color: Face.clean ? Clean.cream.opacity(stale ? 0.4 : 1) : stale ? Color(white: 0.35) : tint, frame: up && busy ? 1 : 0, asleep: stale || state == .idle)
                .offset(y: up && state == .waiting ? -7 : 0)
                .overlay(alignment: .topTrailing) { badge }
                .frame(maxWidth: minis.isEmpty ? nil : .infinity)
                .background { if !minis.isEmpty { MiniCrew(minis: minis, up: up, stale: stale) } }
                // Ground line, as in the terminal mascot.
                .padding(.bottom, 3)
                .overlay(alignment: .bottom) {
                    Line().stroke(Face.clean ? .clear : Theme.orange.opacity(0.5), style: StrokeStyle(lineWidth: 1, dash: [3, 2])).frame(height: 1)
                        .padding(.horizontal, minis.isEmpty ? -16 : 0)
                }
        }
    }

    @ViewBuilder private var badge: some View {
        if let symbol {
            Text(symbol)
                .font(.system(size: 19, weight: .black, design: .monospaced))
                .foregroundStyle(Face.loud(mark == nil ? state.color : Theme.yellow))
                .offset(x: 13, y: 7)
                .accessibilityHidden(true)
        }
    }

    private var symbol: String? {
        if stale { return nil }
        if let mark { return mark.isEmpty ? nil : mark }
        switch state {
        case .waiting: return "!"
        case .failed: return "x"
        case .done: return "✓"
        case .idle: return "z"
        case .working: return nil
        }
    }

    private struct Line: Shape {
        func path(in r: CGRect) -> Path {
            Path { $0.move(to: CGPoint(x: r.minX, y: r.midY)); $0.addLine(to: CGPoint(x: r.maxX, y: r.midY)) }
        }
    }
}
