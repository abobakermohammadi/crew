// The home screen, lock screen and StandBy widgets (docs/WIDGETS-TASK.md). Every number is the Mac's: the saved
// snapshot from the app, or this widget's own short question when the system wakes it. Nothing is invented.
import AppIntents
import SwiftUI
import WidgetKit

private let light = Ground.color(Ground.text)
private let faint = Ground.color(Ground.text).opacity(0.65)

/// What a widget asks the Mac beyond the state.
struct WidgetNeeds: OptionSet, Sendable {
    let rawValue: Int
    static let limits = WidgetNeeds(rawValue: 1), days = WidgetNeeds(rawValue: 2), rooms = WidgetNeeds(rawValue: 4)
}

struct WidgetStats: Decodable, Sendable {
    struct Day: Decodable, Sendable { var date: String, count: Int }
    var streak: Int
    var days: [Day]
}

struct CrewEntry: TimelineEntry {
    var date = Date()
    var state: CrewState
    var paired = true
    /// False when the Mac did not answer and this is saved data.
    var fresh = true
    var limits: [ToolLimit] = []
    var stats: WidgetStats? = nil
    var room: Room? = nil
    var said: String? = nil
    var tool: String? = nil

    var since: String? {
        state.at > 0 ? Date(timeIntervalSince1970: Double(state.at) / 1000).formatted(date: .omitted, time: .shortened) : nil
    }
    /// Said in small whenever the numbers are old.
    var old: String? {
        if !paired { return "Open Crew to pair" }
        return fresh ? nil : since.map { "Mac is away, since \($0)" } ?? "Mac is away"
    }
    var relevance: TimelineEntryRelevance? {
        fresh && !state.approvals.isEmpty ? TimelineEntryRelevance(score: 100, duration: 15 * 60) : nil
    }
    var chats: [Agent] { state.leads.filter { !$0.isChief } }
    var working: [Agent] { chats.filter { $0.state == .working || ($0.team?.working ?? 0) > 0 } }
    var lead: Agent? {
        let pool = tool.map { wanted in chats.filter { $0.kind.rawValue == wanted } } ?? chats
        return pool.first { $0.state == .waiting } ?? pool.first { $0.state == .working } ?? pool.max { $0.at < $1.at }
    }
    func worst(_ id: String) -> LimitWindow? { limits.first { $0.id == id && $0.state != "unknown" }?.windows.max { $0.used < $1.used } }
    /// What is left of the fullest window of any tool.
    var left: (tool: String, percent: Int)? {
        limits.compactMap { t in worst(t.id).map { (tool: t.id, percent: Int(max(0, 100 - $0.used))) } }.min { $0.percent < $1.percent }
    }
}

enum CrewFetch {
    /// Saved data, replaced by the Mac's answer if one arrives within 5 seconds.
    static func entry(_ needs: WidgetNeeds, tool: String? = nil, room: String? = nil) async -> CrewEntry {
        guard let pairing = PairingStore.load() else { return CrewEntry(state: .empty, paired: false, fresh: false, tool: tool) }
        let client = GatewayClient(pairing: pairing)
        let live = await within(5) { try? await client.state(since: nil, wait: 0) }
        if let live { SnapshotStore.save(live) }
        var entry = CrewEntry(state: live ?? SnapshotStore.load() ?? .empty, fresh: live != nil, tool: tool)
        guard live != nil else { return entry }
        if needs.contains(.limits) { entry.limits = (await within(5) { try? await client.limits() })?.tools ?? [] }
        if needs.contains(.days) {
            entry.stats = await within(5) { try? await client.get("v1/stats", query: [.init(name: "range", value: "all")], timeout: 5) as WidgetStats }
        }
        if needs.contains(.rooms) {
            let rooms = await within(5) { try? await client.rooms() } ?? []
            if let id = room ?? rooms.first(where: { !$0.state.ended })?.id,
               let update = await within(5, { try? await client.room(id: id, since: nil, wait: 0) }) {
                entry.room = update.room
                entry.said = update.messages.last { $0.kind != "system" }?.text
            }
        }
        return entry
    }

    private static func within<T: Sendable>(_ seconds: Double, _ work: @escaping @Sendable () async -> T?) async -> T? {
        await withTaskGroup(of: T?.self) { group in
            group.addTask { await work() }
            group.addTask {
                try? await Task.sleep(for: .seconds(seconds))
                return nil
            }
            let first = await group.next() ?? nil
            group.cancelAll()
            return first
        }
    }
}

