import SwiftUI

struct DayBranch: Equatable, Identifiable {
  var id: String
  var from: Date
  /// Nil while it is still going.
  var to: Date?
}
struct DayMark: Equatable, Identifiable { var id: String; var at: Date; var title: String; var detail: String }
struct DayNow: Equatable, Identifiable { var id: String; var kind: AgentKind; var words: String; var working: Bool }

struct DayLine: Equatable, Identifiable {
  /// "room:<id>" or a project's ID.
  var id: String
  var title: String, sub: String
  /// Nil when no start time was recorded: then there is no line, only what is known.
  var start: Date?
  /// Nil while it is still going.
  var end: Date?
  var rests = false
  var room = false
  var marks = [DayMark]()
  var branches = [DayBranch]()
  var now = [DayNow]()

  /// Branches that overlap get their own lane, three at most.
  static func lanes(_ branches: [DayBranch]) -> [(branch: DayBranch, lane: Int)] {
    var ends = [Date]()
    return branches.sorted { ($0.from, $0.id) < ($1.from, $1.id) }.map { b in
      let lane = ends.firstIndex { $0 <= b.from } ?? min(ends.count, 2)
      let end = b.to ?? .distantFuture
      if lane < ends.count { ends[lane] = max(ends[lane], end) } else { ends.append(end) }
      return (b, lane)
    }
  }
}

/// Today from what was really recorded. A time nobody wrote down is never made up.
enum Day {
  struct Project { var name: String; var leads: [Agent]; var workers: [Agent]; var id: String? = nil }
  struct RoomInput { var room: Room; var tasks: [RoomTask]; var cards: [RoomCard] }

  static func lines(rooms: [RoomInput], projects: [Project], started: [String: Date], feed: [FeedItem], now: Date,
                    calendar: Calendar = .current) -> [DayLine] {
    let morning = calendar.startOfDay(for: now)
    func date(_ ms: Double?) -> Date? { ms.map { Date(timeIntervalSince1970: $0 / 1000) } }
    func today(_ d: Date?) -> Date? { d.flatMap { $0 >= morning && $0 <= now.addingTimeInterval(60) ? $0 : nil } }

    let roomLines: [DayLine] = rooms.compactMap { input in
      let r = input.room
      let updated = date(r.updatedAt)
      guard r.state != .setup, !r.state.ended || today(updated) != nil else { return nil }
      let going = r.state == .running || r.state == .finishing || r.state == .asking
      var line = DayLine(id: "room:" + r.id, title: r.title, sub: "Room, round \(r.round)",
                         start: date(r.startedAt).map { max($0, morning) }, end: going ? nil : today(updated), room: true)
      if r.state == .resting { line.rests = true; line.sub = "Resting" }
      line.branches = input.tasks.compactMap { t in
        today(date(t.startedAt)).map { DayBranch(id: t.id, from: $0, to: today(date(t.doneAt))) }
      }
      line.marks = input.cards.compactMap { c in
        today(date(c.doneAt)).map { DayMark(id: c.id, at: $0, title: c.title.isEmpty ? c.words : c.title, detail: c.proof ?? "No proof given") }
      }
      line.now = r.members.filter(\.busy).prefix(3).map {
        DayNow(id: $0.id, kind: $0.kind, words: $0.doing ?? $0.name, working: true)
      }
      return line
    }

    let projectLines: [DayLine] = projects.compactMap { p in
      let live = p.leads.filter { $0.state == .working }
      let touched = p.leads.filter { today($0.date) != nil }
      guard !live.isEmpty || !touched.isEmpty else { return nil }
      let shown = feed.filter { $0.project == p.name }.compactMap { item in
        today(date(Double(item.at))).map { DayMark(id: item.id, at: $0, title: item.title, detail: item.by) }
      }
      let finished = touched.filter { $0.state == .done || $0.state == .idle }
        .map { DayMark(id: $0.id, at: $0.date, title: $0.title, detail: $0.tool) }
      let starts = (live + touched).compactMap { today(started[$0.id]) }
      let known = starts + shown.map(\.at) + touched.filter { $0.state != .working }.map(\.date)
      let main = live.first ?? touched.max { $0.at < $1.at }
      var line = DayLine(id: p.id ?? p.name, title: p.name, sub: main?.title ?? "", start: known.min(),
                         end: live.isEmpty ? touched.map(\.date).max() : nil)
      line.marks = (shown + finished).sorted { $0.at < $1.at }
      line.branches = p.workers.compactMap { w in
        today(started[w.id]).map { DayBranch(id: w.id, from: $0, to: w.state == .working ? nil : max($0, today(w.date) ?? $0)) }
      }
      line.now = (live + p.workers.filter { $0.state == .working }).prefix(3).map {
        DayNow(id: $0.id, kind: $0.kind, words: $0.doing.isEmpty ? $0.title : $0.doing, working: true)
      }
      return line
    }
    // Running rooms, then what still goes on, then what rests, then what stopped (latest first).
    func rank(_ l: DayLine) -> Int { l.rests ? 2 : l.end != nil ? 3 : l.room ? 0 : 1 }
    return (roomLines + projectLines).sorted { a, b in
      (rank(a), b.end ?? .distantFuture, a.title) < (rank(b), a.end ?? .distantFuture, b.title)
    }
  }

