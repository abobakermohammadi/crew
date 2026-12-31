import SwiftUI

/// The iPhone's look (docs/DIAL.md, docs/PHONE-SOUL.md): neutral greys, light text, the system font. The values are
/// `Ground`'s. A light sheet is a light-mode island: there `ink` and `page` swap, so every piece reads on either side.
enum Dial {
    private static func ui(_ hex: Int, _ alpha: CGFloat = 1) -> UIColor {
        UIColor(red: CGFloat(hex >> 16) / 255, green: CGFloat(hex >> 8 & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: alpha)
    }
    private static func pair(dark: UIColor, light: UIColor) -> Color { Color(UIColor { $0.userInterfaceStyle == .light ? light : dark }) }
    static let page = pair(dark: ui(Ground.page), light: ui(Ground.text))
    static let box = pair(dark: ui(Ground.box), light: ui(Ground.page, 0.06))
    static let raised = pair(dark: ui(Ground.raised), light: ui(Ground.page, 0.1))
    static let bubble = pair(dark: ui(Ground.bubble), light: ui(Ground.page, 0.08))
    /// Text and every light part: the main button, send, progress and small marks.
    static let ink = pair(dark: ui(Ground.text), light: ui(Ground.page))
    static let line = pair(dark: UIColor(white: 1, alpha: Ground.line), light: ui(Ground.page, 0.1))
    /// Real warnings only; darker on the light sheet so it still reads.
    static let red = pair(dark: ui(0xF06A6A), light: ui(0xB3261E))
    /// Full access, so it is never missed.
    static let amber = pair(dark: ui(0xF0A93B), light: ui(0x8F5A00))
    /// The few touches of colour: one for each tool's ring.
    static func tool(_ id: String) -> Color {
        switch id {
        case "claude": pair(dark: ui(0xD97757), light: ui(0xD97757))
        case "antigravity": pair(dark: ui(0x5B9BF0), light: ui(0x3F7FD9))
        default: ink
        }
    }

    /// The system font at its own styles, so everything follows Dynamic Type. Body and chat text are 16 points.
    static func text(_ style: Font.TextStyle) -> Font {
        switch style {
        case .largeTitle: .system(.title, weight: .semibold)
        case .title, .title2: .system(.title2, weight: .semibold)
        case .title3: .system(.title3, weight: .semibold)
        case .headline: .system(.headline)
        case .body: .system(.callout)
        case .caption, .caption2: .system(.footnote)
        default: .system(style)
        }
    }
    /// Large numbers stay thin. Ultra Light only from 28 points.
    static func number(_ size: CGFloat) -> Font {
        .system(size: UIFontMetrics(forTextStyle: .title1).scaledValue(for: size), weight: size >= 28 ? .ultraLight : .regular)
    }
}

extension View {
    /// A part of a page: the page's own colour under a thin line.
    func topLine() -> some View {
        frame(maxWidth: .infinity).overlay(alignment: .top) { Rectangle().fill(Dial.line).frame(height: 1) }
    }
    /// A field, pill or bar.
    func darkCapsule(radius: CGFloat = 30) -> some View {
        foregroundStyle(Dial.ink)
            .background(Dial.box, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).strokeBorder(Dial.line))
            .environment(\.colorScheme, .dark)
    }
    func hairline() -> some View {
        overlay(alignment: .top) { Rectangle().fill(Dial.line).frame(height: 1) }
    }
}

/// A quiet pill, 52 points tall.
struct DialPillStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Dial.text(.subheadline))
            .multilineTextAlignment(.center)
            .padding(.horizontal, 24)
            .frame(minWidth: 44, minHeight: 52)
            .darkCapsule(radius: 26)
            .opacity(isEnabled ? 1 : 0.45)
            .modifier(PressEffect(pressed: configuration.isPressed))
    }
}

/// The instrument: a ring of ticks. Each one stands for something real; it is drawn by Core Animation
/// (one layer for the lit ticks, one for the faint) and redrawn only when its numbers change.
struct DialRing: View {
    /// One per tick: how much it grows, 0...1.
    var grow: [CGFloat]
    /// How many ticks, from the top, are lit.
    var lit: Int
    var body: some View {
        Ticks(grow: grow, lit: lit, ink: UIColor(Dial.ink)).accessibilityHidden(true)
    }

    /// A share of the whole, with the ticks growing where it is now.
    static func share(_ fraction: Double, ticks: Int = 60) -> DialRing {
        let lit = Int((min(1, max(0, fraction)) * Double(ticks)).rounded())
        let grow = (0..<ticks).map { i -> CGFloat in
            let gap = CGFloat(lit - 1 - i)
            return lit > 0 && gap >= 0 && gap < 4 ? 1 - gap * 0.25 : 0
        }
        return DialRing(grow: grow, lit: lit)
    }

    private struct Ticks: UIViewRepresentable {
        var grow: [CGFloat], lit: Int
        var ink: UIColor
        func makeUIView(context: Context) -> TickView { TickView() }
        func updateUIView(_ view: TickView, context: Context) { view.set(grow: grow, lit: lit, ink: ink) }
    }

    private final class TickView: UIView {
        private let bright = CAShapeLayer(), faint = CAShapeLayer()
        private var grow: [CGFloat] = [], lit = 0, drawn = CGSize.zero

        override init(frame: CGRect) {
            super.init(frame: frame)
            isUserInteractionEnabled = false
            backgroundColor = .clear
            layer.addSublayer(faint)
            layer.addSublayer(bright)
        }
        @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

        func set(grow: [CGFloat], lit: Int, ink: UIColor) {
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            bright.fillColor = ink.cgColor
            faint.fillColor = ink.withAlphaComponent(0.28).cgColor
            CATransaction.commit()
            guard grow != self.grow || lit != self.lit else { return }
            self.grow = grow
            self.lit = lit
            draw()
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            if bounds.size != drawn { draw() }
        }

        private func draw() {
            drawn = bounds.size
            let on = CGMutablePath(), off = CGMutablePath()
            let side = min(bounds.width, bounds.height), middle = CGPoint(x: bounds.midX, y: bounds.midY)
            // Room for the longest tick, scaled with the ring.
            let scale = side / 250, outer = side / 2 - 2
            for (i, g) in grow.enumerated() {
                let angle = CGFloat(i) / CGFloat(grow.count) * 2 * .pi - .pi / 2
                let length = (8 + g * 16) * max(0.6, scale), width = (1.3 + g * 2.2) * max(0.8, scale)
                let line = CGMutablePath()
                line.move(to: CGPoint(x: middle.x + cos(angle) * (outer - length), y: middle.y + sin(angle) * (outer - length)))
                line.addLine(to: CGPoint(x: middle.x + cos(angle) * outer, y: middle.y + sin(angle) * outer))
                (i < lit ? on : off).addPath(line.copy(strokingWithWidth: width, lineCap: .round, lineJoin: .round, miterLimit: 1))
            }
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            bright.path = on
            faint.path = off
            CATransaction.commit()
        }
    }
}
