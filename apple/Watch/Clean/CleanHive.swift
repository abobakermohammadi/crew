import SwiftUI

/// The owner's first idea: every running chat a bubble, like the watch's own honeycomb of apps.
/// Orange Claude, green Codex, blue Antigravity, purple everything else. It breathes while it works, a yellow
/// dot waits for you, a red one stopped. What needs you is in the middle, the rest around it.
struct HivePage: View {
    var agents: [Agent]
    var moving: Bool
    @Environment(\.accessibilityReduceMotion) private var still

    static let most = 37
    static let bubble: CGFloat = 46
    private static let step: CGFloat = 53

    /// What needs you first, then what works, then the latest.
    static func order(_ agents: [Agent]) -> [Agent] {
        func rank(_ a: Agent) -> Int {
            switch a.state { case .waiting: 0; case .failed: 1; case .working: 2; case .done: 3; case .idle: 4 }
        }
        return Array(agents.filter { !$0.isChief }.sorted { (rank($0), -$0.at, $0.id) < (rank($1), -$1.at, $1.id) }.prefix(most))
    }

    /// Honeycomb places around the middle, nearest first, never wider than the screen.
    static func places(_ count: Int, width: CGFloat) -> [CGPoint] {
        guard count > 0 else { return [] }
        let reach = count / 3 + 3
        let half = max(step, width / 2 - bubble / 2)
        var all: [CGPoint] = []
        for r in -reach...reach {
            for q in -(2 * reach)...(2 * reach) {
                let p = CGPoint(x: step * (CGFloat(q) + CGFloat(r) / 2), y: step * 0.87 * CGFloat(r))
                if abs(p.x) <= half { all.append(p) }
            }
        }
        func key(_ p: CGPoint) -> (CGFloat, CGFloat) { ((hypot(p.x, p.y) * 10).rounded(), atan2(p.y, p.x)) }
        return Array(all.sorted { key($0) < key($1) }.prefix(count))
    }

    static func color(_ kind: AgentKind) -> Color {
        switch kind {
        case .claude: Color(red: 217/255, green: 119/255, blue: 87/255)
        case .codex: Color(red: 70/255, green: 185/255, blue: 143/255)
        case .antigravity: Color(red: 74/255, green: 144/255, blue: 232/255)
        default: Color(red: 158/255, green: 125/255, blue: 229/255)
        }
    }

    var body: some View {
        let shown = Self.order(agents)
        if shown.isEmpty {
            VStack(spacing: 8) {
                Creature(kind: .claude, color: Clean.dim, asleep: true).frame(height: 34)
                Text("Nobody is here yet").font(Face.font(.footnote)).foregroundStyle(Clean.dim)
            }
        } else {
            GeometryReader { screen in
                let width = screen.size.width
                let places = Self.places(shown.count, width: width)
                let reach = places.map { abs($0.y) }.max() ?? 0
                let height = max(screen.size.height, 2 * reach + Self.bubble + 12)
                ScrollView {
                    TimelineView(.animation(minimumInterval: 1 / 12, paused: !moving || still)) { time in
                        // One slow breath for everybody.
                        let breath = moving && !still ? (1 + sin(time.date.timeIntervalSinceReferenceDate * 2.6)) / 2 : 0.5
                        ZStack {
                            ForEach(Array(zip(shown, places)), id: \.0.id) { agent, place in
                                Button { Router.shared.path.append(.chat(agent.id)) } label: { HiveBubble(agent: agent, breath: breath) }
                                    .buttonStyle(.press)
                                    .visualEffect { content, proxy in
                                        // Smaller towards the edges, as in the watch's own launcher.
                                        let view = proxy.bounds(of: .scrollView)?.size ?? .init(width: width, height: height)
                                        let me = proxy.frame(in: .scrollView)
                                        let far = max(abs(me.midX - view.width / 2) / (view.width / 2), abs(me.midY - view.height / 2) / (view.height / 2))
                                        let size = 1 - 0.55 * max(0, min(1, (far - 0.55) / 0.6))
                                        return content.scaleEffect(size).opacity(0.35 + 0.65 * size)
                                    }
                                    .position(x: width / 2 + place.x, y: height / 2 + place.y)
                                    // A dot that asks for you is never under a neighbour's ring.
                                    .zIndex(agent.state == .waiting || agent.state == .failed ? 1 : 0)
                            }
                        }
                        .frame(width: width, height: height)
                    }
                }
                .defaultScrollAnchor(.center)
                .scrollIndicators(.hidden)
            }
        }
    }
}

private struct HiveBubble: View {
    var agent: Agent
    var breath: Double

    var body: some View {
        let color = HivePage.color(agent.kind)
        let busy = agent.state == .working || (agent.team?.working ?? 0) > 0
        let rests = agent.state == .idle || agent.state == .done
        ZStack {
            if busy { Circle().stroke(color.opacity(0.2 + 0.6 * breath), lineWidth: 2.5).padding(-1 - 1.5 * breath) }
            Circle().fill(rests && !busy ? color.opacity(0.32) : color)
            Creature(kind: agent.kind, color: rests && !busy ? Clean.cream.opacity(0.75) : Clean.ink, asleep: agent.state == .idle)
                .frame(width: 28, height: 24)
        }
        .frame(width: HivePage.bubble, height: HivePage.bubble)
        .overlay(alignment: .topTrailing) {
            if agent.state == .waiting || agent.state == .failed {
                Circle().fill(agent.state == .waiting ? Theme.yellow : Clean.red).frame(width: 13, height: 13)
                    .overlay(Circle().stroke(Clean.page, lineWidth: 2))
            }
        }
        .contentShape(Circle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(agent.title), \(agent.tool), \(agent.project), \(busy ? "working" : agent.state.label)")
        .accessibilityAddTraits(.isButton)
    }
}