  /// The first hour on the axis: the earliest thing recorded, three hours of room at least.
  static func first(_ lines: [DayLine], now: Date, calendar: Calendar = .current) -> Date {
    let morning = calendar.startOfDay(for: now)
    let times = lines.flatMap { l in [l.start].compactMap { $0 } + l.marks.map(\.at) + l.branches.map(\.from) }
    let earliest = min(times.min() ?? now, now.addingTimeInterval(-3 * 3600))
    return max(morning, calendar.dateInterval(of: .hour, for: earliest)?.start ?? earliest)
  }

  /// One sentence from real events. Silent when there is nothing to say.
  static func sentence(finished: Int, waiting: [String], working: Int) -> String? {
    let numbers = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"]
    func n(_ i: Int) -> String { i < numbers.count ? numbers[i] : "\(i)" }
    var parts = [String]()
    if finished > 0 { parts.append(finished == 1 ? "One thing is finished" : "\(n(finished)) things are finished") }
    if waiting.count == 1 { parts.append("\(waiting[0]) needs you") }
    if waiting.count > 1 { parts.append("\(n(waiting.count).lowercased()) are waiting for you") }
    if parts.isEmpty && working > 0 { parts.append(working == 1 ? "One is at it" : "\(n(working)) are at it") }
    guard var first = parts.first else { return nil }
    first = first.prefix(1).uppercased() + first.dropFirst()
    return ([first] + parts.dropFirst()).joined(separator: ", ") + "."
  }
}

/// The day as thin lines: helpers branch off and join, circles are finished things, the right edge is now.
struct DayChart: View {
  let lines: [DayLine]
  let now: Date
  /// False for a still picture: everything is there at once.
  var draws = true
  let open: (DayLine) -> Void
  @Environment(\.accessibilityReduceMotion) private var still
  @State private var drawn = false
  @State private var hovered: String?
  @State private var mark: DayMark?

  private static let names: CGFloat = 188, words: CGFloat = 206

  var body: some View {
    let first = Day.first(lines, now: now)
    let span = max(60, now.timeIntervalSince(first))
    let shown = drawn || still || !draws
    VStack(spacing: 0) {
      GeometryReader { geo in
        let chart = max(100, geo.size.width - Self.names - Self.words)
        ForEach(hours(first), id: \.self) { hour in
          Text(hour, format: .dateTime.hour().minute()).font(.ui(size: 11)).foregroundStyle(Theme.supporting).monospacedDigit()
            .position(x: Self.names + chart * hour.timeIntervalSince(first) / span, y: 7)
        }
      }.frame(height: 18).accessibilityHidden(true)
      ForEach(lines) { line in row(line, first: first, span: span, shown: shown) }
    }.onAppear { if !drawn { withAnimation(.timingCurve(0.65, 0, 0.35, 1, duration: 2.2)) { drawn = true } } }
  }

  private func hours(_ first: Date) -> [Date] {
    let count = Int(now.timeIntervalSince(first) / 3600)
    let every = max(1, (count + 5) / 6)
    return stride(from: 0, through: count, by: every).map { first.addingTimeInterval(Double($0) * 3600) }
  }

