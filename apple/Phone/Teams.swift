import SwiftUI

/// One worker under a lead. `depth` is 0 for direct workers, more for workers of workers.
struct Worker: Identifiable {
    var agent: Agent
    var depth: Int
    var id: String { agent.id }
}

/// Parent to children, built once so large teams are not searched again per lead.
struct Teams {
    private let children: [String: [Agent]]

    init(_ state: CrewState) {
        children = Dictionary(grouping: state.agents.filter { $0.parentId != nil && $0.parentId != $0.id }) { $0.parentId ?? "" }
    }

    /// Everyone still on it under a lead: waiting, failed, then working, each followed by its own workers.
    /// Finished ones are left out (they only count in `team`) unless someone below them is still on it.
    func workers(of lead: String) -> [Worker] {
        var seen: Set<String> = [lead]
        func below(_ id: String, _ depth: Int) -> [Worker] {
            let sorted = (children[id] ?? []).sorted { (Self.rank($0), -$0.at, $0.id) < (Self.rank($1), -$1.at, $1.id) }
            return sorted.flatMap { agent -> [Worker] in
                guard seen.insert(agent.id).inserted else { return [] }
                let nested = below(agent.id, depth + 1)
                if Self.rank(agent) > 2 && nested.isEmpty { return [] }
                return [Worker(agent: agent, depth: depth)] + nested
            }
        }
        return below(lead, 0)
    }

    private static func rank(_ a: Agent) -> Int {
        switch a.state { case .waiting: 0; case .failed: 1; case .working: 2; case .done, .idle: 3 }
    }

    static func summary(_ lead: Agent, _ workers: [Worker]) -> String? {
        let total = lead.team?.total ?? workers.count
        guard total > 0 else { return nil }
        func count(_ s: AgentState) -> Int { workers.filter { $0.agent.state == s }.count }
        var text = "\(total) worker\(total == 1 ? "" : "s") · \(lead.team?.working ?? count(.working)) on it"
        let waiting = lead.team?.waiting ?? count(.waiting), failed = lead.team?.failed ?? count(.failed)
        if waiting > 0 { text += " · \(waiting) need\(waiting == 1 ? "s" : "") you" }
        if failed > 0 { text += " · \(failed) failed" }
        return text
    }

    /// The lead of a worker's team, following parents to the top.
    static func boss(of agent: Agent, in state: CrewState) -> Agent? {
        var seen: Set<String> = [agent.id]
        var boss: Agent?
        var next = agent.parentId
        while let id = next, seen.insert(id).inserted, let parent = state.agents.first(where: { $0.id == id }) {
            boss = parent
            next = parent.parentId
        }
        return boss
    }
}

/// Collects creatures by colour so a whole crew is a handful of fills.
struct CreatureBatch {
    private var paths: [Color: Path] = [:]

    /// Fits a creature into `rect`, feet on the bottom edge.
    mutating func add(_ kind: AgentKind, color: Color, in rect: CGRect, asleep: Bool = false) {
        let rows = Sprites.rows(kind)
        let px = min(rect.width / CGFloat(rows[0].count), rect.height / CGFloat(rows.count))
        let x0 = rect.midX - px * CGFloat(rows[0].count) / 2, y0 = rect.maxY - px * CGFloat(rows.count)
        var path = Path()
        for (y, row) in rows.enumerated() {
            for (x, c) in row.enumerated() where c == "#" || (asleep && c == "o" && y % 2 == 0) {
                path.addRect(CGRect(x: x0 + CGFloat(x) * px, y: y0 + CGFloat(y) * px, width: px, height: px))
            }
        }
        paths[color, default: Path()].addPath(path)
    }

    func draw(in context: GraphicsContext) {
        for (color, path) in paths { context.fill(path, with: .color(color), style: FillStyle(antialiased: false)) }
    }
}

private func workerColor(_ a: Agent) -> Color {
    switch a.state { case .waiting: Theme.yellow; case .failed: Theme.red; case .working, .done, .idle: a.kind.color }
}

