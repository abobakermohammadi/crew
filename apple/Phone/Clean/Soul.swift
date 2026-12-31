import SwiftUI

extension View {
    /// The light sheet under a dark instrument: what matters now (docs/PHONE-SOUL.md).
    func lightSheet(top: CGFloat = 34, bottom: CGFloat = 46) -> some View {
        frame(maxWidth: .infinity)
            .foregroundStyle(Dial.ink)
            .background(Dial.page, in: UnevenRoundedRectangle(topLeadingRadius: top, bottomLeadingRadius: bottom,
                                                             bottomTrailingRadius: bottom, topTrailingRadius: top, style: .continuous))
            .environment(\.colorScheme, .light)
    }
}

/// The large instrument: a ring of ticks, lit up to a real share. The tall ticks stand at its end and move on only
/// when `beat` changes, which happens only when something really happened. Core Animation draws and moves it.
struct LivingDial: UIViewRepresentable {
    var share: Double
    var beat: Int = 0
    var ticks = 64
    @Environment(\.accessibilityReduceMotion) private var still

    func makeUIView(context: Context) -> DialView { DialView() }
    func updateUIView(_ view: DialView, context: Context) {
        view.set(share: min(1, max(0, share)), beat: beat, ticks: ticks,
                 moving: !still && !ProcessInfo.processInfo.isLowPowerModeEnabled)
    }

    final class DialView: UIView {
        private let faint = CAShapeLayer(), bright = CAShapeLayer(), peak = CAShapeLayer()
        private var share = 0.0, beat = 0, ticks = 64, drawn = CGSize.zero, angle: CGFloat = 0, shown = false

        override init(frame: CGRect) {
            super.init(frame: frame)
            isUserInteractionEnabled = false
            backgroundColor = .clear
            [faint, bright, peak].forEach(layer.addSublayer)
        }
        @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

        func set(share: Double, beat: Int, ticks: Int, moving: Bool) {
            let changed = share != self.share || ticks != self.ticks
            let beaten = beat != self.beat
            (self.share, self.beat, self.ticks) = (share, beat, ticks)
            if changed { draw() }
            // Each event carries the tall ticks a few steps on; a new share takes them to its end.
            let target = CGFloat(share) * 2 * .pi + CGFloat(beat % ticks) * 2 * .pi / CGFloat(ticks) * 5
            guard changed || beaten || !shown else { return }
            var to = target
            while to < angle { to += 2 * .pi }
            let from = (peak.presentation()?.value(forKeyPath: "transform.rotation.z") as? CGFloat) ?? angle
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            peak.setValue(to, forKeyPath: "transform.rotation.z")
            CATransaction.commit()
            if moving && shown && window != nil {
                let spring = CASpringAnimation(keyPath: "transform.rotation.z")
                spring.fromValue = from > to ? from - 2 * .pi : from
                spring.toValue = to
                spring.damping = 18
                spring.stiffness = 90
                spring.duration = spring.settlingDuration
                peak.add(spring, forKey: "beat")
            }
            angle = to.truncatingRemainder(dividingBy: 2 * .pi)
            peak.setValue(angle, forKeyPath: "transform.rotation.z")
            shown = true
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            if bounds.size != drawn { draw() }
        }

        private func tick(_ angle: CGFloat, inner: CGFloat, outer: CGFloat, width: CGFloat) -> CGPath {
            let middle = CGPoint(x: bounds.midX, y: bounds.midY)
            let line = CGMutablePath()
            line.move(to: CGPoint(x: middle.x + cos(angle) * inner, y: middle.y + sin(angle) * inner))
            line.addLine(to: CGPoint(x: middle.x + cos(angle) * outer, y: middle.y + sin(angle) * outer))
            return line.copy(strokingWithWidth: width, lineCap: .round, lineJoin: .round, miterLimit: 1)
        }

