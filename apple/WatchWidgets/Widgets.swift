import SwiftUI
import WidgetKit

struct CrewEntry: TimelineEntry {
    var date = Date()
    var working = 0
    var waiting = 0
    var done = 0
    var teams = 0
    var kind = AgentKind.claude
    /// Every agent known, team members included: the whole of the ring.
    var total = 0
    var paired = true
    /// Set when the Mac could not be reached and these are the last known counts.
    var asOf: Date?
    var activity: String?
    var tool: String?
    var left: Int?
    var relevance: TimelineEntryRelevance? {
        guard paired, asOf == nil, waiting > 0 else { return nil }
        return TimelineEntryRelevance(score: 100, duration: 15 * 60)
    }

    init() {}

    init(state: CrewState, paired: Bool, fresh: Bool) {
        self.paired = paired
        guard paired else { return }
        let leads = state.leads
        let busy = state.agents.filter { $0.state == .working }
        let children = Dictionary(grouping: state.agents, by: \.parentId)
        for lead in leads {
            var group = [lead]
            var seen = Set<String>()
            var count = 0
            while let member = group.popLast() {
                guard seen.insert(member.id).inserted else { continue }
                if member.state == .working { count += 1 }
                group.append(contentsOf: children[member.id] ?? [])
            }
            working += max(count, (lead.state == .working ? 1 : 0) + (lead.team?.working ?? 0))
            total += max(seen.count, 1 + (lead.team?.total ?? 0)) - (lead.isChief && lead.state != .working ? 1 : 0)
        }
        total = max(total, working)
        let hands = state.hands ?? []
        let covered = Set(state.approvals.compactMap(\.agentId) + hands.compactMap(\.agentId))
        let requests = Set(state.approvals.map(\.id))
        let other = state.agents.filter {
            $0.state == .failed || ($0.state == .waiting && !covered.contains($0.id)
                && !requests.contains($0.approvalId ?? ""))
        }
        waiting = requests.count + hands.count + other.count
        done = state.agents.filter { $0.state == .done }.count
        teams = leads.filter { ($0.team?.total ?? 0) > 0 }.count
        let requested = state.approvals.first?.agentId ?? state.hands?.first?.agentId
        let focus = state.agents.first { $0.id == requested } ?? other.first
            ?? busy.first ?? leads.first
        kind = focus?.kind ?? .claude
        // No commands, questions or chat excerpts on the face.
        if let focus, waiting == 0, focus.state == .working {
            let who = focus.isChief ? "Alfred" : focus.tool
            let verb = focus.doing.lowercased().split(whereSeparator: \.isWhitespace).first ?? ""
            let safe = ["reading", "writing", "editing", "checking", "thinking", "testing", "building"]
            let action = safe.contains(String(verb)) ? String(verb) : "working"
            activity = "\(who) is \(action)"
        }
        if !fresh, state.at > 0 { asOf = Date(timeIntervalSince1970: Double(state.at) / 1000) }
    }

    var request: String { "\(waiting) \(waiting == 1 ? "needs" : "need") you" }
    var count: String { working == 0 ? "All quiet" : "\(working) working" }
    var line: String {
        if !paired { return "Open Crew to pair" }
        if waiting > 0 { return working > 0 ? "\(request) · \(count)" : request }
        return count
    }
    var limit: String {
        guard let tool, let left else { return "Limits unknown" }
        return "\(tool) \(left)% left"
    }
}

struct CrewProvider: TimelineProvider {
    func placeholder(in context: Context) -> CrewEntry { Self.sample }

    static var sample: CrewEntry {
        var e = CrewEntry()
        (e.working, e.waiting, e.total) = (3, 1, 5)
        e.tool = "Claude"
        e.left = 25
        return e
    }