/// One look at the Mac, and the next no sooner than 15 minutes.
struct CrewProvider: TimelineProvider {
    var needs: WidgetNeeds = []
    func placeholder(in context: Context) -> CrewEntry { CrewEntry(state: .empty) }
    func getSnapshot(in context: Context, completion: @escaping (CrewEntry) -> Void) {
        completion(CrewEntry(state: SnapshotStore.load() ?? .empty, paired: context.isPreview || PairingStore.load() != nil, fresh: context.isPreview))
    }
    func getTimeline(in context: Context, completion: @escaping (Timeline<CrewEntry>) -> Void) {
        nonisolated(unsafe) let done = completion
        let needs = needs
        Task {
            let entry = await CrewFetch.entry(needs)
            done(Timeline(entries: [entry], policy: .after(.now.addingTimeInterval(15 * 60))))
        }
    }
}

// MARK: - Choosing

enum ToolChoice: String, AppEnum {
    case working, claude, codex, antigravity
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Tool"
    static let caseDisplayRepresentations: [ToolChoice: DisplayRepresentation] = [
        .working: "Who is working", .claude: "Claude", .codex: "Codex", .antigravity: "Antigravity",
    ]
}

struct CreatureIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Creature"
    @Parameter(title: "Show", default: .working) var tool: ToolChoice
}

struct CreatureProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> CrewEntry { CrewEntry(state: .empty) }
    func snapshot(for intent: CreatureIntent, in context: Context) async -> CrewEntry {
        CrewEntry(state: SnapshotStore.load() ?? .empty, tool: intent.tool == .working ? nil : intent.tool.rawValue)
    }
    func timeline(for intent: CreatureIntent, in context: Context) async -> Timeline<CrewEntry> {
        let entry = await CrewFetch.entry([.limits], tool: intent.tool == .working ? nil : intent.tool.rawValue)
        return Timeline(entries: [entry], policy: .after(.now.addingTimeInterval(15 * 60)))
    }
}

struct RoomChoice: AppEntity {
    var id: String
    var title: String
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Room"
    static let defaultQuery = RoomChoices()
    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(title)") }
}

struct RoomChoices: EntityQuery {
    func entities(for identifiers: [String]) async throws -> [RoomChoice] { try await all().filter { identifiers.contains($0.id) } }
    func suggestedEntities() async throws -> [RoomChoice] { try await all() }
    private func all() async throws -> [RoomChoice] {
        guard let pairing = PairingStore.load() else { return [] }
        return try await GatewayClient(pairing: pairing).rooms().map { RoomChoice(id: $0.id, title: $0.title) }
    }
}

struct RoomIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Room"
    @Parameter(title: "Room") var room: RoomChoice?
}

struct RoomProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> CrewEntry { CrewEntry(state: .empty) }
    func snapshot(for intent: RoomIntent, in context: Context) async -> CrewEntry { CrewEntry(state: SnapshotStore.load() ?? .empty) }
    func timeline(for intent: RoomIntent, in context: Context) async -> Timeline<CrewEntry> {
        let entry = await CrewFetch.entry([.rooms], room: intent.room?.id)
        return Timeline(entries: [entry], policy: .after(.now.addingTimeInterval(15 * 60)))
    }
}

// MARK: - Pieces

/// A still ring of ticks, lit up to a real share, with taller ones where it ends.
private struct Ticks: View {
    var share: Double
    var count = 48
    var body: some View {
        Canvas { context, size in
            let radius = min(size.width, size.height) / 2, lit = share > 0 ? max(1, Int((min(1, share) * Double(count)).rounded())) : 0
            for i in 0..<count {
                let angle = Double(i) / Double(count) * 2 * .pi - .pi / 2
                let grow = i < lit ? max(0, 1 - Double(lit - 1 - i) / 3) : 0
                let inner = radius * (0.82 - 0.08 * grow)
                var path = Path()
                path.move(to: CGPoint(x: size.width / 2 + cos(angle) * inner, y: size.height / 2 + sin(angle) * inner))
                path.addLine(to: CGPoint(x: size.width / 2 + cos(angle) * (radius - 1), y: size.height / 2 + sin(angle) * (radius - 1)))
                context.stroke(path, with: .color(light.opacity(i < lit ? 1 : 0.25)),
                               style: StrokeStyle(lineWidth: max(1.2, radius * (0.022 + 0.014 * grow)), lineCap: .round))
            }
        }
        .widgetAccentable()
    }
}

