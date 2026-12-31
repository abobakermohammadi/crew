import SwiftUI

/// A file a chat changed, as the side panel lists it.
struct SideFile: Equatable, Identifiable {
  var agent: String
  var file: ChangedFile
  var id: String { file.path }
  var name: String { (file.path as NSString).lastPathComponent }
  var picture: Bool { ["png", "jpg", "jpeg", "gif", "heic", "webp"].contains((file.path as NSString).pathExtension.lowercased()) }
  var counts: String {
    if file.status == "added" { return "new" }
    let n = (file.added ?? 0) + (file.removed ?? 0)
    return n == 0 ? file.status : "\(n) line" + (n == 1 ? "" : "s")
  }
  /// Newest chat first; a file two chats touched appears once.
  static func merge(_ lists: [(agent: String, files: [ChangedFile])]) -> [SideFile] {
    var seen = Set<String>()
    return lists.flatMap { list in list.files.filter { seen.insert($0.path).inserted }.map { SideFile(agent: list.agent, file: $0) } }
  }
}

extension Desk {
  /// Files changed by a project's latest chats, through the same route as Changes.
  func loadFiles(_ project: CrewProject) async {
    let chats = sessions(project).sorted { $0.at > $1.at }.prefix(4)
    if demo {
      projectFiles[project.id] = project.name == "Fieldnotes" ? SideFile.merge([("0", Desk.sampleChanges.files)]) : []
      return
    }
    guard let client else { return }
    var lists = [(agent: String, files: [ChangedFile])]()
    for a in chats {
      guard !Task.isCancelled else { return }
      if let changes = try? await client.changes(agent: a.id) { lists.append((a.id, changes.files)) }
    }
    projectFiles[project.id] = SideFile.merge(lists)
  }
}

private struct DialRow<Lead: View, Tail: View>: View {
  let title: String
  var chosen = false
  /// Moves only the words; the grey ground stays full width.
  var indent: CGFloat = 0
  var dim = false
  var height: CGFloat = Look.row
  /// Lit from outside, while something over the row holds the pointer.
  var lit = false
  @ViewBuilder var lead: () -> Lead
  @ViewBuilder var tail: () -> Tail
  let action: () -> Void
  @State private var hover = false
  var body: some View {
    Button(action: action) {
      HStack(spacing: 10) {
        lead()
        // The name takes all the room there is and fades where it ends.
        Color.clear.overlay(alignment: .leading) { Text(title).lineLimit(1).fixedSize() }.clipped()
          .mask(LinearGradient(stops: [.init(color: .black, location: 0.88), .init(color: .clear, location: 1)], startPoint: .leading, endPoint: .trailing))
        tail().font(Dial.font(12.5, .regular)).opacity(0.75).fixedSize()
      }.padding(.horizontal, 10).padding(.leading, indent).frame(height: height)
        .foregroundStyle(chosen ? Dial.cream : dim ? Dial.faint : Dial.cream.opacity(0.8))
        .background { RoundedRectangle(cornerRadius: 10).fill(chosen || lit ? Dial.raised : Dial.raised.opacity(hover ? 0.5 : 0)) }
        .contentShape(Rectangle())
    }.onHover { hover = $0 }.accessibilityAddTraits(chosen ? .isSelected : [])
  }
}
extension DialRow where Lead == EmptyView, Tail == EmptyView {
  init(_ title: String, chosen: Bool = false, indent: CGFloat = 0, dim: Bool = false, action: @escaping () -> Void) {
    self.init(title: title, chosen: chosen, indent: indent, dim: dim, lead: { EmptyView() }, tail: { EmptyView() }, action: action)
  }
}

enum FolderSort: String, CaseIterable {
  case newest = "Newest first", name = "By name", needs = "Needs you first"
  func apply(_ chats: [Agent]) -> [Agent] {
    let newest = chats.sorted { ($0.at, $1.id) > ($1.at, $0.id) }
    switch self {
    case .newest: return newest
    case .name: return chats.sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }
    case .needs:
      let rank = { (a: Agent) in a.state == .waiting || a.state == .failed ? 0 : a.state == .working ? 1 : 2 }
      return (0...2).flatMap { r in newest.filter { rank($0) == r } }
    }
  }
}

