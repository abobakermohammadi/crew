import SwiftUI

/// What a room's card says. Only what the server gave; nothing is worked out that it did not.
enum RoomCardWords {
  static func now(_ room: Room, messages: [RoomMessage], resumes: (Date) -> String = { $0.formatted(date: .omitted, time: .shortened) }) -> String {
    let said = messages.last { $0.kind != "system" && !$0.text.isEmpty }?.text
    switch room.state {
    case .asking:
      return messages.last { $0.kind == "question" }?.text ?? said ?? "They want your direction."
    case .resting:
      let why = room.restingWhy ?? "Resting"
      return room.resumes.map { why + " Goes on by itself at " + resumes($0) + "." } ?? why
    case .setup: return "Ready. Nothing runs yet."
    default:
      // Whoever builds says more than whoever thinks about it.
      let busy = room.members.filter { $0.busy && $0.doing?.isEmpty == false }
      if let m = busy.first(where: { $0.state == "working" }) ?? busy.first { return m.name + ": " + (m.doing ?? "") }
      return said ?? room.goal
    }
  }
  static func state(_ room: Room) -> String {
    room.state == .running && room.round > 0 ? "Round \(room.round)" : room.stateWords
  }
  /// Nil while the room has no wishes on its board.
  static func wishes(_ cards: [RoomCard]) -> (done: Int, all: Int)? {
    let counted = cards.filter { $0.column != "parked" && $0.column != "removed" }
    return counted.isEmpty ? nil : (counted.filter { $0.column == "done" }.count, counted.count)
  }
}

extension Desk {
  nonisolated static let roomsRoute = "rooms:"
  func openRooms() {
    roomsReady()
    if demo { RoomsModel.shared.seed() }
    open(Self.roomsRoute)
  }
}

/// Every room on one page, the way Claude lists projects.
struct RoomsList: View {
  @Environment(Desk.self) private var d
  @State private var retrying = false
  @State private var searching = false
  @State private var query = ""
  @State private var byName = false
  @FocusState private var typing: Bool
  private var rooms: RoomsModel { .shared }

