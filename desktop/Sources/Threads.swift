import SwiftUI

enum ThreadGroup: String, CaseIterable {
  case needs = "Needs you", working = "Working", done = "Done", earlier = "Earlier"
  static func of(_ a: Agent) -> ThreadGroup {
    switch a.state {
    case .waiting, .failed: .needs
    case .working: .working
    case .done: .done
    case .idle: .earlier
    }
  }
}

/// When each chat was seen starting to work. One that was already busy at launch has no start: never guessed.
struct WorkClock {
  private(set) var since = [String: Date]()
  static func length(_ from: Date, _ now: Date) -> String {
    let minutes = max(0, Int(now.timeIntervalSince(from) / 60))
    if minutes < 1 { return "under 1 min" }
    return minutes < 60 ? "\(minutes) min" : "\(minutes / 60) h \(minutes % 60) min"
  }
  mutating func update(from previous: [Agent], to next: [Agent], now: Date = .now) {
    let working = Set(next.filter { $0.state == .working }.map(\.id))
    since = since.filter { working.contains($0.key) }
    let idle = Set(previous.filter { $0.state != .working }.map(\.id))
    // A first reading says nothing about when anything began.
    guard !previous.isEmpty else { return }
    let known = Set(previous.map(\.id))
    for id in working where since[id] == nil && (idle.contains(id) || !known.contains(id)) { since[id] = now }
  }
}

struct ThreadRows: Equatable {
  var group: ThreadGroup
  var ids: [String]

  /// Working: longest running first (no start seen means it ran before Crew opened). The rest: newest first.
  static func layout(_ agents: [Agent], since: [String: Date]) -> [ThreadRows] {
    let grouped = Dictionary(grouping: agents, by: ThreadGroup.of)
    return ThreadGroup.allCases.compactMap { group in
      guard let list = grouped[group] else { return nil }
      let sorted = list.sorted { a, b in
        guard group == .working else { return (a.at, b.id) > (b.at, a.id) }
        return (since[a.id] ?? .distantPast, a.id) < (since[b.id] ?? .distantPast, b.id)
      }
      return ThreadRows(group: group, ids: sorted.map(\.id))
    }
  }

  /// Defer structural edits (including removals and new groups) until pointer exit.
  static func holding(_ held: [ThreadRows]?, _ fresh: [ThreadRows]) -> [ThreadRows] {
    held ?? fresh
  }
}

struct LineCount: Equatable {
  var added: Int, removed: Int
  /// Nil when nothing is known: a zero is never made up.
  init?(_ changes: Changes) {
    guard changes.truncated != true, changes.files.allSatisfy({ $0.added != nil || $0.removed != nil }) else { return nil }
    added = changes.files.compactMap(\.added).reduce(0, +)
    removed = changes.files.compactMap(\.removed).reduce(0, +)
    if added == 0 && removed == 0 { return nil }
  }
}

extension Desk {
  /// Routes that are pages, not chats. "threads:" alone is every project.
  nonisolated static let threadsRoute = "threads:"
  var page: String? { route.last.flatMap { $0.hasPrefix(Self.threadsRoute) ? String($0.dropFirst(Self.threadsRoute.count)) : nil } }
  func openThreads(_ project: String = "") { open(Self.threadsRoute + project) }
  func projectPage(_ id: String) -> CrewProject? { folders.first { $0.id == id } }
  var workingNow: [Agent] { state.leads.filter { !$0.isChief && $0.archived != true && $0.state == .working } }
  func canStop(_ a: Agent) -> Bool { a.state == .working && a.canStop && a.openOnMac != true && !locked.contains(a.id) }
  func stopWork(_ a: Agent) {
    ask("Stop " + a.title + "?") { [self] in
      // It may have finished while the question was on screen.
      guard let now = state.agents.first(where: { $0.id == a.id }), canStop(now) else { return }
      run { [self] c in
        try await c?.stop(agent: a.id)
        if demo, let i = state.agents.firstIndex(where: { $0.id == a.id }) {
          state.agents[i].canStop = false
          state.agents[i].state = .idle
        }
      }
    }
  }
  /// Read once when a list opens, a few chats at most: git is not free.
  func readLines(_ ids: [String]) async {
    guard let client else { return }
    lines = [:]
    for id in ids.prefix(8) {
      guard !Task.isCancelled else { return }
      if let changes = try? await client.changes(agent: id), !Task.isCancelled { lines[id] = LineCount(changes) }
    }
  }
}

/// A project's chats, or what is working everywhere: who is on it, what happens right now, and its helpers.
struct ThreadsPage: View {
  @Environment(Desk.self) private var d
  @Environment(\.accessibilityReduceMotion) private var still
  /// Empty: every project, only what works or needs you.
  let project: String
  @State private var held: [ThreadRows]?
  @State private var heldAgents = [String: Agent]()
  @State private var heldChildren = [String: [Agent]]()
  @State private var task = ""