        private func draw() {
            drawn = bounds.size
            let side = min(bounds.width, bounds.height)
            guard side > 0 else { return }
            let scale = max(0.45, side / 240), radius = side / 2 - 16 * scale
            let on = CGMutablePath(), off = CGMutablePath(), tall = CGMutablePath()
            let lit = share > 0 ? max(1, Int((share * Double(ticks)).rounded())) : 0
            for i in 0..<ticks {
                let a = CGFloat(i) / CGFloat(ticks) * 2 * .pi - .pi / 2
                (i < lit ? on : off).addPath(tick(a, inner: radius, outer: radius + 12 * scale, width: 2.2 * scale))
            }
            // Drawn at twelve o'clock and turned to where they stand. Nothing at work, no tall ticks.
            if share > 0 {
                for (i, grow) in [0.3, 0.65, 1, 0.65, 0.3].enumerated() {
                    let a = CGFloat(i - 2) / CGFloat(ticks) * 2 * .pi - .pi / 2
                    tall.addPath(tick(a, inner: radius - 3 * scale * grow, outer: radius + (12 + 13 * grow) * scale, width: (2.2 + 1.6 * grow) * scale))
                }
            }
            let ink = UIColor(Dial.ink).resolvedColor(with: traitCollection)
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            for layer in [faint, bright, peak] {
                layer.bounds = bounds
                layer.position = CGPoint(x: bounds.midX, y: bounds.midY)
            }
            faint.path = off
            faint.fillColor = ink.withAlphaComponent(0.22).cgColor
            bright.path = on
            bright.fillColor = ink.withAlphaComponent(0.92).cgColor
            peak.path = tall
            peak.fillColor = ink.cgColor
            CATransaction.commit()
        }
    }
}

/// A small smooth line that says what a chat is doing: slow swells while it reads, quick ripples while it runs
/// something, a shifting wave while it writes, flat when nothing happens. Drawn anew only when something does.
struct ActivityLine: View {
    var activity: String
    var at: Int
    var quiet = false
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var drawn: CGFloat = 1

    var body: some View {
        Wave(activity: activity, at: at, quiet: quiet)
            .trim(from: 0, to: drawn)
            .stroke(Dial.ink.opacity(quiet ? 0.35 : 1), style: StrokeStyle(lineWidth: 1.6, lineCap: .round, lineJoin: .round))
            .frame(width: 40, height: 18)
            .onChange(of: "\(activity) \(at)") {
                guard !still, !quiet else { return }
                drawn = 0
                withAnimation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.6)) { drawn = 1 }
            }
            .accessibilityHidden(true)
    }

    private struct Wave: Shape {
        var activity: String
        var at: Int
        var quiet: Bool
        func path(in r: CGRect) -> Path {
            var p = Path()
            p.move(to: CGPoint(x: r.minX, y: r.midY))
            guard !quiet else {
                p.addLine(to: CGPoint(x: r.maxX, y: r.midY))
                return p
            }
            let words = activity.lowercased()
            let seed = Double(words.unicodeScalars.reduce(at / 1000) { ($0 &* 31 &+ Int($1.value)) % 100_003 })
            // How many swells and how high, by the kind of work.
            let (swells, height): (Double, Double) = words.contains("read") || words.contains("search") ? (1.5, 0.55)
                : words.contains("run") || words.contains("test") || words.contains("build") ? (4.5, 0.8)
                : words.contains("edit") || words.contains("writ") ? (3, 0.7) : (2.2, 0.65)
            for i in 1...48 {
                let t = Double(i) / 48
                let wave = sin(t * swells * 2 * .pi + seed) * 0.72 + sin(t * (swells * 1.7 + 0.6) * 2 * .pi + seed * 1.3) * 0.28
                // Calm at both ends.
                let y = r.midY - CGFloat(wave * height * sin(t * .pi)) * r.height / 2
                p.addLine(to: CGPoint(x: r.minX + r.width * CGFloat(t), y: y))
            }
            return p
        }
    }
}

/// A sleeping creature and one sentence, for a page with nothing on it.
struct Sleeping: View {
    var kind = AgentKind.claude
    var text: String
    var body: some View {
        VStack(spacing: 14) {
            Creature(kind: kind, color: Dial.ink.opacity(0.6), asleep: true).frame(width: 56, height: 40)
            Text(text).font(Dial.text(.subheadline)).foregroundStyle(Clean.dim).multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 32)
        .accessibilityElement(children: .combine)
    }
}
