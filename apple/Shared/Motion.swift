// Little payoffs, shared by iPhone and Watch.
//   CrewPayoff.between(old:new:)  which agents just earned one (compare two state.agents).
//   .payoffHop(trigger:)          one hop when `trigger` changes. Nothing with Reduce Motion.
// Each fires on a real state change only, lasts under 0.6 s and runs no timer afterwards.
import SwiftUI

enum CrewPayoff: Equatable, Sendable {
    /// Was blocked on you, is working again.
    case backToWork
    /// Finished its turn.
    case finished
    /// A lead's whole team is done.
    case teamDone

    static func between(old: [Agent], new: [Agent]) -> [String: CrewPayoff] {
        let before = Dictionary(old.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        var out: [String: CrewPayoff] = [:]
        for agent in new {
            guard let was = before[agent.id] else { continue }
            if let t = agent.team, let w = was.team, w.working + w.waiting > 0, t.working + t.waiting + t.failed == 0, t.total > 0 {
                out[agent.id] = .teamDone
            } else if was.state == .waiting && agent.state == .working {
                out[agent.id] = .backToWork
            } else if was.state == .working && agent.state == .done {
                out[agent.id] = .finished
            }
        }
        return out
    }
}

private struct PayoffHop<Trigger: Equatable>: ViewModifier {
    var trigger: Trigger
    var height: CGFloat
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    func body(content: Content) -> some View {
        content.keyframeAnimator(initialValue: CGFloat.zero, trigger: trigger) { [reduceMotion] view, up in
            view.offset(y: reduceMotion ? 0 : -up)
        } keyframes: { _ in
            SpringKeyframe(height, duration: 0.2, spring: .snappy)
            SpringKeyframe(0, duration: 0.35, spring: .bouncy)
        }
    }
}

extension View {
    func payoffHop<T: Equatable>(trigger: T, height: CGFloat = 10) -> some View {
        modifier(PayoffHop(trigger: trigger, height: height))
    }
}