private func toolColor(_ id: String) -> Color {
    switch id {
    case "claude": Ground.color(0xD97757)
    case "antigravity": Ground.color(0x4A90E8)
    default: light
    }
}
private func toolName(_ id: String) -> String { id == "antigravity" ? "Google" : id.prefix(1).uppercased() + id.dropFirst() }

/// How old the numbers are, when they are.
private struct Old: View {
    var entry: CrewEntry
    var body: some View {
        if let old = entry.old { Text(old).font(.system(size: 13)).foregroundStyle(faint).lineLimit(1).minimumScaleFactor(0.8) }
    }
}

private struct DialView: View {
    var entry: CrewEntry
    @Environment(\.widgetFamily) private var family
    private var share: Double { entry.chats.isEmpty ? 0 : Double(entry.working.count) / Double(entry.chats.count) }

    var body: some View {
        switch family {
        case .accessoryInline:
            Text(entry.old ?? (entry.working.isEmpty ? "All quiet" : "\(entry.working.count) working"))
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                Ticks(share: share, count: 30)
                Text(entry.paired ? "\(entry.working.count)" : "–").font(.system(size: 18, weight: .medium)).monospacedDigit()
            }
            .opacity(entry.fresh ? 1 : 0.6)
        case .accessoryRectangular:
            HStack(spacing: 6) {
                Creature(kind: entry.lead?.kind ?? .claude, color: light).frame(width: 34, height: 28).widgetAccentable()
                VStack(alignment: .leading, spacing: 0) {
                    Text(entry.state.approvals.isEmpty ? "\(entry.working.count) working" : "\(entry.state.approvals.count) need\(entry.state.approvals.count == 1 ? "s" : "") you")
                        .font(.system(size: 15, weight: .semibold)).widgetAccentable()
                    if let lead = entry.lead { Text(lead.project).privacySensitive() }
                    if let old = entry.old { Text(old) }
                }
                .font(.system(size: 13)).lineLimit(1).minimumScaleFactor(0.7)
                Spacer(minLength: 0)
            }
        default:
            VStack(spacing: 2) {
                ZStack {
                    Ticks(share: share)
                    VStack(spacing: -4) {
                        Text(entry.paired ? "\(entry.working.count)" : "–").font(.system(size: 48, weight: .ultraLight)).monospacedDigit()
                        Text(entry.working.isEmpty ? "all quiet" : "working").font(.system(size: 13)).foregroundStyle(faint)
                    }
                }
                Old(entry: entry)
            }
        }
    }
}

/// One giant creature on its tool's colour and one true sentence.
private struct CreatureView: View {
    var entry: CrewEntry
    private var kind: AgentKind { entry.lead?.kind ?? entry.tool.flatMap(AgentKind.init) ?? .claude }

    private var sentence: String {
        let name = toolName(kind.rawValue)
        if !entry.paired { return "Open Crew to pair" }
        if let window = entry.worst(kind.rawValue), window.used >= 100, let at = window.resetsAt {
            return "\(name) rests until \(Date(timeIntervalSince1970: Double(at) / 1000).formatted(date: .omitted, time: .shortened))"
        }
        switch entry.lead?.state {
        case .waiting: return "\(name) asks"
        case .working: return "\(name) is on it"
        case .done: return "\(name) is done"
        default: return "\(name) is quiet"
        }
    }

    var body: some View {
        ZStack(alignment: .bottomLeading) {
            Creature(kind: kind, color: toolColor(kind.rawValue), asleep: entry.lead?.state != .working && entry.lead?.state != .waiting)
                .frame(width: 170, height: 130)
                .offset(x: 34, y: -26)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .widgetAccentable()
            VStack(alignment: .leading, spacing: 1) {
                Text(sentence).font(.system(size: 16, weight: .semibold)).lineLimit(2).minimumScaleFactor(0.8)
                Old(entry: entry)
            }
            .padding(14)
        }
        .clipped()
    }
}

