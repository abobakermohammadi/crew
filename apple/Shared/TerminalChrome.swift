// The CLI look, for iPhone and Watch.
//   .terminalBox("orchard", trailing: "2m", hints: "n new · t team")   box with the title set into its top border
//       titleColor: a tool's own accent, orange by default
//   DecodeText("orchard")        resolves from random glyphs once, in 250 ms
//   .cellSweep(trigger: rev)        a bright column passes once when `trigger` changes
//   .cellGlitch(trigger: error)     one 120 ms flicker
//   .cellDissolve(progress)         0 = whole, 1 = gone, cell by cell (animatable)
//   CellText.sparkline(values) / CellText.bar(fraction, width:)
// Effects run only on arrival or dismissal, hold no timer afterwards and are off with Reduce Motion.
// Cell effects are an idea from tachyonfx (MIT, github.com/junkdog/tachyonfx); no code is copied.
import SwiftUI

// MARK: - Box

private struct TerminalBoxStyle: ViewModifier {
    var title: String?
    var trailing: String?
    var hints: String?
    var color: Color
    var titleColor: Color
    var padding: CGFloat

    func body(content: Content) -> some View {
        content
            .padding(padding)
            .padding(.top, title == nil ? 0 : 4)
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(color, lineWidth: 1))
            // Real text on the border, so it grows with Dynamic Type and VoiceOver reads it.
            .overlay(alignment: .topLeading) {
                if let title {
                    HStack(spacing: 8) {
                        edge(title, titleColor, decode: true).accessibilityAddTraits(.isHeader)
                        Spacer(minLength: 0)
                        if let trailing { edge(trailing, Theme.dim) }
                    }
                    .padding(.horizontal, 8)
                    .alignmentGuide(.top) { $0[VerticalAlignment.center] }
                }
            }
            .overlay(alignment: .bottomLeading) {
                if let hints {
                    edge(hints, Theme.dim)
                        .padding(.horizontal, 8)
                        .alignmentGuide(.bottom) { $0[VerticalAlignment.center] }
                        .accessibilityHidden(true)
                }
            }
            // Room for the text that sticks out of the border.
            .padding(.top, title == nil ? 0 : 8)
            .padding(.bottom, hints == nil ? 0 : 8)
    }

    private func edge(_ text: String, _ color: Color, decode: Bool = false) -> some View {
        Group { if decode { DecodeText(text) } else { Text(text) } }.font(Theme.mono(.caption, .bold)).foregroundStyle(color).lineLimit(1)
            .padding(.horizontal, 4)
            .background(Color.black)
    }
}

extension View {
    func terminalBox(_ title: String? = nil, trailing: String? = nil, hints: String? = nil,
                     color: Color = Theme.orange, padding: CGFloat = 12, titleColor: Color = Theme.orange) -> some View {
        modifier(TerminalBoxStyle(title: title, trailing: trailing, hints: hints, color: color,
                                  titleColor: titleColor, padding: padding))
    }
}

// MARK: - Cell effects

private let cellGlyphs = Array("▖▗▘▝▚▞░▒▓│─╱╲<>/\\*+#$%&01")

/// A title that resolves from random glyphs, once. Monospaced, so nothing moves around it.
struct DecodeText: View {
    var text: String
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var shown: String?
    @MainActor private static var done: Set<String> = []

    init(_ text: String) { self.text = text }

    var body: some View {
        Text(shown ?? text)
            .accessibilityLabel(text)
            .task(id: text) {
                guard !reduceMotion, Self.done.insert(text).inserted else { shown = nil; return }
                let letters = Array(text), steps = 8
                for step in 0..<steps {
                    let ready = letters.count * step / steps
                    shown = String(letters.enumerated().map { i, c in
                        i < ready || c == " " ? c : cellGlyphs.randomElement() ?? c
                    })
                    try? await Task.sleep(for: .milliseconds(30))
                    if Task.isCancelled { break }
                }
                shown = nil
            }
    }
}

