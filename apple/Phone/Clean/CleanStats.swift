// Your numbers, the agent's to-do list and the Codex accounts. The same shapes as the Mac app's
// (desktop/Sources/Stats.swift, Widgets.swift, Accounts.swift), which keeps its own copy.
import SwiftUI

struct UsageStats: Decodable, Sendable {
    struct Day: Decodable, Sendable { var date: String, count: Int }
    struct Model: Decodable, Sendable, Identifiable { var name: String, tool: String?, tokens: Double; var id: String { name + (tool ?? "") } }
    var range: String, sessions: Int, messages: Int, tokens: Double, activeDays: Int, streak: Int, longestStreak: Int
    var peakHour: Int?, favorite: String?, days: [Day], models: [Model], building: Bool?
}
struct TodoItem: Decodable, Identifiable, Hashable, Sendable { var id: String, text: String, state: String }
struct TodoList: Decodable, Sendable { var items: [TodoItem] }
struct CodexAccounts: Decodable, Sendable {
    struct Account: Decodable, Identifiable, Sendable {
        var id: String, label: String, active: Bool, windows: [LimitWindow]
        var resumeAt: Int? = nil
        /// What is left, or when a full one is back.
        var left: String {
            if let resumeAt, Double(resumeAt) / 1000 > Date.now.timeIntervalSince1970 {
                return "back at \(Date(timeIntervalSince1970: Double(resumeAt) / 1000).formatted(date: .omitted, time: .shortened))"
            }
            return windows.map(\.used).max().map { "\(Int(max(0, 100 - $0)))% left" } ?? "unknown"
        }
    }
    var accounts: [Account]
}

extension AppModel {
    private func api() throws -> GatewayClient {
        guard let client = CrewStore.shared.client else { throw CrewError(message: "Not paired with your Mac.") }
        return client
    }
    func stats(_ range: String) async throws -> UsageStats {
        #if DEBUG
        if demo { return CleanDemo.stats(range) }
        #endif
        return try await api().get("v1/stats", query: [.init(name: "range", value: range)], timeout: 20)
    }
    func todos(_ agent: String) async throws -> [TodoItem] {
        #if DEBUG
        if demo { return CleanDemo.todos }
        #endif
        let list: TodoList = try await api().get("v1/todos", query: [.init(name: "agent", value: agent)], timeout: 15)
        return list.items
    }
    func codexAccounts() async throws -> [CodexAccounts.Account] {
        #if DEBUG
        if demo { return CleanDemo.accounts }
        #endif
        let list: CodexAccounts = try await api().get("v1/accounts", timeout: 35)
        return list.accounts
    }
}

private func short(_ n: Double) -> String {
    n.formatted(.number.notation(.compactName).precision(.significantDigits(1...3)).locale(Locale(identifier: "en_US")))
}

struct StatsCard: View {
    var clean = CleanModel.shared
    var model = AppModel.shared
    @Environment(\.dynamicTypeSize) private var type
    @State private var range = "all"
    @State private var models = false
    @State private var why: String?