    func getSnapshot(in context: Context, completion: @escaping (CrewEntry) -> Void) {
        if context.isPreview { return completion(placeholder(in: context)) }
        completion(CrewEntry(state: SnapshotStore.load() ?? .empty, paired: PairingStore.load() != nil, fresh: false))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<CrewEntry>) -> Void) {
        let done = UncheckedBox(value: completion)
        Task {
            var state = SnapshotStore.load() ?? .empty
            let pairing = PairingStore.load()
            var fresh = false
            if let pairing, let next = try? await GatewayClient(pairing: pairing).state(since: nil, wait: 0) {
                SnapshotStore.save(next)
                state = next
                fresh = true
            }
            var entry = CrewEntry(state: state, paired: pairing != nil, fresh: fresh)
            if fresh, let pairing, let tools = try? await GatewayClient(pairing: pairing).limits().tools {
                // The tool closest to its limit, even when there is plenty left.
                let worst = tools.filter(\.known)
                    .flatMap { tool in tool.windows.map { (tool: tool.id, window: $0) } }
                    .max { $0.window.used < $1.window.used }
                if let worst {
                    entry.tool = worst.tool == "opencode" ? "OpenCode" : worst.tool.capitalized
                    entry.left = Int(max(0, min(100, 100 - worst.window.used)))
                }
            }
            done.value(Timeline(entries: [entry], policy: .after(.now + 15 * 60)))
        }
    }
}

/// WidgetKit's completion handler is safe to call from any thread but isn't marked so.
private struct UncheckedBox<T>: @unchecked Sendable { let value: T }

/// The app's colours (`Ground`) on a black ground. Red only for a real warning.
private enum Look {
    static let page = Color.black
    static let cream = Ground.color(Ground.text)
    static let red = Color(red: 1, green: 138 / 255, blue: 132 / 255)
    static let dim = cream.opacity(0.72)

    static func font(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font { .system(size: size, weight: weight) }
}

/// A still ring of ticks, lit for the share of agents that are working.
private struct Ticks: View {
    var fraction: Double
    var tint: Color

    var body: some View {
        Canvas { context, size in
            let count = 36, radius = min(size.width, size.height) / 2
            let lit = fraction > 0 ? max(1, Int((min(1, fraction) * Double(count)).rounded())) : 0
            for i in 0..<count {
                let angle = Double(i) / Double(count) * 2 * .pi - .pi / 2
                var path = Path()
                path.move(to: CGPoint(x: size.width / 2 + cos(angle) * (radius - 5), y: size.height / 2 + sin(angle) * (radius - 5)))
                path.addLine(to: CGPoint(x: size.width / 2 + cos(angle) * (radius - 1), y: size.height / 2 + sin(angle) * (radius - 1)))
                context.stroke(path, with: .color(tint.opacity(i < lit ? 1 : 0.3)), style: StrokeStyle(lineWidth: 1.4, lineCap: .round))
            }
        }
        .widgetAccentable()
    }
}

struct CrewWidgetView: View {
    var entry: CrewEntry
    var limits = false
    @Environment(\.widgetFamily) private var family
    @Environment(\.widgetRenderingMode) private var mode
    @Environment(\.isLuminanceReduced) private var dimmed

    var body: some View {
        content
            .foregroundStyle(tint(Look.cream))
            .containerBackground(Look.page, for: .widget)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(sentence)
    }

    private var sentence: String {
        guard entry.paired else { return entry.line }
        var words = [limits ? entry.limit : entry.line]
        if !limits {
            if let activity = entry.activity, !dimmed { words.append(activity) }
            if entry.teams > 0 { words.append(teamCount) }
            if entry.left != nil { words.append(entry.limit) }
        }
        if let at = entry.asOf { words.append("As of " + at.formatted(date: .omitted, time: .shortened)) }
        return words.joined(separator: ". ")
    }

    private var teamCount: String { "\(entry.teams) team\(entry.teams == 1 ? "" : "s")" }

    private var creature: some View {
        Creature(kind: entry.kind, color: tint(Look.cream), asleep: entry.working + entry.waiting + entry.done == 0)
            .widgetAccentable()
    }