private struct DaysView: View {
    var entry: CrewEntry
    var body: some View {
        let count = Dictionary((entry.stats?.days ?? []).map { ($0.date, $0.count) }, uniquingKeysWith: +)
        let top = max(1, count.values.max() ?? 1)
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 5) {
                Text(entry.stats.map { "\($0.streak)" } ?? "–").font(.system(size: 30, weight: .ultraLight)).monospacedDigit()
                Text("days in a row").font(.system(size: 13)).foregroundStyle(faint)
            }
            Canvas { context, size in
                let columns = 9, rows = 7, gap = 3.0
                let w = (size.width - gap * Double(columns - 1)) / Double(columns), h = (size.height - gap * Double(rows - 1)) / Double(rows)
                let calendar = Calendar.current, today = calendar.startOfDay(for: .now)
                for i in 0..<(columns * rows) {
                    guard let day = calendar.date(byAdding: .day, value: i - (columns * rows - 1), to: today) else { continue }
                    let c = calendar.dateComponents([.year, .month, .day], from: day)
                    let n = count[String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)] ?? 0
                    let cell = CGRect(x: Double(i / rows) * (w + gap), y: Double(i % rows) * (h + gap), width: w, height: h)
                    context.fill(Path(roundedRect: cell, cornerRadius: 3), with: .color(light.opacity(n == 0 ? 0.1 : 0.3 + 0.7 * Double(n) / Double(top))))
                }
            }
            .widgetAccentable()
            Old(entry: entry)
        }
    }
}

/// What is left, one ring for each tool.
private struct RingsView: View {
    var entry: CrewEntry
    @Environment(\.widgetFamily) private var family
    private let tools = ["claude", "codex", "antigravity"]

    var body: some View {
        if family == .accessoryCircular {
            ZStack {
                AccessoryWidgetBackground()
                Ticks(share: Double(entry.left?.percent ?? 0) / 100, count: 30)
                Text(entry.left.map { "\($0.percent)" } ?? "–").font(.system(size: 17, weight: .medium)).monospacedDigit()
            }
            .widgetLabel(entry.left.map { "\(toolName($0.tool)) \($0.percent)% left" } ?? "Limits unknown")
        } else {
            VStack(spacing: 6) {
                Canvas { context, size in
                    let middle = CGPoint(x: size.width / 2, y: size.height / 2), outer = min(size.width, size.height) / 2 - 6
                    for (i, tool) in tools.enumerated() {
                        let radius = outer - Double(i) * 14
                        var track = Path()
                        track.addArc(center: middle, radius: radius, startAngle: .degrees(0), endAngle: .degrees(360), clockwise: false)
                        context.stroke(track, with: .color(light.opacity(0.1)), lineWidth: 10)
                        guard let window = entry.worst(tool), window.used < 100 else { continue }
                        var arc = Path()
                        arc.addArc(center: middle, radius: radius, startAngle: .degrees(-90), endAngle: .degrees(-90 + 3.6 * (100 - window.used)), clockwise: false)
                        context.stroke(arc, with: .color(toolColor(tool)), style: StrokeStyle(lineWidth: 10, lineCap: .round))
                    }
                }
                .widgetAccentable()
                Text(entry.left.map { "\(toolName($0.tool)) \($0.percent)% left" } ?? "Limits unknown")
                    .font(.system(size: 13, weight: .semibold)).lineLimit(1).minimumScaleFactor(0.8)
                Old(entry: entry)
            }
        }
    }
}

/// The crew on curved lines round the dial, and one line.
private struct RoomView: View {
    var entry: CrewEntry

    var body: some View {
        if let room = entry.room {
            let members = Array(room.members.prefix(4))
            VStack(spacing: 4) {
                GeometryReader { geo in
                    let w = geo.size.width, h = geo.size.height, side = min(h, w * 0.3)
                    ZStack {
                        ForEach(Array(members.enumerated()), id: \.element.id) { i, member in
                            let sign: CGFloat = i < 2 ? -1 : 1
                            let at = CGPoint(x: w / 2 + sign * (w / 2 - 18), y: h * (i.isMultiple(of: 2) ? 0.2 : 0.8))
                            let end = CGPoint(x: w / 2 + sign * (side / 2 + 4), y: h / 2)
                            Path { path in
                                path.move(to: CGPoint(x: at.x - sign * 18, y: at.y))
                                path.addCurve(to: end, control1: CGPoint(x: (at.x + end.x) / 2, y: at.y), control2: CGPoint(x: (at.x + end.x) / 2, y: end.y))
                            }
                            .stroke(light.opacity(member.busy ? 1 : 0.3), lineWidth: member.busy ? 2.4 : 1.2)
                            Creature(kind: AgentKind(rawValue: member.harness) ?? .other, color: light.opacity(member.busy ? 1 : 0.55))
                                .frame(width: 28, height: 22).position(at).widgetAccentable()
                        }
                        ZStack {
                            Ticks(share: 0)
                            Text("\(room.round)").font(.system(size: 24, weight: .light)).monospacedDigit()
                        }
                        .frame(width: side, height: side).position(x: w / 2, y: h / 2)
                    }
                }
                Text(entry.said ?? room.title).font(.system(size: 13)).lineLimit(1).privacySensitive()
                Old(entry: entry)
            }
        } else {
            VStack(spacing: 8) {
                Creature(kind: .claude, color: faint, asleep: true).frame(height: 36)
                Text(entry.old ?? "No room is running").font(.system(size: 13)).foregroundStyle(faint)
            }
        }
    }
}