  private func row(_ line: DayLine, first: Date, span: TimeInterval, shown: Bool) -> some View {
    let lanes = DayLine.lanes(line.branches)
    let deep = lanes.map { $0.lane + 1 }.max() ?? 0
    let tall = max(30 + CGFloat(deep) * 28 + 26, 36 + CGFloat(line.now.count) * 26)
    let y: CGFloat = 22
    return GeometryReader { geo in
      let chart = max(100, geo.size.width - Self.names - Self.words)
      let x = { (d: Date) in Self.names + chart * min(1, max(0, d.timeIntervalSince(first) / span)) }
      let edge = Self.names + chart
      ZStack(alignment: .topLeading) {
        Button { open(line) } label: {
          VStack(alignment: .leading, spacing: 2) {
            Text(line.title).fontWeight(.medium).lineLimit(1)
            Text(line.sub).font(.ui(size: 11.5)).foregroundStyle(Theme.supporting).lineLimit(1)
          }.frame(width: Self.names - 14, alignment: .leading).contentShape(Rectangle())
        }.offset(y: y - 10).accessibilityLabel(spoken(line))
        ZStack {
          Path { p in
            guard let start = line.start else { return }
            p.move(to: CGPoint(x: x(start), y: y))
            p.addLine(to: CGPoint(x: line.end.map(x) ?? edge, y: y))
          }.stroke(line.room && line.end == nil ? Theme.orange : Theme.paper.opacity(0.4), style: .init(lineWidth: line.room ? 2 : 1.6, lineCap: .round))
          if line.rests, let end = line.end {
            Path { p in p.move(to: CGPoint(x: x(end), y: y)); p.addLine(to: CGPoint(x: edge, y: y)) }
              .stroke(Theme.paper.opacity(0.25), style: .init(lineWidth: 1.5, lineCap: .round, dash: [2, 6]))
          }
          ForEach(lanes, id: \.branch.id) { item in
            Self.branch(from: x(item.branch.from), to: item.branch.to.map(x), edge: edge, y: y, drop: 28 * CGFloat(item.lane + 1))
              .stroke(Theme.paper.opacity(0.3), style: .init(lineWidth: 1.3, lineCap: .round))
          }
        }.mask(alignment: .leading) {
          // The day draws itself once, from the morning to now.
          Rectangle().frame(width: shown ? geo.size.width : Self.names)
        }
        ForEach(line.marks) { m in
          Circle().strokeBorder(Theme.paper.opacity(0.9), lineWidth: 1.8).background(Circle().fill(Look.page)).frame(width: 11, height: 11)
            .scaleEffect(shown ? 1 : 0.01)
            .animation(still || !draws ? nil : .spring(duration: 0.3, bounce: 0.45).delay(2.2 * m.at.timeIntervalSince(first) / span), value: shown)
            .padding(5).contentShape(Rectangle()).onHover { over in mark = over ? m : mark?.id == m.id ? nil : mark }
            .position(x: x(m.at), y: y).help(m.title + " · " + m.detail).accessibilityLabel(m.title + ", " + m.detail)
        }
        VStack(alignment: .leading, spacing: 8) {
          ForEach(Array(line.now.enumerated()), id: \.element.id) { i, n in
            HStack(spacing: 8) {
              LivingCreature(kind: n.kind, working: n.working).frame(width: 22, height: 18)
              Text(n.words).font(.ui(size: 12)).foregroundStyle(i == 0 ? Theme.paper : Theme.supporting).lineLimit(1)
            }.frame(height: 18).opacity(shown ? 1 : 0).offset(x: shown ? 0 : -8)
              .animation(still || !draws ? nil : .easeOut(duration: 0.3).delay(2.2 + Double(i) * 0.08), value: shown)
          }
        }.frame(width: Self.words - 14, alignment: .leading).offset(x: edge + 12, y: y - 9)
        if let mark, line.marks.contains(mark) {
          VStack(alignment: .leading, spacing: 2) {
            Text(mark.title).lineLimit(1)
            Text(mark.detail).font(.ui(size: 11.5)).foregroundStyle(Theme.supporting).lineLimit(1)
          }.padding(.horizontal, 12).padding(.vertical, 8).frame(maxWidth: 240).background(Theme.raised, in: RoundedRectangle(cornerRadius: 12))
            .fixedSize(horizontal: false, vertical: true).position(x: min(edge - 100, max(Self.names + 100, x(mark.at))), y: y + 34)
            .allowsHitTesting(false)
        }
      }
    }.frame(height: tall)
      .background(Theme.paper.opacity(hovered == line.id ? 0.03 : 0), in: RoundedRectangle(cornerRadius: 12))
      .onHover { hovered = $0 ? line.id : hovered == line.id ? nil : hovered }
      .zIndex(mark.map(line.marks.contains) == true ? 1 : 0)
  }

  private func spoken(_ line: DayLine) -> String {
    let time = { (d: Date) in d.formatted(date: .omitted, time: .shortened) }
    var words = [line.title, line.sub]
    if let start = line.start { words.append("from " + time(start)) }
    words.append(line.end.map { "until " + time($0) } ?? "still going")
    return words.joined(separator: ", ")
  }

  /// Leaves the line, runs beside it, and comes back when the work does.
  static func branch(from: CGFloat, to: CGFloat?, edge: CGFloat, y: CGFloat, drop: CGFloat) -> Path {
    var p = Path()
    let end = to ?? edge
    let bend = min(46, max(8, (end - from) / (to == nil ? 1 : 2)))
    p.move(to: CGPoint(x: from, y: y))
    p.addCurve(to: CGPoint(x: from + bend, y: y + drop), control1: CGPoint(x: from + bend / 2, y: y), control2: CGPoint(x: from + bend / 2, y: y + drop))
    guard to != nil else {
      p.addLine(to: CGPoint(x: max(edge, from + bend), y: y + drop))
      return p
    }
    p.addLine(to: CGPoint(x: max(from + bend, end - bend), y: y + drop))
    p.addCurve(to: CGPoint(x: max(end, from + 2 * bend), y: y), control1: CGPoint(x: end - bend / 2, y: y + drop), control2: CGPoint(x: end - bend / 2, y: y))
    return p
  }
}