/// A lead's row picture: a few minis peeking out behind it.
struct TeamIcon: View {
    var lead: Agent
    var workers: [Worker]

    var body: some View {
        Canvas { context, size in
            var back = CreatureBatch()
            for (i, worker) in workers.prefix(3).enumerated() {
                back.add(worker.agent.kind, color: workerColor(worker.agent).opacity(0.65),
                         in: CGRect(x: CGFloat(i) * size.width / 3, y: 0, width: size.width / 3, height: size.height * 0.34))
            }
            back.draw(in: context)
            var front = CreatureBatch()
            let top = workers.isEmpty ? 0 : size.height * 0.3
            front.add(lead.kind, color: lead.kind.color, in: CGRect(x: 4, y: top, width: size.width - 8, height: size.height - top),
                      asleep: lead.state == .idle)
            front.draw(in: context)
        }
        .frame(width: 40, height: 36)
        .accessibilityHidden(true)
    }
}

/// A payoff being played.
struct PayoffRun {
    var payoff: CrewPayoff
    var start = Date()
}

/// Every lead with its minis behind it, in one Canvas. Tap a lead to open it.
struct TeamScene: View {
    static let limit = 12
    static let slotHeight: CGFloat = 104
    private static let columns = 4
    private static let minisShown = 15

    var leads: [Agent]
    var teams: [String: [Worker]]
    var runs: [String: PayoffRun] = [:]
    var open: (Agent) -> Void
    /// How far this page is from rest while swiping between projects.
    @State private var walk: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var visible = true
    @State private var width: CGFloat = 0

    private var shown: [Agent] { Array(leads.prefix(Self.limit)) }
    private var columns: Int { max(1, min(Self.columns, shown.count)) }
    private var rows: Int { max(1, (shown.count + Self.columns - 1) / Self.columns) }
    private var paying: Bool { !reduceMotion && shown.contains { runs[$0.id] != nil } }
    private var moves: Bool {
        paying || shown.contains { lead in
            lead.state == .working || lead.state == .waiting || !(teams[lead.id] ?? []).isEmpty
        }
    }

    var body: some View {
        // Full frame rate only while a payoff plays.
        TimelineView(.animation(minimumInterval: paying ? nil : 0.15, paused: !moves || reduceMotion || !visible || scenePhase != .active)) { time in
            Canvas { context, size in
                draw(context, size, time: reduceMotion ? nil : time.date.timeIntervalSinceReferenceDate)
            }
        }
        .frame(height: CGFloat(rows) * Self.slotHeight)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .contentShape(Rectangle())
        .onGeometryChange(for: CGFloat.self) { $0.frame(in: .scrollView(axis: .horizontal)).minX.rounded() } action: { walk = $0 }
        .overlay(alignment: .topLeading) { zoomSources }
        .onTapGesture { point in
            guard width > 0 else { return }
            let index = Int(point.y / Self.slotHeight) * Self.columns + min(columns - 1, Int(point.x / (width / CGFloat(columns))))
            if shown.indices.contains(index) { open(shown[index]) }
        }
        .onScrollVisibilityChange(threshold: 0.05) { visible = $0 }
        .accessibilityRepresentation {
            VStack {
                ForEach(shown) { lead in
                    Button("\(lead.tool), \(lead.project), \(lead.state.label). \(Teams.summary(lead, teams[lead.id] ?? []) ?? "")") {
                        open(lead)
                    }
                }
            }
        }
    }

    /// Invisible boxes over the leads, for the zoom into a terminal.
    private var zoomSources: some View {
        ForEach(Array(shown.enumerated()), id: \.element.id) { index, lead in
            let slot = width / CGFloat(columns)
            Color.black.opacity(0.001)
                .frame(width: 50, height: 38)
                .zoomSource("scene-\(lead.id)")
                .offset(x: CGFloat(index % Self.columns) * slot + slot / 2 - 25,
                        y: CGFloat(index / Self.columns + 1) * Self.slotHeight - 44)
        }
        .allowsHitTesting(false)
    }