    var body: some View {
        let stats = clean.usage[range]
        VStack(alignment: .leading, spacing: 12) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 4) { sections; Spacer(minLength: 4); ranges }
                VStack(alignment: .leading, spacing: 0) { sections; ranges }
            }
            if models { list(stats) } else { overview(stats) }
            if stats?.building == true { Text("Still counting older chats…").font(Dial.text(.caption)).foregroundStyle(Clean.dim) }
            if stats == nil, let why { Text(why).font(Dial.text(.caption)).foregroundStyle(Clean.dim) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task(id: range) { await load(range) }
    }

    private var sections: some View {
        HStack(spacing: 2) {
            tab("Overview", !models) { models = false }
            tab("Models", models) { models = true }
        }
    }

    private var ranges: some View {
        HStack(spacing: 2) {
            ForEach(["all", "30d", "7d"], id: \.self) { r in
                tab(r == "all" ? "All" : r, range == r) { range = r }
            }
        }
    }

    /// Fast at first, then patient: older chats are counted in the background.
    private func load(_ range: String) async {
        for wait in [3.0, 5, 10, 20, 30, 60] {
            do {
                let stats = try await model.stats(range)
                clean.usage[range] = stats
                why = nil
                if stats.building != true { return }
            } catch {
                why = error.localizedDescription
            }
            try? await Task.sleep(for: .seconds(wait))
            if Task.isCancelled { return }
        }
    }

    private func tab(_ title: String, _ on: Bool, _ go: @escaping () -> Void) -> some View {
        Button(action: go) {
            Text(title).font(Dial.text(.footnote).weight(on ? .semibold : .regular)).foregroundStyle(on ? Dial.ink : Clean.dim)
                .padding(.horizontal, 8).frame(minWidth: 44, minHeight: 30)
                .background(Dial.ink.opacity(on ? 0.1 : 0), in: RoundedRectangle(cornerRadius: 8))
                .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    @ViewBuilder private func overview(_ s: UsageStats?) -> some View {
        let cells: [(String, String)] = [
            ("Sessions", s.map { $0.sessions.formatted() } ?? "–"), ("Messages", s.map { short(Double($0.messages)) } ?? "–"),
            ("Total tokens", s.map { short($0.tokens) } ?? "–"), ("Active days", s.map { "\($0.activeDays)" } ?? "–"),
            ("Current streak", s.map { "\($0.streak)d" } ?? "–"), ("Longest streak", s.map { "\($0.longestStreak)d" } ?? "–"),
            ("Peak hour", s?.peakHour.map { String(format: "%02d:00", $0) } ?? "–"), ("Favorite model", s?.favorite ?? "–"),
        ]
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 12), count: type.isAccessibilitySize ? 1 : 2), spacing: 14) {
            ForEach(cells, id: \.0) { title, value in
                VStack(alignment: .leading, spacing: 3) {
                    Text(title).font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                    Text(value).font(Dial.text(.callout).weight(.semibold)).monospacedDigit()
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
            }
        }
        HeatMap(days: s?.days ?? [])
    }

    @ViewBuilder private func list(_ s: UsageStats?) -> some View {
        let all = s?.models ?? []
        if all.isEmpty { Text("Nothing counted yet.").font(Dial.text(.footnote)).foregroundStyle(Clean.dim) }
        let top = max(1, all.map(\.tokens).max() ?? 1)
        ForEach(all.prefix(8)) { m in
            MeterBar(name: m.name, value: short(m.tokens), fraction: m.tokens / top * 0.84)
        }
    }
}

/// Half a year of days, one column a week, today last. Tap or hold and slide to read a day.
private struct HeatMap: View {
    var days: [UsageStats.Day]
    /// Days back from today.
    @State private var picked: Int?
    @State private var lit = false
    @Environment(\.accessibilityReduceMotion) private var still

    private static let fills: [Color] = [Dial.box] + [0.22, 0.4, 0.65, 0.95].map { Dial.ink.opacity($0) }
    private static let weeks = 26
    private static let height: CGFloat = 86