/// The question, the whole command, Yes and No. Yes only when every line of it is on the widget.
private struct RequestView: View {
    var entry: CrewEntry
    @Environment(\.redactionReasons) private var redaction

    var body: some View {
        if let request = entry.state.approvals.max(by: { $0.at < $1.at }) {
            let agent = entry.state.agents.first { $0.id == request.agentId }
            // Saved data has no command, so only the Mac's live answer can be agreed to.
            let whole = entry.fresh && redaction.isEmpty && !request.truncated && (request.questions ?? []).isEmpty
                && !request.detail.isEmpty && ActivityCommand.fitsCard(request.detail)
            ViewThatFits(in: .vertical) {
                if whole { card(request, agent: agent, whole: true).fixedSize(horizontal: false, vertical: true) }
                card(request, agent: agent, whole: false)
            }
        } else {
            VStack(spacing: 8) {
                Creature(kind: .claude, color: faint, asleep: true).frame(height: 36)
                Text(entry.old ?? "Nothing needs you").font(.system(size: 13)).foregroundStyle(faint)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func card(_ request: Approval, agent: Agent?, whole: Bool) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Creature(kind: agent?.kind ?? .other, color: light).frame(width: 22, height: 18)
                Text("May \(toolName(agent?.kind.rawValue ?? "claude")) go on in \(request.project)?")
                    .font(.system(size: 15, weight: .semibold)).lineLimit(1).minimumScaleFactor(0.8)
            }
            if whole {
                Text(verbatim: request.title + "\n" + request.detail)
                    .font(.system(size: 13, design: .monospaced)).lineLimit(nil)
                    .fixedSize(horizontal: false, vertical: true).privacySensitive()
            } else {
                Text(entry.old ?? "Read it in Crew first.").font(.system(size: 13)).foregroundStyle(faint).lineLimit(2)
            }
            Spacer(minLength: 0)
            HStack(spacing: 8) {
                Button(intent: DenyApprovalIntent(approval: request.id)) { pill("No", light, Ground.color(Ground.raised)) }
                if whole {
                    Button(intent: AllowApprovalIntent(approval: request.id)) { pill("Yes", Ground.color(Ground.page), light) }
                } else {
                    Link(destination: URL(string: "crew://approval?id=\(request.id.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "")") ?? URL(filePath: "/")) {
                        pill("Look first", Ground.color(Ground.page), light)
                    }
                }
            }
            .buttonStyle(.plain)
        }
    }

    private func pill(_ text: String, _ color: Color, _ fill: Color) -> some View {
        Text(text).font(.system(size: 15, weight: .semibold)).foregroundStyle(color)
            .frame(maxWidth: .infinity, minHeight: 34).background(fill, in: Capsule())
    }
}

/// The room above, three running chats below.
private struct LargeView: View {
    var entry: CrewEntry
    var body: some View {
        VStack(spacing: 8) {
            RoomView(entry: entry).frame(maxHeight: .infinity)
            ForEach(entry.working.prefix(3)) { agent in
                Link(destination: URL(string: "crew://") ?? URL(filePath: "/")) {
                    HStack(spacing: 10) {
                        Creature(kind: agent.kind, color: light).frame(width: 24, height: 20).widgetAccentable()
                        VStack(alignment: .leading, spacing: 0) {
                            Text(agent.title).font(.system(size: 14, weight: .semibold)).lineLimit(1).privacySensitive()
                            Text(agent.project).font(.system(size: 13)).foregroundStyle(faint).lineLimit(1).privacySensitive()
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.top, 6)
                    .overlay(alignment: .top) { Rectangle().fill(Color.white.opacity(Ground.line)).frame(height: 1) }
                }
            }
        }
    }
}

private extension View {
    func crewGround(_ label: String) -> some View {
        containerBackground(Ground.color(Ground.page), for: .widget).foregroundStyle(light).accessibilityLabel(label)
    }
}

private func spoken(_ e: CrewEntry) -> String {
    e.old ?? "\(e.working.count) working, \(e.state.approvals.count) need\(e.state.approvals.count == 1 ? "s" : "") you"
}

// MARK: - The widgets

struct CrewWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "crew", provider: CrewProvider()) { DialView(entry: $0).crewGround("Crew. \(spoken($0))") }
            .configurationDisplayName("Dial").description("How many are working.")
            .supportedFamilies([.accessoryInline, .accessoryCircular, .accessoryRectangular, .systemSmall])
    }
}

