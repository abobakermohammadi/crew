import SwiftUI

// Bosses and workers. Pure values and views: no store, so they can be rendered anywhere.

extension CrewState {
    /// Workers under an agent, depth first, the ones that need you first. `depth` 0 is a direct worker.
    func crew(of id: String) -> [(agent: Agent, depth: Int)] {
        let children = Dictionary(grouping: agents.filter { $0.parentId != nil }, by: { $0.parentId ?? "" })
        var seen: Set = [id]
        var out: [(Agent, Int)] = []
        func walk(_ parent: String, _ depth: Int) {
            let sorted = (children[parent] ?? []).sorted {
                (Self.urgency($0.state), -$0.at, $0.id) < (Self.urgency($1.state), -$1.at, $1.id)
            }
            for a in sorted where seen.insert(a.id).inserted {
                out.append((a, depth))
                walk(a.id, depth + 1)
            }
        }
        walk(id, 0)
        return out
    }

    /// The top of a worker's chain: the one you can actually talk to.
    func lead(of agent: Agent) -> Agent {
        var current = agent
        var seen: Set = [agent.id]
        while let parent = current.parentId, seen.insert(parent).inserted, let next = agents.first(where: { $0.id == parent }) {
            current = next
        }
        return current
    }

    static func urgency(_ s: AgentState) -> Int {
        switch s { case .waiting: 0; case .failed: 1; case .working: 2; case .done, .idle: 3 }
    }
}

/// What a lead's page needs to know about its team.
struct TeamSummary: Equatable {
    struct Mini: Equatable { var kind: AgentKind; var state: AgentState }
    var total = 0, working = 0, waiting = 0, failed = 0, done = 0
    var minis: [Mini] = []

    init?(_ lead: Agent, workers: [Agent]) {
        total = lead.team?.total ?? workers.count
        guard total > 0 else { return nil }
        working = lead.team?.working ?? workers.filter { $0.state == .working }.count
        waiting = lead.team?.waiting ?? workers.filter { $0.state == .waiting }.count
        failed = lead.team?.failed ?? workers.filter { $0.state == .failed }.count
        done = lead.team?.done ?? workers.filter { $0.state == .done }.count
        minis = workers.filter { $0.state != .done && $0.state != .idle }
            .sorted { (CrewState.urgency($0.state), $0.id) < (CrewState.urgency($1.state), $1.id) }
            .prefix(5).map { Mini(kind: $0.kind, state: $0.state) }
    }

    var line: String {
        let head = "\(total) worker\(total == 1 ? "" : "s")"
        if waiting > 0 { return "\(head) · \(waiting) waiting" }
        if failed > 0 { return "\(head) · \(failed) failed" }
        if working > 0 { return "\(head) · \(working) on it" }
        return "\(head) · \(done >= total ? "all done" : "none busy")"
    }
    var color: Color { waiting > 0 ? Theme.yellow : failed > 0 ? Theme.red : Theme.paper }
}

/// Up to five small creatures standing behind their lead on the ground line.
struct MiniCrew: View {
    var minis: [TeamSummary.Mini]
    var up = false
    var stale = false

    var body: some View {
        Canvas { ctx, size in
            // (from the right edge?, inset, lift)
            let spots: [(Bool, CGFloat, CGFloat)] = [(false, 0, 0), (true, 0, 0), (false, 17, 17), (true, 17, 17), (false, 2, 32)]
            // Back rows first, so the front ones overlap them.
            for i in minis.indices.reversed().sorted(by: { spots[$0].2 > spots[$1].2 }) {
                let mini = minis[i], (right, inset, lift) = spots[i]
                // Short screens squeeze the back rows down rather than cutting them off.
                let rise = lift * min(1, max(0, size.height - 20) / 32)
                let box = CGRect(x: right ? size.width - inset - 24 : inset, y: size.height - 18 - rise, width: 24, height: 18)
                let color = stale ? Color(white: 0.3) : mini.state == .waiting ? Theme.yellow : mini.state == .failed ? Theme.red : mini.kind.color
                let hop: CGFloat = up && mini.state == .working && i % 2 == 0 || !up && mini.state == .working && i % 2 == 1 ? 2 : 0
                ctx.fill(Pixels.path(mini.kind, in: box.offsetBy(dx: 0, dy: -hop)), with: .color(color), style: FillStyle(antialiased: false))
            }
        }
        .accessibilityHidden(true)
    }
}