/// One request in one line. A click on the words opens all of it.
struct NeedsLine: View {
  @Environment(Desk.self) private var d
  @Environment(\.accessibilityReduceMotion) private var still
  let a: Approval
  @State private var open = false
  var body: some View {
    let agent = d.state.agents.first { $0.id == a.agentId }
    if open {
      Request(a: a)
    } else {
      HStack(spacing: 12) {
        Circle().fill(Theme.orange).frame(width: 6, height: 6)
        if let agent { LivingCreature(kind: agent.kind).frame(width: 22, height: 18) }
        Button { withAnimation(still ? nil : .spring(duration: 0.25, bounce: 0)) { open = true } } label: {
          Text("\(a.project): \(a.title)").lineLimit(1).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
        }.help("Show the whole request")
        Button("Not now") { d.shelf.putAside(a.id) }.foregroundStyle(Theme.supporting)
        // The line shows only the title: the whole text comes first.
        Button("Open") { open = true }.chip()
      }.font(.ui(size: 13)).padding(.horizontal, 16).padding(.vertical, 9).card(16).disabled(d.busy)
    }
  }
}

/// Every waiting request, and the way back to those put aside.
struct NeedsLines: View {
  @Environment(Desk.self) private var d
  var body: some View {
    let visible = d.shelf.visible(d.state.approvals)
    let aside = d.state.approvals.count - visible.count
    if !d.state.approvals.isEmpty {
      LazyVStack(alignment: .leading, spacing: 10) {
        ForEach(visible) { NeedsLine(a: $0).id($0.id) }
        if aside > 0 {
          Button("\(aside) put aside · Show") { d.shelf.show(d.state.approvals) }.font(.ui(size: 12)).foregroundStyle(Theme.supporting)
        }
      }
    }
  }
}

/// The start page above the field: Alfred's one sentence, then the day.
struct TodayView: View {
  @Environment(Desk.self) private var d
  private var lines: [DayLine] {
    let rooms = (RoomsModel.shared.list ?? []).map { room in
      let session = RoomsModel.shared.session(room.id)
      return Day.RoomInput(room: session.room ?? room, tasks: session.tasks, cards: session.cards)
    }
    let projects = d.folders.map { p in
      let leads = d.sessions(p)
      return Day.Project(name: p.name, leads: leads, workers: leads.flatMap { d.state.workers(of: $0.id) }, id: p.id)
    }
    var started = d.clock.since
    for (id, at) in d.liveStarts { started[id] = min(at, started[id] ?? at) }
    return Day.lines(rooms: rooms, projects: projects, started: started, feed: d.feed, now: .now)
  }

  var body: some View {
    let lines = lines
    let waiting = d.state.agents.filter { $0.state == .waiting }.map(\.title)
    VStack(alignment: .leading, spacing: 18) {
      if let words = Day.sentence(finished: d.finished.ids.count, waiting: waiting, working: d.workingNow.count) {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text(d.bot).fontWeight(.medium)
          Text(words).foregroundStyle(Theme.supporting)
        }.font(.ui(size: 14))
      }
      if lines.isEmpty {
        Text("A quiet day so far.").foregroundStyle(Theme.supporting).frame(maxWidth: .infinity, minHeight: 90)
      } else {
        // Now moves once a minute, and not at all while nobody can see it.
        TimelineView(.everyMinute) { time in
          DayChart(lines: lines, now: max(time.date, .now), draws: d.snapshot.isEmpty) { line in
            if line.id.hasPrefix("room:") { d.openRoom(String(line.id.dropFirst(5))) } else { d.openThreads(line.id) }
          }
        }
      }
    }.font(.ui(size: 13))
      .whileSeen(d.workingNow.map(\.id)) { await d.loadDay() }
  }
}

extension Desk {
  /// Real start times of what runs now, and what was shown today. Read when Today opens or the workers change.
  func loadDay() async {
    guard let client else { return }
    if let page = try? await client.feed(limit: 100) { feed = page.items }
    await loadStarts(workingNow)
  }

  func loadStarts(_ agents: [Agent]) async {
    guard let client else { return }
    for a in agents.filter({ $0.state == .working }).prefix(8) where liveStarts[a.id] == nil {
      guard !Task.isCancelled else { return }
      if let at = (try? await client.chat(agent: a.id, limit: 1))?.live?.startedAt, at > 0, !Task.isCancelled {
        liveStarts[a.id] = Date(timeIntervalSince1970: Double(at) / 1000)
      }
    }
    liveStarts = liveStarts.filter { id, _ in state.agents.contains { $0.id == id && $0.state == .working } }
  }
}