/// The five ways in, then the projects.
struct DialSide: View {
  @Environment(Desk.self) private var d
  @Environment(\.accessibilityReduceMotion) private var still
  private var rooms: RoomsModel { .shared }
  private var mood: AlfredState {
    if let pose = d.alfredPose { return pose }
    return d.chief?.state == .working ? .thinking : .idle
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack { PanelButton(); Spacer() }.padding(.leading, Look.lights + 16).padding(.top, Look.bar).frame(height: 46, alignment: .top)
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 1) {
          way("New chat", "square.and.pencil", on: d.route.isEmpty && d.panel == nil) { d.fresh(d.selected.flatMap { d.project($0) }) }
          DialRow(title: d.bot, chosen: d.route.last == "chief" && d.panel == nil, lead: { SidebarFace(mood: mood).frame(width: 17) }, tail: { EmptyView() }) { d.open("chief") }
          way("Search", "magnifyingglass", on: d.panel == .jump) { d.panel = .jump }
          let busy = d.workingNow.count, needs = d.needsOwner
          DialRow(title: "Working now", chosen: d.page == "" && d.panel == nil, lead: { icon("waveform.path.ecg") }, tail: {
            if needs { Circle().fill(Dial.cream).frame(width: 8, height: 8) }
            else if busy > 0 { Text("\(busy)") }
          }) { d.openThreads() }.accessibilityValue("\(busy) working" + (needs ? ", something needs you" : ""))
          let live = rooms.live.count
          DialRow(title: "Rooms", chosen: (d.route.last == Desk.roomsRoute || d.roomRoute != nil) && d.panel == nil, 
                  lead: { icon("arrow.triangle.branch") }, tail: {
            if live > 0 { Text("\(live)") }
          }) { d.openRooms() }.accessibilityValue("\(live) running")
          Text("Projects").font(Dial.font(12)).foregroundStyle(Dial.faint).padding(.horizontal, 10).padding(.top, 22).padding(.bottom, 6)
            .accessibilityAddTraits(.isHeader)
          let old = d.folders.filter { !d.recent($0) }
          ForEach(d.folders.filter { d.recent($0) }) { folder($0) }
          if !old.isEmpty {
            DialRow(d.moreProjects ? "Show less" : "\(old.count) more", dim: true) { d.moreProjects.toggle() }
            if d.moreProjects { ForEach(old) { folder($0) } }
          }
        }.padding(.horizontal, 8).padding(.bottom, 10)
      }.scrollIndicators(.never)
      PersonButton().padding(8)
    }.font(Dial.font(13)).foregroundStyle(Dial.cream).background(Dial.side)
      .whileSeen("rooms" + (d.client?.pairing.name ?? "")) {
        d.roomsReady()
        while !Task.isCancelled {
          await rooms.refresh()
          try? await Task.sleep(for: .seconds(15))
        }
      }
  }

  private func icon(_ name: String) -> some View {
    // The branch turned on its side: one room, several at work.
    Image(systemName: name).font(.system(size: Look.s(13.5))).rotationEffect(.degrees(name == "arrow.triangle.branch" ? 90 : 0)).frame(width: 17).accessibilityHidden(true)
  }
  private func way(_ title: String, _ symbol: String, on: Bool, _ go: @escaping () -> Void) -> some View {
    DialRow(title: title, chosen: on, lead: { icon(symbol) }, tail: { EmptyView() }, action: go)
  }

  @ViewBuilder private func folder(_ p: CrewProject) -> some View {
    let open = d.dialOpen.contains(p.id)
    let sorted = (d.folderSort[p.id] ?? .newest).apply(d.sessions(p))
    let chats = sorted.filter { d.pinned.contains($0.id) } + sorted.filter { !d.pinned.contains($0.id) }
    ProjectRow(p: p, open: open, waiting: chats.filter { $0.state == .waiting }.count, working: chats.filter { $0.state == .working }.count) {
      withAnimation(still ? nil : .spring(duration: 0.22, bounce: 0)) {
        // One click opens the folder and its page; the next on the same folder closes it.
        if open && d.page == p.id { d.dialOpen.remove(p.id) } else { d.dialOpen.insert(p.id); d.openThreads(p.id) }
      }
    }.zIndex(1)
    if open {
      let shown = d.all.contains(p.id) ? chats : Array(chats.prefix(5))
      VStack(alignment: .leading, spacing: 1) {
        ForEach(shown) { ChatRow(a: $0) }
        if chats.count > 5 {
          DialRow(d.all.contains(p.id) ? "Show less" : "All \(chats.count) chats", indent: Look.s(27), dim: true) {
            if d.all.contains(p.id) { d.all.remove(p.id) } else { d.all.insert(p.id) }
          }
        }
        if d.all.contains(p.id) && !d.archivedSessions(p).isEmpty {
          DialRow("Archived", indent: Look.s(27), dim: true) { d.openThreads(p.id) }
        }
        let files = d.projectFiles[p.id] ?? []
        // Projects the server knows can be read in full; anything else shows its changes.
        if !d.filesMissing && d.projects.contains(where: { $0.id == p.id }) {
          DialRow("All files", chosen: d.browsing?.id == p.id, indent: Look.s(27), dim: true) { d.sheetFile = nil; d.browsing = p }
        } else if !files.isEmpty {
          DialRow("All changes", indent: Look.s(27), dim: true) { d.sheetFile = files[0] }
        }
      }
        .transition(still ? .identity : .opacity.combined(with: .offset(y: -5)))
        .whileSeen(p.id) { await d.loadFiles(p) }
    }
  }
}