  private var home: CrewProject? { d.projectPage(project) }
  private var threads: [Agent] {
    if project.isEmpty {
      return d.state.leads.filter { !$0.isChief && $0.archived != true && ($0.state == .working || $0.state == .waiting || $0.state == .failed) }
    }
    return home.map(d.sessions) ?? []
  }

  var body: some View {
    let list = threads
    let fresh = ThreadRows.layout(list, since: d.clock.since.merging(d.liveStarts) { _, reported in reported })
    let rows = ThreadRows.holding(held, fresh)
    let children = Dictionary(grouping: d.state.agents.filter { $0.parentId != nil && $0.parentId != $0.id }, by: { $0.parentId! })
    let byId = Dictionary(list.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
    ScrollView {
      VStack(alignment: .leading, spacing: 22) {
        VStack(alignment: .leading, spacing: 6) {
          Text(project.isEmpty ? "Working now" : home?.name ?? "Project")
            .font(.ui(size: 22, weight: .semibold, design: d.cli ? .monospaced : .rounded))
          if let home {
            let folders = Set(list.compactMap { d.directories[$0.id]?.path })
            if !folders.isEmpty {
              ForEach(folders.sorted(), id: \.self) { path in
                Label(path, systemImage: "folder").textSelection(.enabled).font(.ui(size: 12.5)).foregroundStyle(Theme.supporting)
              }
            } else if let remote = home.remote, !remote.isEmpty {
              Label(remote, systemImage: "folder").font(.ui(size: 12.5)).foregroundStyle(Theme.supporting)
            }
          }
          if let places, !places.isEmpty { Text(places).font(.ui(size: 12.5)).foregroundStyle(Theme.supporting) }
        }
        if let home, d.projects.contains(where: { $0.id == home.id }) { field(home) }
        if project.isEmpty { NeedsLines() }
        LazyVStack(alignment: .leading, spacing: 20) {
          ForEach(rows, id: \.group) { section in
            LazyVStack(alignment: .leading, spacing: 0) {
              HStack(spacing: 7) {
                Text(section.group.rawValue).fontWeight(.semibold)
                Text("\(section.ids.count)").foregroundStyle(Theme.supporting).monospacedDigit()
              }.font(.ui(size: 13)).padding(.bottom, 6).accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isHeader)
              ForEach(section.ids, id: \.self) { id in
                if let a = byId[id] ?? heldAgents[id] {
                  Rectangle().fill(Theme.paper.opacity(0.08)).frame(height: 1)
                  let helpers = held == nil ? children[id] ?? [] : heldChildren[id] ?? []
                  ThreadRow(a: a, everywhere: project.isEmpty, helpers: helpers, available: byId[id] != nil)
                    .transition(.opacity)
                }
              }
            }
          }
          if rows.isEmpty {
            Text(project.isEmpty ? "Nothing is working right now." : "No chats yet.").foregroundStyle(Theme.supporting)
          }
        }.contentShape(Rectangle()).onHover { over in
          held = over ? fresh : nil
          heldAgents = over ? byId : [:]
          heldChildren = over ? children : [:]
        }
          .animation(still || held != nil ? nil : .spring(duration: 0.2, bounce: 0), value: rows)
        if project.isEmpty { TodayView() }
        if let home { ArchivedList(chats: d.archivedSessions(home)) }
      }.frame(maxWidth: project.isEmpty ? 940 : 700, alignment: .leading).padding(.horizontal, 18).padding(.vertical, 26).frame(maxWidth: .infinity)
    }.scrollIndicators(.never)
      .whileSeen(project) {
        await d.loadStarts(list)
        await d.readLines(fresh.flatMap(\.ids))
      }
  }

  /// Where the project lives. Only what is reported.
  private var places: String? {
    home?.places.map { p in
      [p.machine, p.branch, p.dirty.flatMap { $0 > 0 ? "\($0) changed" : nil }].compactMap { $0 }.joined(separator: " · ")
    }.joined(separator: "   ")
  }

  private func field(_ p: CrewProject) -> some View {
    HStack(spacing: 10) {
      Image(systemName: "square.and.pencil").foregroundStyle(Theme.supporting)
      TextField("New chat in \(p.name)", text: $task).textFieldStyle(.plain).onSubmit { start(p) }
      // The words go to the empty chat, where the model and the send button are.
      Button { start(p) } label: {
        Image(systemName: "arrow.right").font(.ui(size: 12, weight: .semibold)).frame(width: 32, height: 32).contentShape(Rectangle())
      }.foregroundStyle(task.isEmpty ? Theme.supporting : Theme.orange).accessibilityLabel("Continue to the new chat")
    }.padding(.leading, 14).padding(.trailing, 7).padding(.vertical, 6).card(14)
  }
  private func start(_ p: CrewProject) {
    if !task.isEmpty { d.drafts[Fresh.key] = task }
    d.fresh(p)
  }
}

