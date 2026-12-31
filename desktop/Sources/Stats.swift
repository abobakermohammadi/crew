import SwiftUI

/// Your own numbers, from the CLIs' records on this Mac.
struct UsageStats: Decodable, Sendable {
  struct Day: Decodable, Sendable { var date: String, count: Int }
  struct Model: Decodable, Sendable, Identifiable { var name: String, tool: String?, tokens: Double; var id: String { name + (tool ?? "") } }
  var range: String, sessions: Int, messages: Int, tokens: Double, activeDays: Int, streak: Int, longestStreak: Int
  var peakHour: Int?, favorite: String?, days: [Day], models: [Model], building: Bool?
}

struct StatsCard: View {
  @Environment(Desk.self) var d
  var squares = true
  @State private var models = false
  var body: some View {
    let s = d.usage[d.usageRange]
    VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 4) {
        tab("Overview", !models) { models = false }
        tab("Models", models) { models = true }
        Spacer()
        ForEach(["all", "30d", "7d"], id: \.self) { r in tab(r == "all" ? "All" : r, d.usageRange == r) { d.usageRange = r } }
      }
      if models { modelList(s) } else { overview(s) }
      if s?.building == true { Text("Still counting older chats…").font(.ui(size: 11)).foregroundStyle(Theme.supporting) }
    }.padding(14).card(18).frame(maxWidth: Look.s(560)).whileSeen([d.usageRange, d.client == nil ? "" : "on"]) { await d.loadUsage() }
  }
  private func tab(_ title: String, _ on: Bool, _ go: @escaping () -> Void) -> some View {
    Button(action: go) {
      Text(title).font(.ui(size: 12, weight: on ? .medium : .regular)).foregroundStyle(on ? Theme.paper : Theme.supporting)
        .padding(.horizontal, 9).frame(height: Look.s(22)).background(Theme.paper.opacity(on ? 0.1 : 0), in: RoundedRectangle(cornerRadius: 8)).contentShape(Rectangle())
    }.accessibilityAddTraits(on ? .isSelected : [])
  }
  @ViewBuilder private func overview(_ s: UsageStats?) -> some View {
    let cells: [(String, String)] = [
      ("Chats", s.map { $0.sessions.formatted() } ?? "–"), ("Messages", s.map { short(Double($0.messages)) } ?? "–"),
      ("Total tokens", s.map { short($0.tokens) } ?? "–"), ("Active days", s.map { "\($0.activeDays)" } ?? "–"),
      ("Current streak", s.map { "\($0.streak)d" } ?? "–"), ("Longest streak", s.map { "\($0.longestStreak)d" } ?? "–"),
      ("Peak hour", s?.peakHour.map { String(format: "%02d:00", $0) } ?? "–"), ("Favorite model", s?.favorite ?? "–"),
    ]
    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: 4), spacing: 6) {
      ForEach(cells, id: \.0) { title, value in
        VStack(alignment: .leading, spacing: 1) {
          Text(title).font(.ui(size: 11)).foregroundStyle(Theme.supporting).lineLimit(1)
          Text(value).font(.ui(size: 16, weight: .semibold)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.7)
        }.padding(.horizontal, 10).frame(maxWidth: .infinity, minHeight: Look.s(52), alignment: .leading).background(Theme.paper.opacity(0.055), in: RoundedRectangle(cornerRadius: 10))
      }
    }
    if squares { HeatMap(days: s?.days ?? []).frame(maxWidth: .infinity).padding(.top, 4) }
  }
  @ViewBuilder private func modelList(_ s: UsageStats?) -> some View {
    let list = s?.models ?? []
    if list.isEmpty { Text("Nothing counted yet.").foregroundStyle(Theme.supporting).padding(.vertical, 20) }
    let top = list.map(\.tokens).max() ?? 1
    ForEach(list.prefix(8)) { m in
      HStack(spacing: 12) {
        Text(m.name).lineLimit(1).frame(width: 150, alignment: .leading)
        UseLine(used: 100 * m.tokens / max(1, top) * 0.89, color: Theme.orange, height: 5)
        Text(short(m.tokens)).foregroundStyle(Theme.supporting).monospacedDigit().frame(width: 60, alignment: .trailing)
      }.font(.ui(size: 13)).frame(height: 22)
    }
  }
  private func short(_ n: Double) -> String { n.formatted(.number.notation(.compactName).precision(.significantDigits(1...3)).locale(Locale(identifier: "en_US"))) }
}