/// A chat's line. Pointed at, or reached by keyboard, it offers Rename and Archive.
private struct ChatRow: View {
  @Environment(Desk.self) private var d
  let a: Agent
  @State private var hover = false
  @FocusState private var focused: Bool

  var body: some View {
    let shown = hover || focused || (d.snapshot == "chat-hover" && a.title == "Share a notebook")
    if d.renaming == Renaming(id: a.id, inSide: true) {
      NameField(a: a).padding(.horizontal, 10).padding(.leading, Look.s(27)).frame(height: Look.row)
        .background(Dial.raised, in: RoundedRectangle(cornerRadius: 10))
    } else {
      let away = d.elsewhere(a)
      DialRow(title: a.title, chosen: d.route.last == a.id && d.panel == nil, indent: Look.s(27), dim: away?.offline == true, lit: shown, lead: { EmptyView() }, tail: {
        if shown { Color.clear.frame(width: 24, height: 1) }
        else if let away {
          if away.offline { Text("Offline") }
          Image(systemName: away.icon).font(.system(size: Look.s(12))).accessibilityLabel(away.name)
        }
        else if d.pinned.contains(a.id) { Image(systemName: "pin.fill").font(.system(size: Look.s(10))).accessibilityLabel("Pinned") }
        else if d.finished.ids.contains(a.id) { Circle().fill(Dial.cream).frame(width: 6, height: 6) }
        else { StateMark(state: a.state) }
      }) { d.sheetFile = nil; d.switchChat(a) }.accessibilityValue([away?.name, away?.offline == true ? "Offline" : nil, a.state.label].compactMap { $0 }.joined(separator: ", "))
        .accessibilityAction(named: "Rename") { d.renaming = Renaming(id: a.id, inSide: true) }
        .accessibilityAction(named: "Archive") { d.archive(a.id, true) }
        .contextMenu { actions }
        .overlay(alignment: .trailing) {
          Menu { actions } label: { Image(systemName: "ellipsis").frame(width: 24, height: 24).contentShape(Rectangle()) }
            .foot().focused($focused).foregroundStyle(Dial.cream).padding(.trailing, 6).opacity(shown ? 1 : 0.011).accessibilityLabel("Actions for " + a.title)
        }
        .onHover { hover = $0 }
    }
  }
  @ViewBuilder private var actions: some View {
    Button("Rename") { d.renaming = Renaming(id: a.id, inSide: true) }
    Button(d.pinned.contains(a.id) ? "Unpin" : "Pin") { d.pin(a.id) }
    Button("Copy command for the terminal") { d.copyTerminalCommand(a.id) }
    if Desk.canFork(a, last: true) { Button("Fork") { d.open(a.id); d.fork(a) } }
    Button("Archive") { d.archive(a.id, true) }
  }
}

/// A project's line. Pointed at, or reached by keyboard, it offers its order and a new chat.
private struct ProjectRow: View {
  @Environment(Desk.self) private var d
  let p: CrewProject
  let open: Bool
  let waiting: Int, working: Int
  let toggle: () -> Void
  private enum Spot { case sort, plus }
  @State private var hover = false
  @State private var onPlus = false
  @FocusState private var spot: Spot?

