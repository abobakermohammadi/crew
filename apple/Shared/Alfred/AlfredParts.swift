import SwiftUI

/// His own colours, mapped from the app he came from to Crew's black and orange.
enum AlfredLook {
    static let ink = Color.white
    static let ink3 = Color(white: 0.45)
    static let accent = Theme.orange
    static let text = Color(white: 0.96)
    static let subtext = Color(white: 0.68)
    static let glow = Color(red: 0.98, green: 0.76, blue: 0.62)
    static let champagne = Color(red: 0.93, green: 0.84, blue: 0.68)
    static let gold = Theme.yellow
    static let shade = Color.black
    static let gentle = Animation.spring(duration: 0.45, bounce: 0.12)
    static let snap = Animation.spring(duration: 0.25, bounce: 0)
    static let bouncy = Animation.spring(duration: 0.4, bounce: 0.3)
    static let fade = Animation.easeOut(duration: 0.15)
}

// MARK: - Small parts

extension View {
    /// Places a prop by the website's percentages: x of the body width, y of the body height.
    func alfredPlace(x: CGFloat, y: CGFloat, size: CGFloat) -> some View {
        offset(x: size * x, y: size * 1.0525 * y)
    }
}

/// Three dots that hop in turn: the "thinking" beat while idle.
struct ThoughtEllipsis: View {
    let size: CGFloat
    @State private var up = false

    var body: some View {
        HStack(spacing: size * 0.021) {
            ForEach(0..<3, id: \.self) { index in
                Circle().fill(AlfredLook.subtext)
                    .frame(width: size * 0.048, height: size * 0.048)
                    .offset(y: up ? -size * 0.03 : 0)
                    .opacity(up ? 1 : 0.55)
                    .animation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true).delay(Double(index) * 0.15), value: up)
            }
        }
        .onAppear { up = true }
    }
}

/// Sound ripples beside him while the mic is open. With `animated` false (Reduce Motion, low power) the rings sit still.
struct ListeningRings: View {
    let size: CGFloat
    var animated = true
    @State private var out = false

    var body: some View {
        ZStack {
            ForEach(0..<2, id: \.self) { index in
                Circle().strokeBorder(AlfredLook.accent.opacity(0.6), lineWidth: 2)
                    .frame(width: size * 0.12, height: size * 0.12)
                    .scaleEffect(animated ? (out ? 2.2 : 0.8) : 1.0 + Double(index) * 0.6)
                    .opacity(animated ? (out ? 0 : 0.8) : 0.6 - Double(index) * 0.3)
                    .animation(animated ? .easeOut(duration: 1.2).repeatForever(autoreverses: false).delay(Double(index) * 0.5) : nil, value: out)
            }
        }
        .onAppear { out = animated }
        .onChange(of: animated) { _, on in
            // Reduce Motion turned on while he is listening: stop the loop where it is.
            var stop = Transaction(); stop.disablesAnimations = true
            withTransaction(stop) { out = on }
        }
    }
}

/// A diagonal highlight sweeps across the monocle while he thinks.
struct MonocleGlint: View {
    let active: Bool
    let size: CGFloat
    @State private var sweep = false

    var body: some View {
        let lens = size * 0.144
        Rectangle()
            .fill(LinearGradient(colors: [Color.clear, AlfredLook.ink.opacity(0.85), Color.clear], startPoint: .leading, endPoint: .trailing))
            .frame(width: lens * 0.5, height: lens * 1.4)
            .rotationEffect(.degrees(15))
            .offset(x: sweep ? lens * 1.1 : -lens * 1.1)
            .opacity(active ? 1 : 0)
            .frame(width: lens, height: lens)
            .clipShape(Circle())
            .blendMode(.screen)
            .allowsHitTesting(false)
            .onChange(of: active) { _, on in
                var reset = Transaction(); reset.disablesAnimations = true
                withTransaction(reset) { sweep = false }
                guard on else { return }
                withAnimation(.easeOut(duration: 0.8).delay(0.26)) { sweep = true }
            }
    }
}