    private static func key(_ day: Date) -> String {
        let c = Calendar.current.dateComponents([.year, .month, .day], from: day)
        return String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)
    }
    private static func date(_ back: Int) -> Date {
        let cal = Calendar.current
        return cal.date(byAdding: .day, value: -back, to: cal.startOfDay(for: .now)) ?? .now
    }
    /// Today's row in its week.
    private static var row: Int {
        let cal = Calendar.current
        return (cal.component(.weekday, from: .now) - cal.firstWeekday + 7) % 7
    }

    var body: some View {
        let count = Dictionary(days.map { ($0.date, $0.count) }, uniquingKeysWith: +)
        let levels = days.map(\.count).filter { $0 > 0 }.sorted()
        let row = Self.row
        let said = picked.map { back in
            let n = count[Self.key(Self.date(back))] ?? 0
            return "\(Self.date(back).formatted(.dateTime.day().month())), \(n) message\(n == 1 ? "" : "s")"
        }
        VStack(alignment: .leading, spacing: 4) {
            GeometryReader { geo in
                let gap = 2.0
                let side = max(1, min((geo.size.width - gap * Double(Self.weeks - 1)) / Double(Self.weeks), (Self.height - gap * 6) / 7))
                let step = (geo.size.width - side) / Double(Self.weeks - 1)
                Canvas { ctx, _ in
                    for w in 0..<Self.weeks {
                        for r in 0..<7 {
                            let back = (Self.weeks - 1 - w) * 7 + row - r
                            guard back >= 0 else { continue }
                            let n = count[Self.key(Self.date(back))] ?? 0
                            // Quarters of your own days, so one wild day does not flatten the rest.
                            let q = n == 0 ? 0 : 1 + min(3, 4 * (levels.firstIndex { $0 >= n } ?? 0) / max(1, levels.count))
                            let cell = Path(roundedRect: CGRect(x: Double(w) * step, y: Double(r) * (side + gap), width: side, height: side), cornerRadius: 2)
                            ctx.fill(cell, with: .color(Self.fills[q]))
                            if back == picked { ctx.stroke(cell, with: .color(Dial.ink), lineWidth: 1) }
                        }
                    }
                }
                .contentShape(Rectangle())
                .onTapGesture { pick($0, side: side, gap: gap, step: step) }
                // Holding first leaves the page free to scroll.
                .gesture(LongPressGesture(minimumDuration: 0.2).sequenced(before: DragGesture(minimumDistance: 0)).onChanged { value in
                    if case .second(true, let drag?) = value { pick(drag.location, side: side, gap: gap, step: step) }
                })
            }
            .frame(height: Self.height)
            .mask(alignment: .leading) {
                Rectangle().scaleEffect(x: lit || still ? 1 : 0, anchor: .leading)
            }
            .onAppear { withAnimation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.7)) { lit = true } }
            Text(said ?? " ").font(Dial.text(.caption)).foregroundStyle(Clean.dim).monospacedDigit()
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Messages per day, last 26 weeks")
        .accessibilityValue(said ?? "")
        .accessibilityAdjustableAction { direction in
            let last = (Self.weeks - 1) * 7 + row
            picked = min(last, max(0, (picked ?? -1) + (direction == .increment ? -1 : 1)))
        }
    }

    private func pick(_ at: CGPoint, side: Double, gap: Double, step: Double) {
        let w = min(Self.weeks - 1, max(0, Int(at.x / max(1, step))))
        let r = min(6, max(0, Int(at.y / (side + gap))))
        let back = (Self.weeks - 1 - w) * 7 + Self.row - r
        // Days still to come have no square.
        if back >= 0 { picked = back }
    }
}

struct TodoCard: View {
    var items: [TodoItem]
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("To do").fontWeight(.semibold)
                Spacer()
                Text("\(items.filter { $0.state == "done" }.count) of \(items.count)").foregroundStyle(Clean.dim).monospacedDigit()
            }
            ForEach(items) { item in
                HStack(alignment: .firstTextBaseline, spacing: 9) {
                    Image(systemName: item.state == "done" ? "checkmark.circle.fill" : item.state == "doing" ? "circle.dotted.circle" : "circle")
                        .foregroundStyle(item.state == "done" ? Dial.ink : item.state == "doing" ? Dial.ink : Clean.dim)
                    Text(item.text).strikethrough(item.state == "done")
                        .foregroundStyle(item.state == "done" ? Clean.dim : Dial.ink)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityElement(children: .combine)
                .accessibilityValue(item.state)
            }
        }
        .font(Dial.text(.subheadline))
        .padding(.vertical, 4)
    }
}