private struct CellSweep<Trigger: Equatable>: ViewModifier {
    var trigger: Trigger
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content.overlay {
            if !reduceMotion {
                GeometryReader { geo in
                    Rectangle().fill(Theme.paper)
                        .frame(width: 8)
                        .keyframeAnimator(initialValue: 0.0, trigger: trigger) { [width = geo.size.width] column, at in
                            // Snaps to cells; invisible before and after.
                            column.offset(x: (at * width / 8).rounded() * 8)
                                .opacity(at > 0 && at < 1 ? 0.25 : 0)
                        } keyframes: { _ in
                            LinearKeyframe(1.0, duration: 0.3)
                            MoveKeyframe(0.0)
                        }
                }
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            }
        }
    }
}

private struct CellGlitch<Trigger: Equatable>: ViewModifier {
    var trigger: Trigger
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content.keyframeAnimator(initialValue: CGFloat.zero, trigger: trigger) { [reduceMotion] view, x in
            view.offset(x: reduceMotion ? 0 : x)
        } keyframes: { _ in
            MoveKeyframe(6)
            LinearKeyframe(-4, duration: 0.04)
            LinearKeyframe(3, duration: 0.04)
            LinearKeyframe(0, duration: 0.04)
        }
    }
}

private struct CellDissolve: ViewModifier, Animatable {
    var progress: Double
    var animatableData: Double {
        get { progress }
        set { progress = newValue }
    }

    func body(content: Content) -> some View {
        if progress <= 0 {
            content
        } else {
            content.mask {
                Canvas { context, size in
                    var cells = Path()
                    let w = 8.0, h = 12.0
                    for row in 0..<Int((size.height / h).rounded(.up)) {
                        for column in 0..<Int((size.width / w).rounded(.up)) {
                            // A fixed scatter: the same cell always leaves at the same moment.
                            let order = Double((column &* 73 &+ row &* 151) % 97) / 97
                            if order >= progress { cells.addRect(CGRect(x: Double(column) * w, y: Double(row) * h, width: w, height: h)) }
                        }
                    }
                    context.fill(cells, with: .color(.black))
                }
            }
        }
    }
}

extension View {
    func cellSweep<T: Equatable>(trigger: T) -> some View { modifier(CellSweep(trigger: trigger)) }
    func cellGlitch<T: Equatable>(trigger: T) -> some View { modifier(CellGlitch(trigger: trigger)) }
    func cellDissolve(_ progress: Double) -> some View { modifier(CellDissolve(progress: progress)) }
}

// MARK: - Widgets made of characters

enum CellText {
    /// Braille columns, two values per character, `values` in 0...1.
    static func sparkline(_ values: [Double]) -> String {
        let left: [Int] = [0x00, 0x40, 0x44, 0x46, 0x47], right: [Int] = [0x00, 0x80, 0xA0, 0xB0, 0xB8]
        func level(_ v: Double) -> Int { v.isFinite ? min(4, max(v > 0 ? 1 : 0, Int((v * 4).rounded()))) : 0 }
        var out = ""
        var i = 0
        while i < values.count {
            let code = 0x2800 + left[level(values[i])] + (i + 1 < values.count ? right[level(values[i + 1])] : 0)
            if let scalar = Unicode.Scalar(code) { out.append(Character(scalar)) }
            i += 2
        }
        return out
    }

    /// "▓▓▓▒░" for a fraction in 0...1.
    static func bar(_ fraction: Double, width: Int = 8) -> String {
        let filled = max(0, min(Double(width), (fraction.isFinite ? fraction : 0) * Double(width)))
        let whole = Int(filled), half = whole < width && filled - Double(whole) >= 0.25 ? 1 : 0
        return String(repeating: "▓", count: whole) + String(repeating: "▒", count: half)
            + String(repeating: "░", count: width - whole - half)
    }

    /// The spinner each tool shows in its own terminal.
    static func spinner(_ kind: AgentKind) -> [String] {
        switch kind {
        case .codex: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]
        case .antigravity: ["◐", "◓", "◑", "◒"]
        default: ["·", "✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳", "✢"]
        }
    }
}