    private func draw(_ context: GraphicsContext, _ size: CGSize, time: TimeInterval?) {
        var batch = CreatureBatch()
        let slot = size.width / CGFloat(columns)
        /// 1 while a hopping creature is in the air.
        func up(_ step: Double, _ offset: Int) -> CGFloat {
            guard let time else { return 0 }
            return (Int(time / step) + offset) % 2 == 0 ? 1 : 0
        }
        for (index, lead) in shown.enumerated() {
            let x = CGFloat(index % Self.columns) * slot
            let ground = CGFloat(index / Self.columns + 1) * Self.slotHeight - 6
            let workers = teams[lead.id] ?? []
            // 0...1 through this lead's payoff, if one is playing.
            let run = reduceMotion ? nil : runs[lead.id]
            let progress = run.map { min(1, max(0, Date().timeIntervalSince($0.start) / 0.55)) }
            // Walking while the page is swiped: two steps, tied to the finger.
            let stride: CGFloat = walk != 0 && !reduceMotion && (Int(abs(walk) / 20) + index) % 2 == 0 ? 6 : 0
            let mini = min(17, (slot - 8) / 5)

            // Minis: up to three rows of five, above and behind the lead.
            for (i, worker) in workers.prefix(Self.minisShown).enumerated() {
                var jump = worker.agent.state == .failed ? 0 : up(worker.agent.state == .waiting ? 0.3 : 0.45, i)
                // A finished team jumps one after the other.
                if run?.payoff == .teamDone, let progress {
                    jump += CGFloat(sin(.pi * min(1, max(0, progress * 2 - Double(i % 5) * 0.2)))) * 5
                }
                batch.add(worker.agent.kind, color: workerColor(worker.agent),
                          in: CGRect(x: x + (slot - mini * 5) / 2 + CGFloat(i % 5) * mini,
                                     y: ground - 50 - CGFloat(i / 5 + 1) * 13 - jump * 2, width: mini - 3, height: 10))
            }
            let more = workers.count - Self.minisShown
            if more > 0 {
                context.draw(Text("+\(more)").font(.system(size: 10, design: .monospaced)).foregroundStyle(Theme.dim),
                             at: CGPoint(x: x + slot - 2, y: ground - 8), anchor: .bottomTrailing)
            }

            let lift: CGFloat = switch lead.state {
            case .working: up(0.45, index) * 3
            case .waiting: up(0.3, index) * 10
            case .done, .idle, .failed: 0
            }
            var hop = stride
            if let progress, run?.payoff != .finished { hop += CGFloat(sin(.pi * progress)) * 14 }
            if let progress, run?.payoff != .backToWork {
                // A small pixel spark.
                var spark = Path()
                for n in 0..<8 {
                    let angle = Double(n) * .pi / 4, radius = 14 + progress * 24
                    spark.addRect(CGRect(x: x + slot / 2 + cos(angle) * radius, y: ground - 22 + sin(angle) * radius, width: 3, height: 3))
                }
                context.fill(spark, with: .color(Theme.paper.opacity(1 - progress)))
            }
            batch.add(lead.kind, color: lead.kind.color,
                      in: CGRect(x: x + slot / 2 - 25, y: ground - 38 - lift - hop, width: 50, height: 38), asleep: lead.state == .idle)

            let mark: (String, Color)? = switch lead.state {
            case .waiting: ("!", Theme.yellow)
            case .failed: ("x", Theme.red)
            case .idle: ("z", Theme.dim)
            case .working, .done: nil
            }
            if let mark {
                context.draw(Text(mark.0).font(.system(size: 15, weight: .bold, design: .monospaced)).foregroundStyle(mark.1),
                             at: CGPoint(x: x + slot / 2 + 30, y: ground - 40))
            }
        }
        batch.draw(in: context)
        for row in 0..<rows {
            var line = Path()
            let y = CGFloat(row + 1) * Self.slotHeight - 5
            line.move(to: CGPoint(x: 0, y: y))
            line.addLine(to: CGPoint(x: size.width, y: y))
            context.stroke(line, with: .color(Theme.orange.opacity(0.55)), style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
        }
    }
}