struct CrewCreatureWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "crew.creature", intent: CreatureIntent.self, provider: CreatureProvider()) {
            CreatureView(entry: $0).crewGround("Crew creature. \(spoken($0))")
        }
        .configurationDisplayName("Creature").description("One tool, and what it is doing.")
        .supportedFamilies([.systemSmall]).contentMarginsDisabled()
    }
}

struct CrewDaysWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "crew.days", provider: CrewProvider(needs: .days)) { DaysView(entry: $0).crewGround("Your days") }
            .configurationDisplayName("Your days").description("The squares and the streak.")
            .supportedFamilies([.systemSmall])
    }
}

struct CrewRingsWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "crew.rings", provider: CrewProvider(needs: .limits)) {
            RingsView(entry: $0).crewGround($0.left.map { "\(toolName($0.tool)) \($0.percent) percent left" } ?? "Limits unknown")
        }
        .configurationDisplayName("What is left").description("Each tool's fullest window.")
        .supportedFamilies([.systemSmall, .accessoryCircular])
    }
}

struct CrewRoomWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "crew.room", intent: RoomIntent.self, provider: RoomProvider()) {
            RoomView(entry: $0).crewGround($0.room.map { "Room \($0.title), round \($0.round)" } ?? "No room is running")
        }
        .configurationDisplayName("Room").description("The crew of one room.")
        .supportedFamilies([.systemMedium])
    }
}

struct CrewRequestWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "crew.request", provider: CrewProvider()) { RequestView(entry: $0).crewGround("Request. \(spoken($0))") }
            .configurationDisplayName("Request").description("What asks for a yes.")
            .supportedFamilies([.systemMedium])
    }
}

struct CrewLargeWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "crew.large", provider: CrewProvider(needs: .rooms)) { LargeView(entry: $0).crewGround("Crew. \(spoken($0))") }
            .configurationDisplayName("Crew").description("The room and the running chats.")
            .supportedFamilies([.systemLarge])
    }
}

@main struct CrewWidgetBundle: WidgetBundle {
    var body: some Widget {
        CrewWidget()
        CrewCreatureWidget()
        CrewDaysWidget()
        CrewRingsWidget()
        CrewRoomWidget()
        CrewRequestWidget()
        CrewLargeWidget()
        CrewLiveActivity()
    }
}

#if DEBUG
private let sample: CrewEntry = {
    let now = Int(Date.now.timeIntervalSince1970 * 1000)
    var state = CrewState.empty
    state.at = now
    state.agents = [Agent(id: "a", kind: .claude, tool: "claude", title: "Fix the page", doing: "Editing", project: "harbor", machine: "Mac",
                          state: .working, at: now, canSend: true, canStop: true, approvalId: nil)]
    state.approvals = [Approval(id: "p", agentId: "a", project: "harbor", title: "Bash", detail: "npm test", note: nil, truncated: false, at: now, questions: nil)]
    return CrewEntry(state: state, limits: [ToolLimit(id: "claude", windows: [LimitWindow(name: "5h", used: 40, resetsAt: nil)], state: "ok", why: nil)],
                     stats: WidgetStats(streak: 12, days: []))
}()

#Preview("Dial", as: .systemSmall) { CrewWidget() } timeline: { sample }
#Preview("Lock", as: .accessoryRectangular) { CrewWidget() } timeline: { sample }
#Preview("Days", as: .systemSmall) { CrewDaysWidget() } timeline: { sample }
#Preview("Rings", as: .systemSmall) { CrewRingsWidget() } timeline: { sample }
#Preview("Request", as: .systemMedium) { CrewRequestWidget() } timeline: { sample }
#Preview("Large", as: .systemLarge) { CrewLargeWidget() } timeline: { sample }
#endif