enum Pixels {
    /// The sprite fitted into `box`, feet on its bottom edge. Same shapes as `Creature`.
    static func path(_ kind: AgentKind, asleep: Bool = false, in box: CGRect) -> Path {
        let rows = Sprites.rows(kind, asleep: asleep), w = rows[0].count, h = rows.count
        let px = min(box.width / CGFloat(w), box.height / CGFloat(h))
        let ox = box.midX - px * CGFloat(w) / 2, oy = box.maxY - px * CGFloat(h)
        var path = Path()
        for (y, row) in rows.enumerated() {
            for (x, c) in row.enumerated() where c == "#" {
                path.addRect(CGRect(x: ox + CGFloat(x) * px, y: oy + CGFloat(y) * px, width: px, height: px))
            }
        }
        return path
    }
}

struct WorkerRow: View {
    var agent: Agent
    var depth: Int
    var stale = false

    var body: some View {
        HStack(spacing: 7) {
            Creature(kind: agent.kind, color: stale ? Theme.dim : nil).frame(width: 26, height: 20)
            VStack(alignment: .leading, spacing: 0) {
                Text(agent.title.isEmpty ? agent.tool : agent.title)
                    .font(Theme.mono(.footnote, .semibold)).lineLimit(2)
                HStack(spacing: 4) {
                    Text(agent.state.label).foregroundStyle(stale ? Theme.dim : agent.state.color)
                    let model = [agent.model, agent.effort].compactMap { $0 }.joined(separator: " ")
                    if !model.isEmpty { Text(model).foregroundStyle(Theme.dim).minimumScaleFactor(0.8) }
                }
                .font(Theme.mono(.caption2))
                .lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .styledBox(agent.tool, color: stale ? Theme.dim.opacity(0.4) : agent.state == .waiting ? Theme.yellow : agent.state == .failed ? Theme.red : Theme.orange.opacity(0.45),
                   padding: 7, titleColor: stale ? Theme.dim : agent.kind.color)
        .frame(minHeight: 44)
        .padding(.leading, depth > 0 ? 14 : 0)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(depth > 0 ? "Sub-worker" : "Worker") \(agent.title), \(agent.tool), \(agent.state.label). \(agent.model ?? "")")
        .accessibilityAddTraits(.isButton)
    }
}

// MARK: - Swarm

/// Where everyone stands: each lead with its workers in a honeycomb around it, clusters flowing downwards.
struct SwarmLayout {
    struct Dot { var rect: CGRect; var kind: AgentKind; var state: AgentState; var isLead: Bool }
    struct Cluster { var leadId: String; var label: String; var frame: CGRect; var dots: [Dot] }
    var clusters: [Cluster] = []
    var size = CGSize.zero

    private static let step: CGFloat = 23

    init(leads: [(lead: Agent, workers: [Agent])], width: CGFloat) {
        var row: [Cluster] = []
        var x: CGFloat = 0, y: CGFloat = 2
        func flush() {
            guard !row.isEmpty else { return }
            let shift = (width - x) / 2
            let height = row.map(\.frame.height).max() ?? 0
            for var c in row {
                let dy = y + (height - c.frame.height) / 2
                c.frame = c.frame.offsetBy(dx: shift, dy: dy)
                for i in c.dots.indices { c.dots[i].rect = c.dots[i].rect.offsetBy(dx: shift, dy: dy) }
                clusters.append(c)
            }
            y += height + 8
            x = 0
            row = []
        }

        let widest = leads.map { $0.workers.count }.max() ?? 0
        let slots = Self.slots(widest, halfWidth: width / 2 - 11)
        for (lead, workers) in leads {
            var dots = [Dot(rect: CGRect(x: -15, y: -12, width: 30, height: 24), kind: lead.kind, state: lead.state, isLead: true)]
            for (worker, p) in zip(workers, slots) {
                // The lead is wider than a cell, so its two neighbours step aside.
                let x = p.y == 0 ? p.x + (p.x < 0 ? -5 : 5) : p.x
                dots.append(Dot(rect: CGRect(x: x - 9, y: p.y - 7, width: 18, height: 14), kind: worker.kind, state: worker.state, isLead: false))
            }
            var bounds = dots.dropFirst().reduce(dots[0].rect) { $0.union($1.rect) }
            let w = min(width, max(62, bounds.width + 8))
            bounds = CGRect(x: -w / 2, y: bounds.minY - 4, width: w, height: bounds.height + 24)
            for i in dots.indices { dots[i].rect = dots[i].rect.offsetBy(dx: -bounds.minX, dy: -bounds.minY) }
            if x + w > width + 0.5 { flush() }
            row.append(Cluster(leadId: lead.id, label: lead.project,
                               frame: CGRect(x: x, y: 0, width: w, height: bounds.height), dots: dots.map {
                var b = $0
                b.rect = b.rect.offsetBy(dx: x, dy: 0)
                return b
            }))
            x += w
        }
        flush()
        size = CGSize(width: width, height: y)
    }

    /// Honeycomb cells around the middle, nearest first, never wider than the screen.
    private static func slots(_ count: Int, halfWidth: CGFloat) -> [CGPoint] {
        guard count > 0 else { return [] }
        let reach = count / 6 + 4
        var cells: [CGPoint] = []
        for r in -reach...reach {
            for q in -(2 * reach)...(2 * reach) where !(q == 0 && r == 0) {
                let p = CGPoint(x: step * (CGFloat(q) + CGFloat(r) / 2), y: step * 0.87 * CGFloat(r))
                if abs(p.x) <= halfWidth - 5 { cells.append(p) }
            }
        }
        func key(_ p: CGPoint) -> (CGFloat, CGFloat) { ((hypot(p.x, p.y) * 10).rounded(), atan2(p.y, p.x)) }
        return Array(cells.sorted { key($0) < key($1) }.prefix(count))
    }

    func lead(at point: CGPoint) -> String? { clusters.first { $0.frame.insetBy(dx: -4, dy: -4).contains(point) }?.leadId }
}

/// Everybody in one Canvas: same-coloured creatures share one path, so 200 cost a handful of fills.
struct SwarmCanvas: View {
    var layout: SwarmLayout
    var up = false
    var stale = false

    var body: some View {
        Canvas { ctx, _ in
            var paths: [Color: Path] = [:]
            var index = 0
            // Each sprite is built once, then stamped wherever it is needed.
            var stamps: [String: Path] = [:]
            for cluster in layout.clusters {
                for dot in cluster.dots {
                    index += 1
                    let asleep = stale || dot.state == .idle
                    let color: Color = Face.clean
                        ? (dot.state == .failed && !stale ? Clean.red : Clean.cream.opacity(stale || dot.state == .idle ? 0.4 : 1))
                        : stale ? Color(white: 0.3)
                        : dot.state == .waiting ? Theme.yellow : dot.state == .failed ? Theme.red
                        : dot.state == .idle ? dot.kind.color.opacity(0.4) : dot.kind.color
                    // Neighbours hop out of step, which reads as a busy crowd.
                    let hop: CGFloat = !stale && dot.state == .working && (index % 2 == 0) == up ? 2 : 0
                    let key = "\(dot.kind.rawValue)\(asleep)\(dot.isLead)"
                    let stamp = stamps[key] ?? Pixels.path(dot.kind, asleep: asleep, in: CGRect(origin: .zero, size: dot.rect.size))
                    stamps[key] = stamp
                    paths[color, default: Path()].addPath(stamp, transform: CGAffineTransform(translationX: dot.rect.minX, y: dot.rect.minY - hop))
                }
            }
            for (color, path) in paths {
                ctx.fill(path, with: .color(color), style: FillStyle(antialiased: false))
            }
            for cluster in layout.clusters {
                let limit = max(2, Int(cluster.frame.width / 8))
                let name = cluster.label.count > limit ? "\(cluster.label.prefix(limit - 1))…" : cluster.label
                ctx.draw(Text(name).font(.system(size: 13, design: .monospaced)).foregroundStyle(Face.dim),
                         at: CGPoint(x: cluster.frame.midX, y: cluster.frame.maxY - 8))
            }
        }
        .frame(width: layout.size.width, height: layout.size.height)
    }
}