  var body: some View {
    let pictured = d.snapshot == "project-hover" && p.name == "Atlas"
    let shown = hover || spot != nil || pictured
    let starts = d.projects.contains { $0.id == p.id }
    let sort = Binding(get: { d.folderSort[p.id] ?? .newest }, set: { d.folderSort[p.id] = $0; d.dialOpen.insert(p.id) })
    DialRow(title: p.name, chosen: d.page == p.id, lit: shown, lead: {
      Image(systemName: open ? "folder.fill" : "folder").font(.system(size: Look.s(13))).frame(width: 17)
    }, tail: {
      if shown { Color.clear.frame(width: starts ? 52 : 24, height: 1) }
      else if !open {
        if waiting > 0 { Circle().fill(Theme.orange).frame(width: 7, height: 7) }
        else if working > 0 { Text("\(working)") }
      }
    }, action: toggle)
      .accessibilityLabel(p.name + (open ? ", open" : ", closed") + ", \(waiting) waiting, \(working) working")
      .accessibilityAction(named: "New chat here") { if starts { d.fresh(p) } }
      .accessibilityAction(named: "Sort by name") { sort.wrappedValue = .name }
      .accessibilityAction(named: "Newest first") { sort.wrappedValue = .newest }
      .contextMenu {
        if starts { Button("New chat here") { d.fresh(p) } }
        if d.demo || LocalCrew.available {
          Button("Share to my GitHub…") { d.sharing = ShareTarget(project: p.id) }
          Button("Send it to Crew…") { d.sending = SendCrewTarget(project: p.id) }
        }
        Picker("Sort chats", selection: sort) { ForEach(FolderSort.allCases, id: \.self) { Text($0.rawValue).tag($0) } }
      }
      .overlay(alignment: .trailing) {
        // Always there for the keyboard and VoiceOver; seen only when wanted.
        HStack(spacing: 4) {
          Menu {
            Picker("Sort chats", selection: sort) { ForEach(FolderSort.allCases, id: \.self) { Text($0.rawValue).tag($0) } }.pickerStyle(.inline)
          } label: { Image(systemName: "line.3.horizontal.decrease").font(.system(size: Look.s(12))).frame(width: 24, height: 24).contentShape(Rectangle()) }
            .foot().focused($spot, equals: .sort).help("Sort chats").accessibilityLabel("Sort chats in " + p.name)
          if starts {
            Button { d.fresh(p) } label: {
              Image(systemName: "plus").font(.system(size: Look.s(13))).frame(width: 24, height: 24)
                .background(Dial.cream.opacity(onPlus || pictured ? 0.12 : 0), in: RoundedRectangle(cornerRadius: 7)).contentShape(Rectangle())
            }.focused($spot, equals: .plus).onHover { onPlus = $0 }.help("New chat here").accessibilityLabel("New chat in " + p.name)
          }
        }.foregroundStyle(Dial.cream).padding(.trailing, 6).opacity(shown ? 1 : 0.011)
      }
      .overlay(alignment: .topTrailing) {
        if onPlus || pictured {
          Text("New chat here").font(Dial.font(12.5)).padding(.horizontal, 11).frame(height: 28).background(Dial.knob, in: Capsule())
            .fixedSize().offset(y: -31).allowsHitTesting(false).accessibilityHidden(true)
        }
      }
      .onHover { hover = $0 }
  }
}

extension RoomSession {
  /// How much of this round's work is done. Nil when the round has no tasks yet.
  static func share(_ tasks: [RoomTask], round: Int) -> Double? {
    let now = tasks.filter { $0.round == round }
    guard !now.isEmpty else { return nil }
    return Double(now.filter { $0.state == "done" }.count) / Double(now.count)
  }
}