/// Half a year of days, one column a week, today last.
struct HeatMap: View {
  var days: [UsageStats.Day]
  /// The day under the pointer, or picked with VoiceOver: days back from today.
  @State private var picked: Int?
  /// The drawing and pointer share one scale for 26 columns and 25 gaps.
  static func scale(for width: CGFloat) -> CGFloat { max(0, width) / 386 }
  /// An empty day, then four strengths of cream.
  static let strengths: [Double] = [0.07, 0.25, 0.45, 0.7, 1]
  static func words(_ back: Int, _ count: [String: Int], today: Date, _ cal: Calendar) -> String {
    let day = cal.date(byAdding: .day, value: -back, to: today) ?? today
    let n = count[key(day, cal)] ?? 0
    return day.formatted(.dateTime.day().month(.abbreviated)) + " · \(n) message" + (n == 1 ? "" : "s")
  }
  var body: some View {
    let count = Dictionary(days.map { ($0.date, $0.count) }, uniquingKeysWith: +)
    let cal = Calendar.current, today = cal.startOfDay(for: .now)
    let row = (cal.component(.weekday, from: today) - cal.firstWeekday + 7) % 7
    let levels = days.map(\.count).filter { $0 > 0 }.sorted()
    let shown = picked.map { Self.words($0, count, today: today, cal) }
    VStack(alignment: .leading, spacing: 6) {
    GeometryReader { geo in
    let scale = Self.scale(for: geo.size.width), step = 15 * scale
    Canvas { ctx, _ in
      let weeks = 26, side = 11 * scale
      for w in 0..<weeks {
        for r in 0..<7 {
          let back = (weeks - 1 - w) * 7 + row - r
          guard back >= 0, let day = cal.date(byAdding: .day, value: -back, to: today) else { continue }
          let n = count[Self.key(day, cal)] ?? 0
          // Quarters of your own days, so one wild day does not flatten the rest.
          let q = n == 0 ? 0 : 1 + min(3, 4 * (levels.firstIndex { $0 >= n } ?? 0) / max(1, levels.count))
          ctx.fill(Path(roundedRect: CGRect(x: CGFloat(w) * step, y: CGFloat(r) * step, width: side, height: side), cornerRadius: 3),
                   with: .color(Theme.paper.opacity(Self.strengths[q])))
        }
      }
    }.onContinuousHover { phase in
      guard step > 0, case .active(let p) = phase else { picked = nil; return }
      let w = Int(p.x / step), r = Int(p.y / step)
      let back = (25 - w) * 7 + row - r
      picked = (0..<26).contains(w) && (0..<7).contains(r) && back >= 0 ? back : nil
    }
    }.aspectRatio(386.0 / 101, contentMode: .fit).frame(maxWidth: Look.s(386))
      Text(shown ?? " ").font(.ui(size: 11)).foregroundStyle(Theme.supporting).monospacedDigit()
    }.accessibilityElement(children: .ignore).accessibilityLabel("Messages per day, last 26 weeks")
      .accessibilityValue(shown ?? Self.words(0, count, today: today, cal))
      .accessibilityAdjustableAction { picked = max(0, min(181, (picked ?? 0) + ($0 == .increment ? -1 : 1))) }
  }
  static func key(_ d: Date, _ cal: Calendar) -> String {
    let c = cal.dateComponents([.year, .month, .day], from: d)
    return String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)
  }
}

extension Desk {
  func loadUsage() async {
    let range = usageRange
    guard let client else { return }
    // Fast at first, then patient: older chats are counted in the background.
    for wait in [3.0, 5, 10, 20, 30, 60, 60, 60] {
      if let s: UsageStats = try? await client.get("v1/stats", query: [.init(name: "range", value: range)], timeout: 20) {
        usage[range] = s
        if s.building != true { return }
      }
      try? await Task.sleep(for: .seconds(wait))
      if Task.isCancelled { return }
    }
  }
}
