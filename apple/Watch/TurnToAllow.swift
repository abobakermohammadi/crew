import SwiftUI

/// The crown fills a row of pixel blocks; the last one locks in. Turn back and nothing happens.
struct TurnToAllow: View {
    var enabled: Bool
    var allow: () -> Void

    @State private var lock = TurnLock(now: Date.timeIntervalSinceReferenceDate)
    @State private var crown = 0.0
    @State private var emptying: Task<Void, Never>?
    @FocusState private var focused: Bool

    private func tick(_ old: Int, _ new: Int) -> SensoryFeedback? {
        guard new > old else { return nil }
        let strength: Double = 0.35 + Double(new) * 0.08
        return .impact(weight: new == 8 ? .heavy : .light, intensity: min(1.0, strength))
    }

    private var blocks: Int { Int((lock.progress * 8).rounded(.down)) }

    var body: some View {
        VStack(spacing: 6) {
            Text(lock.progress >= 1 ? "locked in" : "turn up to allow")
                .font(Face.font(.footnote, .bold))
                .foregroundStyle(Face.loud(Theme.orange))
            HStack(spacing: 3) {
                ForEach(0..<8, id: \.self) { i in
                    Rectangle()
                        .fill(i < blocks ? Face.loud(Theme.orange) : .clear)
                        .overlay(Rectangle().strokeBorder(i < blocks ? Face.loud(Theme.orange) : Face.dim, lineWidth: 1))
                }
            }
            .frame(height: 24)
        }
        .padding(.vertical, 6)
        .focusable()
        .focused($focused)
        .digitalCrownRotation($crown, from: -1000, through: 1000, by: 1, sensitivity: .low,
                              isContinuous: false, isHapticFeedbackEnabled: false)
        .onChange(of: crown) {
            guard enabled else { return }
            let done = lock.turn(to: crown, now: Date.timeIntervalSinceReferenceDate)
            emptying?.cancel()
            if done {
                allow()
            } else {
                emptying = Task {
                    try? await Task.sleep(for: .seconds(2.05))
                    if !Task.isCancelled { lock.rest(now: Date.timeIntervalSinceReferenceDate) }
                }
            }
        }
        // Ticks that get stronger, then the clunk.
        .sensoryFeedback(trigger: blocks, tick)
        .onAppear { focused = true }
        .onDisappear { emptying?.cancel() }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Turn the crown up to allow")
        .accessibilityValue("\(blocks) of 8")
    }
}