private struct ThreadRow: View {
  @Environment(Desk.self) private var d
  let a: Agent
  let everywhere: Bool
  let helpers: [Agent]
  let available: Bool
  @State private var hover = false

  var body: some View {
    let result = d.chats[a.id]?.messages.last(where: { $0.role == .agent })?.text
    let activity = !available ? "No longer active" : a.doing.isEmpty ? result : a.doing
    let line = [everywhere ? a.project : nil, everywhere ? a.machine : nil, activity]
      .compactMap { $0 }.joined(separator: " · ")
    let model = Desk.nice(a.model)
    VStack(alignment: .leading, spacing: 0) {
      HStack(alignment: .center, spacing: 12) {
        Button { d.open(a.id) } label: {
          HStack(spacing: 12) {
            Face(kind: a.kind, asleep: a.state == .idle).frame(width: 26, height: 22)
            VStack(alignment: .leading, spacing: 3) {
              Text(a.title).fontWeight(.medium).lineLimit(1)
              Text(line.isEmpty ? " " : line).font(.ui(size: 12)).foregroundStyle(Theme.supporting).lineLimit(1)
                .help(line)
            }
            Spacer(minLength: 8)
            if let n = d.lines[a.id] {
              HStack(spacing: 5) {
                Text("+\(n.added)").foregroundStyle(Theme.green)
                Text("−\(n.removed)").foregroundStyle(Theme.red)
              }.font(.ui(size: 11.5)).monospacedDigit().fixedSize()
            }
            if let account = a.account { Text(account).font(.ui(size: 11.5)).foregroundStyle(Theme.supporting).lineLimit(1) }
            if let model { Text(model).font(.ui(size: 11.5)).foregroundStyle(Theme.supporting).lineLimit(1) }
            time.font(.ui(size: 11.5)).foregroundStyle(Theme.supporting).monospacedDigit().fixedSize()
            if d.finished.ids.contains(a.id) { Circle().fill(Theme.paper).frame(width: 6, height: 6) }
            else { StateMark(state: a.state).frame(width: 13) }
          }.padding(.vertical, 8).frame(height: 54).contentShape(Rectangle())
        }.disabled(!available).accessibilityElement(children: .ignore).accessibilityAddTraits(.isButton)
          .accessibilityLabel([a.title, a.tool, a.state.label, line, model ?? ""].filter { !$0.isEmpty }.joined(separator: ", "))
        if available && d.canStop(a) {
          Button { d.stopWork(a) } label: {
            Image(systemName: "stop.fill").font(.ui(size: 10)).frame(width: 30, height: 30)
              .background(Theme.paper.opacity(0.09), in: Circle()).contentShape(Circle())
          }.help("Stop work").accessibilityLabel("Stop work on " + a.title).disabled(d.busy)
        }
      }.padding(.horizontal, 8).background(Theme.paper.opacity(hover ? 0.05 : 0), in: RoundedRectangle(cornerRadius: 8))
        .onHover { hover = $0 }
      if !helpers.isEmpty {
        Branches(workers: helpers).disabled(!available).font(.ui(size: 12)).padding(.leading, 46).padding(.bottom, 10)
      }
    }
  }

  /// Running: only when its start was seen. Otherwise how long ago it last moved.
  @ViewBuilder private var time: some View {
    if a.state == .working {
      if let from = d.liveStarts[a.id] ?? d.clock.since[a.id] {
        TimelineView(.everyMinute) { now in Text(WorkClock.length(from, now.date)) }
      }
    } else if a.at > 0 {
      Text(a.date, format: .relative(presentation: .numeric, unitsStyle: .narrow))
    }
  }
}

/// Put away, not gone: at the end of a project's chats, with the way back.
private struct ArchivedList: View {
  @Environment(Desk.self) private var d
  let chats: [Agent]
  @State private var open = false
  var body: some View {
    if !chats.isEmpty {
      VStack(alignment: .leading, spacing: 0) {
        Button { open.toggle() } label: {
          Text("Archived, \(chats.count)" + (open ? " ⌄" : " ›")).font(.ui(size: 13)).foregroundStyle(Theme.dim).frame(minHeight: 28).contentShape(Rectangle())
        }
        if open || d.snapshot == "archived" {
          ForEach(chats) { a in
            HStack(spacing: 12) {
              Button { d.open(a.id) } label: { Text(a.title).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle()) }
              Button("Unarchive") { d.archive(a.id, false) }.font(.ui(size: 12)).chip()
            }.frame(minHeight: 40).overlay(alignment: .top) { Rectangle().fill(Theme.paper.opacity(0.08)).frame(height: 1) }
          }
        }
      }
    }
  }
}