    private func tint(_ color: Color) -> Color { mode == .fullColor ? color : .white }

    private var limitColor: Color {
        if let left = entry.left, left <= 5 { return Look.red }
        switch entry.tool {
        case "Claude": return Ground.color(0xD97757)
        case "Antigravity", "Gemini": return Ground.color(0x4A90E8)
        default: return Look.cream
        }
    }

    @ViewBuilder private var content: some View {
        switch family {
        case .accessoryInline:
            Text(entry.line)
        case .accessoryRectangular:
            HStack(spacing: 7) {
                creature.frame(width: 29)
                VStack(alignment: .leading, spacing: 2) {
                    if entry.waiting > 0 {
                        Text(entry.request).widgetAccentable()
                    } else if let activity = entry.activity, !dimmed {
                        Text(verbatim: activity).privacySensitive()
                    } else { Text(entry.line) }
                    if let asOf = entry.asOf {
                        Text("As of \(asOf, style: .time)").font(Look.font(13)).foregroundStyle(tint(Look.dim))
                    } else if let left = entry.left, left <= 20 {
                        Text(entry.limit).font(Look.font(13)).foregroundStyle(tint(limitColor))
                    } else if entry.teams > 0 {
                        Text("\(entry.working) working · \(teamCount)").font(Look.font(13)).foregroundStyle(tint(Look.dim))
                    } else if entry.working > 0 && (entry.waiting > 0 || entry.activity != nil && !dimmed) {
                        Text(entry.count).font(Look.font(13)).foregroundStyle(tint(Look.dim))
                    }
                }
                .font(Look.font(15, .semibold))
                .monospacedDigit()
                .lineLimit(1)
                Spacer(minLength: 0)
            }
        case .accessoryCorner:
            creature.padding(3).widgetLabel(entry.line)
        default:
            let fraction = entry.total > 0 ? Double(entry.working) / Double(entry.total) : 0
            let value = limits ? entry.left.map(String.init) ?? "–" : String(entry.working)
            ZStack {
                AccessoryWidgetBackground()
                Ticks(fraction: limits ? Double(entry.left ?? 0) / 100 : fraction,
                      tint: tint(limits ? limitColor : entry.asOf == nil ? Look.cream : Look.dim))
                if !entry.paired { Image(systemName: "link") }
                else {
                    Text(value).font(Look.font(value.count > 2 ? 13 : 17, .medium)).monospacedDigit()
                    if !limits && entry.waiting > 0 {
                        Circle().fill(tint(Look.red)).frame(width: 6, height: 6)
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
                    }
                }
            }
            .widgetLabel(limits ? entry.limit : entry.line)
        }
    }
}

struct CrewLimitWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "crew.left", provider: CrewProvider()) { CrewWidgetView(entry: $0, limits: true) }
            .configurationDisplayName("Limits left")
            .description("The percentage left in the closest limit.")
            .supportedFamilies([.accessoryCircular])
    }
}

struct CrewWatchWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "crew", provider: CrewProvider()) { CrewWidgetView(entry: $0) }
            .configurationDisplayName("Crew")
            .description("Who's working and who needs you.")
            .supportedFamilies([.accessoryCircular, .accessoryRectangular, .accessoryInline, .accessoryCorner])
    }
}

@main struct CrewWidgetBundle: WidgetBundle {
    var body: some Widget {
        CrewWatchWidget()
        CrewLimitWidget()
    }
}

#if DEBUG
#Preview("Circle", as: .accessoryCircular) { CrewWatchWidget() } timeline: { CrewProvider.sample }
#Preview("Row", as: .accessoryRectangular) { CrewWatchWidget() } timeline: { CrewProvider.sample }
#Preview("Corner", as: .accessoryCorner) { CrewWatchWidget() } timeline: { CrewProvider.sample }
#Preview("Left", as: .accessoryCircular) { CrewLimitWidget() } timeline: { CrewProvider.sample }
#endif