/// One changed file in the panel: its lines, and the others beside it.
struct FileSheet: View {
  @Environment(Desk.self) private var d
  let shown: SideFile
  var body: some View {
    let others = d.projectFiles.values.first { $0.contains(shown) }?.filter { $0.id != shown.id } ?? []
    let chat = d.state.agents.first { $0.id == shown.agent }
    SidePane {
      HStack(alignment: .top) {
        VStack(alignment: .leading, spacing: 2) {
          Text(shown.name).font(Dial.font(20, .bold)).textSelection(.enabled)
          Text(words).font(Dial.font(14.5)).foregroundStyle(Dial.ink)
        }
        Spacer()
      }.padding(.bottom, 20)
      if let why = shown.file.why { Text(why).foregroundStyle(Dial.ink) }
      ForEach(Array((shown.file.diff ?? []).enumerated()), id: \.offset) { _, line in
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text(line.sign == "-" ? "−" : line.sign).frame(width: 10).foregroundStyle(Dial.ink)
          Text(verbatim: line.text).strikethrough(line.sign == "-").textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
        }.font(.system(size: Look.s(12.5), design: .monospaced)).foregroundStyle(line.sign == "-" ? Dial.ink : Dial.cream)
          .padding(.horizontal, 10).padding(.vertical, 5).frame(maxWidth: .infinity, alignment: .leading)
          .background(Dial.cream.opacity(line.sign == "+" ? 0.08 : 0), in: RoundedRectangle(cornerRadius: 6))
          .padding(.horizontal, -10)
          .accessibilityLabel((line.sign == "+" ? "Added: " : line.sign == "-" ? "Removed: " : "") + line.text)
      }
      if shown.file.truncated == true { Text("Only some changes are shown").foregroundStyle(Dial.ink).padding(.top, 8) }
      if !others.isEmpty {
        Text("Also changed").font(Dial.font(13)).foregroundStyle(Dial.ink).padding(.top, 26).padding(.bottom, 8)
        ForEach(others.prefix(20)) { f in
          Button { d.sheetFile = f } label: {
            SheetRow {
              Image(systemName: f.picture ? "photo" : "doc").font(.system(size: Look.s(12)))
              Text(f.name).lineLimit(1)
              Spacer()
              Text(f.counts).font(Dial.font(13)).foregroundStyle(Dial.ink)
            }.contentShape(Rectangle())
          }
        }
      }
    } foot: {
      if chat != nil {
        HStack(spacing: 8) {
          Button("Ask about this") {
            if let line = shown.file.diff?.first(where: { $0.sign == "+" || $0.sign == "-" }) {
              d.draftLines[shown.agent] = DraftLine(path: shown.file.path, line: line)
            } else { d.drafts[shown.agent] = (d.drafts[shown.agent] ?? "") + shown.file.path + " " }
            d.open(shown.agent)
            d.sheetFile = nil
          }.buttonStyle(DarkPill())
          Button("Open the chat") { d.open(shown.agent); d.sheetFile = nil }.buttonStyle(DarkPill(wide: false))
        }
      }
    }
  }
  private var words: String {
    let f = shown.file
    if f.status == "added" { return "New file" }
    if f.status == "deleted" { return "Deleted" }
    return LineWords.of(f)
  }
}

/// What the panel at the right holds right now: a file, a tool panel, the room's board, what Alfred knows, or the to-do list.
struct DialSheetHost: View {
  @Environment(Desk.self) private var d
  var body: some View {
    let a = d.selected
    Group {
      if let file = d.sheetFile { FileSheet(shown: file).framed() }
      else if let project = d.browsing { ProjectBrowser(project: project).id(project.id).framed() }
      else if d.panel != nil { EmptyView() }
      else if let panel = d.inspector, a != nil { InspectorView(a: a, panel: panel).id(panel).padding(.top, 34).sidePane().framed() }
      else if let room = d.roomRoute, !d.showingPlan {
        if room != "new" && d.roomLive && d.roomChat { RoomChatPane(session: RoomsModel.shared.session(room), crew: false).id(room).padding(.top, 42).sidePane().framed() }
        else if room != "new" && !d.roomLive && d.roomBoard { RoomBoardPane(session: RoomsModel.shared.session(room)).id(room).padding(.top, 42).sidePane().framed() }
      } else if a?.isChief == true { if d.sheetOpen { AlfredSheet().framed() } }
    }
  }
}
extension View {
  /// At the right, up to the window's edges, one line at the left.
  func framed() -> some View {
    frame(width: Look.panel).frame(maxHeight: .infinity).background(Dial.charcoal)
      .overlay(alignment: .leading) { Rectangle().fill(Dial.hair).frame(width: 1) }
  }
}

enum LineWords {
  static func of(_ f: ChangedFile) -> String { "\(f.added ?? 0) new " + (f.added == 1 ? "line" : "lines") + ", \(f.removed ?? 0) gone" }
}