  var body: some View {
    let all = (rooms.list ?? []).filter { query.isEmpty || ($0.title + " " + $0.goal + " " + $0.project).localizedCaseInsensitiveContains(query) }
    let sorted = all.sorted { byName ? $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending : ($0.startedAt ?? $0.updatedAt ?? 0) > ($1.startedAt ?? $1.updatedAt ?? 0) }
    let running = sorted.filter { !$0.state.ended }, done = sorted.filter(\.state.ended)
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        HStack(spacing: 6) {
          Text("Rooms").font(.ui(size: 22, weight: .semibold)).accessibilityAddTraits(.isHeader)
          Spacer()
          Button { searching.toggle(); if searching { typing = true } else { query = "" } } label: { FootIcon("magnifyingglass") }
            .help("Search rooms").accessibilityLabel("Search rooms")
          Menu {
            Picker("Sort", selection: $byName) { Text("Newest first").tag(false); Text("By name").tag(true) }.pickerStyle(.inline)
          } label: { FootIcon("line.3.horizontal.decrease") }.foot().help("Sort").accessibilityLabel("Sort rooms")
          Button { d.openRoom("new") } label: {
            Text("New room").font(.ui(size: 14, weight: .semibold)).foregroundStyle(Theme.onPaper)
              .padding(.horizontal, 26).frame(height: 40).background(Theme.paper, in: Capsule()).contentShape(Capsule())
          }.padding(.leading, 12)
        }
        if searching {
          TextField("Find a room", text: $query).textFieldStyle(.plain).focused($typing).padding(12).card(12).padding(.top, 16)
        }
        if let error = rooms.roomsError {
          HStack(spacing: 12) {
            Text(error).foregroundStyle(Theme.orange).fixedSize(horizontal: false, vertical: true)
            Button(retrying ? "Retrying…" : "Retry") {
              retrying = true
              Task { await rooms.refresh(); retrying = false }
            }.chip().fixedSize().disabled(retrying)
          }.font(.ui(size: 13)).padding(.top, 20)
        } else if rooms.list == nil { quiet("Looking for rooms…") }
        else if all.isEmpty { quiet(query.isEmpty ? "No rooms yet." : "No room by that name.") }
        if !running.isEmpty {
          label("Running, \(running.count)")
          LazyVGrid(columns: [GridItem(.adaptive(minimum: 320), spacing: 20)], spacing: 16) {
            ForEach(running) { card($0) }
          }
        }
        if !done.isEmpty {
          label("Done, \(done.count)")
          LazyVStack(spacing: 0) { ForEach(done) { row($0) } }
        }
      }.frame(maxWidth: 880, alignment: .leading).padding(.horizontal, 32).padding(.top, 24).padding(.bottom, 32).frame(maxWidth: .infinity)
    }.scrollIndicators(.never)
      .whileSeen(d.client?.pairing.name ?? "") {
        d.roomsReady()
        guard !d.demo else { return }
        // Several rooms run side by side, so each one is asked for its own news while this page is up.
        while !Task.isCancelled {
          await rooms.refresh()
          for room in rooms.list ?? [] where !Task.isCancelled {
            let session = rooms.session(room.id)
            if session.room == nil || !room.state.ended { await session.refresh() }
          }
          try? await Task.sleep(for: .seconds(10))
        }
      }
  }

  private func label(_ text: String) -> some View {
    Text(text).font(.ui(size: 13)).foregroundStyle(Theme.dim).padding(.top, 30).padding(.bottom, 10).accessibilityAddTraits(.isHeader)
  }
  private func quiet(_ text: String) -> some View {
    Text(text).foregroundStyle(Theme.dim).padding(.top, 40)
  }
  /// The session of this very room, or nothing: never another room's news.
  private func session(_ room: Room) -> RoomSession? {
    let s = rooms.session(room.id)
    return s.room?.id == room.id ? s : nil
  }

  private func card(_ room: Room) -> some View {
    let s = session(room)
    let now = RoomCardWords.now(room, messages: s?.messages ?? [])
    let wishes = RoomCardWords.wishes(s?.cards ?? [])
    let crew = room.members.filter { $0.role != "owner" }
    return Button { d.openRoom(room.id) } label: {
      VStack(alignment: .leading, spacing: 10) {
        HStack(alignment: .firstTextBaseline) {
          Text(room.title).font(.ui(size: 17, weight: .semibold)).lineLimit(1)
          Spacer(minLength: 8)
          if room.state == .asking {
            Text("Needs you").font(.ui(size: 12.5, weight: .semibold)).foregroundStyle(Theme.onPaper)
              .padding(.horizontal, 12).frame(height: 24).background(Theme.paper, in: Capsule())
          } else {
            Text(RoomCardWords.state(room)).font(.ui(size: 12.5)).foregroundStyle(Theme.dim).lineLimit(1)
          }
        }
        Text(now).font(.ui(size: 13.5)).foregroundStyle(Theme.dim).lineLimit(2).multilineTextAlignment(.leading)
        Spacer(minLength: 0)
        HStack(spacing: 10) {
          ForEach(crew.prefix(8)) { m in Face(kind: m.kind).frame(width: 20, height: 16).help(m.name + " · " + m.roleName) }
          Spacer(minLength: 0)
          if let wishes { Text("\(wishes.done) of \(wishes.all) wishes").font(.ui(size: 12.5)).foregroundStyle(Theme.dim).monospacedDigit() }
        }
      }.padding(22).frame(maxWidth: .infinity, minHeight: 164, maxHeight: 164, alignment: .topLeading).card(22)
        .contentShape(RoundedRectangle(cornerRadius: 22))
    }.accessibilityElement(children: .ignore).accessibilityAddTraits(.isButton)
      .accessibilityLabel([room.title, room.state == .asking ? "Needs you" : RoomCardWords.state(room), now,
                           crew.map(\.name).joined(separator: ", "), wishes.map { "\($0.done) of \($0.all) wishes done" } ?? ""]
        .filter { !$0.isEmpty }.joined(separator: ", "))
  }

  private func row(_ room: Room) -> some View {
    let wishes = RoomCardWords.wishes(session(room)?.cards ?? [])
    let when = room.updatedAt.map { Date(timeIntervalSince1970: $0 / 1000).formatted(.relative(presentation: .named)) }
    return Button { d.openRoom(room.id) } label: {
      HStack(spacing: 16) {
        Text(room.title).lineLimit(1)
        Spacer(minLength: 8)
        Group {
          if room.state == .failed { Text(room.stateWords).foregroundStyle(Theme.red) }
          if let wishes { Text("\(wishes.done) of \(wishes.all) wishes") }
          if let when { Text(when) }
        }.font(.ui(size: 12.5)).foregroundStyle(Theme.dim)
      }.frame(minHeight: 46).contentShape(Rectangle())
        .overlay(alignment: .top) { Rectangle().fill(Theme.paper.opacity(0.1)).frame(height: 1) }
    }
  }
}
