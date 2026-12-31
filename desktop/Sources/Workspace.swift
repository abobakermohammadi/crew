import SwiftUI

enum Inspector: String, CaseIterable, Identifiable {
  case changes, tasks, artifacts, terminal, browser
  static let tabs = allCases
  var id: String { rawValue }
  var title: String { self == .artifacts ? "Files and previews" : rawValue.capitalized }
  var icon: String {
    switch self {
    case .changes: "plusminus"
    case .tasks: "checklist"
    case .artifacts: "square.stack"
    case .terminal: "terminal"
    case .browser: "globe"
    }
  }
}

struct SidebarMaterial: NSViewRepresentable {
  func makeNSView(context: Context) -> NSVisualEffectView {
    let effect = NSVisualEffectView()
    effect.material = .sidebar
    effect.blendingMode = .behindWindow
    effect.state = .followsWindowActiveState
    return effect
  }
  func updateNSView(_ view: NSVisualEffectView, context: Context) {}
}

private struct Selection: View {
  let space: Namespace.ID
  var body: some View {
    RoundedRectangle(cornerRadius: 8).fill(Theme.paper.opacity(0.11))
      .matchedGeometryEffect(id: "selected", in: space)
  }
}

private struct SidebarText: View {
  let text: String
  var body: some View {
    Color.clear.overlay(alignment: .leading) { Text(text).lineLimit(1).fixedSize() }.clipped()
      .mask(LinearGradient(stops: [.init(color: .black, location: 0.86), .init(color: .clear, location: 1)], startPoint: .leading, endPoint: .trailing))
  }
}

/// One line of the side panel.
struct SideRow: View {
  let title: String
  var icon: String? = nil
  var hint = ""
  var selection: Namespace.ID?
  let action: () -> Void
  @State private var hover = false
  @Environment(\.isFocused) private var focused
  var body: some View {
    Button(action: action) {
      HStack(spacing: 9) {
        if let icon { Image(systemName: icon).font(.ui(size: 12)).frame(width: 16) }
        Text(title).lineLimit(1)
        Spacer(minLength: 0)
        if !hint.isEmpty, hover || focused || !hint.hasPrefix("⌘") { Text(hint).font(.ui(size: 10)).foregroundStyle(.secondary) }
      }.padding(.horizontal, 9).frame(height: 30)
        .contentShape(Rectangle())
        .background { if let selection { Selection(space: selection) } }
    }.buttonStyle(QuietButton(selected: selection != nil)).onHover { hover = $0 }.accessibilityAddTraits(selection != nil ? .isSelected : [])
  }
}

extension Desk {
  /// "claude-opus-5-6" -> "Opus 5.6", "gpt-6.3-astra" -> "GPT-6.3 Astra". Anything else stays as it is.
  nonisolated static func nice(_ model: String?) -> String? {
    guard let model, !model.isEmpty else { return nil }
    guard !model.contains(" "), model == model.lowercased() else { return model }
    var parts = model.split(separator: "-").map(String.init)
    if parts.first == "claude" {
      parts.removeFirst()
      let numbers = parts.filter { Int($0) != nil && $0.count < 3 }, names = parts.filter { Int($0) == nil }
      return names.isEmpty ? model : names.map(\.capitalized).joined(separator: " ") + (numbers.isEmpty ? "" : " " + numbers.joined(separator: "."))
    }
    if parts.first == "gpt", parts.count > 1 { return "GPT-" + parts[1] + parts.dropFirst(2).map { " " + $0.capitalized }.joined() }
    return model
  }
  var bot: String { cli ? "Clawd" : "Alfred" }
  var shortcuts: [Agent] { folders.flatMap { sessions($0) } }
  func switchChat(_ a: Agent) {
    panel = nil
    route = [a.id]
    folded = folded.filter { id in !folders.contains { $0.id == id && sessions($0).contains(a) } }
  }
}

struct Bot: View {
  @Environment(Desk.self) var d
  @Environment(\.accessibilityReduceMotion) var still
  var size: CGFloat
  var pose: AlfredState = .idle
  var body: some View {
    if d.cli { Face(kind: .claude).frame(width: size) }
    else {
      // No idle loop: a still face with the true mood, and one small tip toward the mic.
      AlfredView(state: pose, size: size, lowPower: true, compact: size < 45)
        .rotationEffect(.degrees(pose == .listening && !still && size >= 45 ? 3 : 0))
        .animation(still ? nil : .spring(duration: 0.2, bounce: 0), value: pose)
    }
  }
}

struct Workspace: View {
  @Environment(Desk.self) var d
  @Environment(\.sheetOutside) private var outside
  /// Nil: the empty chat.
  let a: Agent?
  var body: some View {
    GeometryReader { geo in
      let width = geo.size.width
      let overlay = !outside && width < 640 && d.inspector != nil && d.inspector != .browser // Crew Browser
      HStack(spacing: 0) {
        Group {
          if let a { Conversation(a: a).id(d.pageID(a.id)) } else { Fresh() }
        }.frame(maxWidth: .infinity).opacity(overlay ? 0 : 1).disabled(overlay).accessibilityHidden(overlay)
        if !outside, let panel = d.inspector, !overlay {
          InspectorView(a: a, panel: panel).frame(width: min(460, max(300, width * 0.4))).id(panel)
        }
      }.overlay {
        if let panel = d.inspector, overlay { InspectorView(a: a, panel: panel).id(panel) }
      }
    }
  }
}

/// Static sidebar portrait. Use the owner's original layers without starting an idle loop.
/// The test host registers these same images with AppKit without an app asset catalog.
struct SidebarFace: View {
  @Environment(Desk.self) private var d
  let mood: AlfredState

  var body: some View {
    if !d.cli, let body = NSImage(named: "AlfredBody"),
       let left = NSImage(named: "AlfredEyeL"), let right = NSImage(named: "AlfredEyeR") {
      let y: CGFloat = mood == .reading ? 0.65 : mood == .thinking ? -0.65 : 0
      ZStack(alignment: .topLeading) {
        Image(nsImage: body).resizable().frame(width: 21, height: 22)
        Image(nsImage: left).resizable().frame(width: 2.14, height: 2.77).offset(x: 7.39, y: 7.22 + y)
        Image(nsImage: right).resizable().frame(width: 2.21, height: 2.84).offset(x: 11.54, y: 7.19 + y)
      }.scaleEffect(18.0 / 21).frame(width: 18, height: 19).accessibilityHidden(true)
    } else { Bot(size: 18, pose: mood) }
  }
}

struct Sessions: View {
  @Namespace private var selection
  @Environment(\.accessibilityReduceMotion) private var still
  @Environment(\.accessibilityReduceTransparency) private var solid
  private var mood: AlfredState {
    if let pose = d.alfredPose { return pose }
    guard let bot = d.chief else { return .idle }
    switch bot.state {
    case .working: return bot.doing.localizedCaseInsensitiveContains("read") ? .reading : .thinking
    case .done: return .replying
    default: return .idle
    }
  }
  private var status: String {
    guard let bot = d.chief else { return "" }
    if mood == .listening { return "Listening" }
    if mood == .replying { return "Reply ready" }
    if bot.state == .waiting { return "Needs you" }
    if bot.state == .failed { return "Needs attention" }
    return bot.state == .working ? (bot.doing.isEmpty ? "Thinking" : bot.doing) : ""
  }
  @Environment(Desk.self) var d
  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
    HStack { PanelButton(); Spacer() }.padding(.leading, Look.lights + 16).padding(.top, Look.bar).frame(height: 38, alignment: .top)
    VStack(spacing: 1) {
      SideRow(title: "New chat", icon: "square.and.pencil", hint: "⌘N") { d.fresh(d.selected.flatMap { d.project($0) }) }
      Button { d.open("chief") } label: {
        HStack(spacing: 8) {
          SidebarFace(mood: mood)
          Text(d.bot)
          if !status.isEmpty { SidebarText(text: status).font(.ui(size: 11)).foregroundStyle(Theme.supporting) }
          else { Spacer(minLength: 0) }
        }
          .padding(.horizontal, 8).frame(height: 30)
          .background { if d.route.last == "chief" { Selection(space: selection) } }.contentShape(Rectangle())
      }.disabled(d.chief == nil).help(d.bot + " (⌘J)").accessibilityLabel(d.bot).accessibilityValue(status)
      SideRow(title: "Search", icon: "magnifyingglass", hint: "⌘K") { d.panel = .jump }
      let busy = d.workingNow.count
      SideRow(title: "Working now", icon: "waveform.path", hint: busy > 0 ? "\(busy)" : "",
              selection: d.page == "" ? selection : nil) { d.openThreads() }
        .accessibilityValue("\(busy) working")
      SideRow(title: "Rooms", icon: "point.3.connected.trianglepath.dotted", selection: d.route.last == Desk.roomsRoute ? selection : nil) { d.openRooms() }
    }.padding(.horizontal, 10).padding(.bottom, 10)
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 4) {
        Text("Projects").font(.ui(size: 11.5)).foregroundStyle(Theme.supporting).padding(.leading, 10).padding(.top, 4)
        let old = d.folders.filter { !d.recent($0) }
        ForEach(d.folders.filter { d.recent($0) }) { SideProject(p: $0, selection: selection) }
        if !old.isEmpty {
          SideRow(title: d.moreProjects ? "Show less" : "Show more", icon: d.moreProjects ? "chevron.up" : "chevron.down", hint: "\(old.count)") { d.moreProjects.toggle() }.foregroundStyle(Theme.supporting).padding(.top, 6)
          if d.moreProjects { ForEach(old) { SideProject(p: $0, selection: selection) } }
        }
      }.padding(10)
    }.scrollIndicators(.never)
    PersonButton().padding(8)
    }.font(.ui(size: 12.5)).foregroundStyle(Theme.paper)
      .background {
        if solid { Look.sideFill }
        else { SidebarMaterial().overlay(Look.sideFill.opacity(0.78)) }
      }
  }
}

extension Desk {
  private static func age(_ ms: Int) -> Double { (Date().timeIntervalSince1970 * 1000 - Double(ms)) / 86_400_000 }
  /// Touched in the last 3 days, busy, or open right now.
  func recent(_ a: Agent) -> Bool { demo || a.state == .working || a.state == .waiting || a.id == route.last || Self.age(a.at) < 3 }
  /// Worked in during the last 7 days.
  func recent(_ p: CrewProject) -> Bool {
    let last = max(p.at ?? 0, sessions(p).map(\.at).max() ?? 0)
    return demo || p.id == newProject || sessions(p).contains { $0.state == .working || $0.state == .waiting || $0.id == route.last } || Self.age(last) < 7
  }
}

/// A folder and its chats. Older chats wait behind "Show more".
struct SideProject: View {
  @Environment(Desk.self) var d
  let p: CrewProject
  let selection: Namespace.ID
  @Environment(\.accessibilityReduceMotion) private var still
  var body: some View {
    let open = !d.folded.contains(p.id), all = d.sessions(p).sorted { $0.at > $1.at }
    // Busy ones always, then the newest: five are enough to see at once.
    let busy = all.filter { $0.state == .working || $0.state == .waiting || $0.id == d.route.last }
    let calm = all.filter { a in !busy.contains { $0.id == a.id } && d.recent(a) }.prefix(max(0, 5 - busy.count))
    let now = all.filter { a in busy.contains { $0.id == a.id } || calm.contains { $0.id == a.id } }
    let old = all.count - now.count, more = d.all.contains(p.id)
    VStack(alignment: .leading, spacing: 1) {
      let waiting = all.filter { $0.state == .waiting }.count
      let working = all.filter { $0.state == .working }.count
      HStack(spacing: 0) {
        Button {
          withAnimation(still ? nil : .spring(duration: 0.2, bounce: 0)) {
            if open { d.folded.insert(p.id) } else { d.folded.remove(p.id) }
          }
        } label: {
          FolderMark(open: open).foregroundStyle(Theme.dim).padding(.horizontal, 5).frame(height: 30).contentShape(Rectangle())
        }.accessibilityLabel((open ? "Close " : "Open ") + p.name).help(open ? "Close folder" : "Open folder")
        Button { d.openThreads(p.id) } label: {
          HStack(spacing: 10) {
            Text(p.name).lineLimit(1).padding(.leading, 5)
            Spacer(minLength: 0)
            if !open {
              if working > 0 { StateMark(state: .working) }
              if waiting > 0 { StateMark(state: .waiting) }
            }
          }.frame(height: 27).contentShape(Rectangle())
        }.accessibilityLabel(p.name + ", project page, \(waiting) waiting, \(working) working")
        if d.projects.contains(where: { $0.id == p.id }) {
          Button { d.fresh(p) } label: {
            Image(systemName: "plus").foregroundStyle(Theme.dim).frame(width: 22, height: 22).contentShape(Rectangle())
          }.help("New chat in " + p.name).accessibilityLabel("New chat in " + p.name)
        }
      }.padding(.leading, 5).padding(.trailing, 5)
        .background { if d.page == p.id { Selection(space: selection) } }
      if open {
        ForEach(more ? all : now) { a in
          Button { d.switchChat(a) } label: {
            HStack(spacing: 6) {
              VStack(alignment: .leading, spacing: 1) {
                SidebarText(text: a.title).frame(height: 17)
                if a.state == .working, !a.doing.isEmpty {
                  SidebarText(text: a.doing).font(.ui(size: 11)).foregroundStyle(Theme.dim).frame(height: 15)
                }
              }
              if d.finished.ids.contains(a.id) {
                Circle().fill(Theme.paper).frame(width: 5, height: 5)
              } else { StateMark(state: a.state) }
            }.padding(.leading, 35).padding(.trailing, 10).padding(.vertical, 5)
              .background { if a.id == d.route.last { Selection(space: selection) } }.contentShape(Rectangle())
          }.help(a.title + " · " + a.state.label).accessibilityLabel(a.title + ", " + a.state.label)
            .accessibilityValue(d.finished.ids.contains(a.id) ? "Just finished" : a.state == .working ? a.doing : "")
            .accessibilityAddTraits(a.id == d.route.last ? .isSelected : [])
        }.transition(still ? .identity : .opacity.combined(with: .offset(y: -5)))
        if old > 0 {
          Button { if more { d.all.remove(p.id) } else { d.all.insert(p.id) } } label: {
            Text(more ? "Show less" : "All \(all.count) chats").foregroundStyle(Theme.dim).padding(.leading, 35).frame(maxWidth: .infinity, minHeight: 28, alignment: .leading).contentShape(Rectangle())
          }
        }
      }
    }.padding(.bottom, 4)
  }
}

enum SidebarOrder {
  static func near(_ ids: [String], _ old: String?, _ new: String) -> Bool {
    guard let old, old != new, let i = ids.firstIndex(of: old), let j = ids.firstIndex(of: new) else { return false }
    return abs(i - j) <= 2
  }

  static func preview(_ all: [Agent], current: String?, recent: (Agent) -> Bool) -> [Agent] {
    let busy = Set(all.filter { $0.state == .working || $0.state == .waiting || $0.id == current }.map(\.id))
    let calm = all.filter { !busy.contains($0.id) && recent($0) }.prefix(max(0, 5 - busy.count))
    let included = busy.union(calm.map(\.id))
    return all.filter { included.contains($0.id) }
  }
}

/// An angled front flap makes the open folder distinct even at sidebar size.
private struct FolderMark: View {
  let open: Bool
  var body: some View {
    ZStack {
      Image(systemName: "folder").font(.ui(size: 12))
      if open {
        Path { p in
          p.move(to: CGPoint(x: 1, y: 12))
          p.addLine(to: CGPoint(x: 4, y: 5))
          p.addLine(to: CGPoint(x: 17, y: 5))
          p.addLine(to: CGPoint(x: 14, y: 12))
          p.closeSubpath()
        }.fill().overlay(alignment: .top) {
          Rectangle().fill(Look.sideFill).frame(width: 12, height: 1).offset(x: 2, y: 4)
        }
      }
    }.frame(width: 16, height: 13).accessibilityHidden(true)
  }
}

/// Turning circle while it works, a dot when it needs you, nothing when it is quiet.
struct StateMark: View {
  let state: AgentState
  var body: some View {
    switch state {
    case .working:
      Motion(.ring)
    case .waiting: Circle().fill(Theme.orange).frame(width: 7, height: 7)
    case .failed: Circle().fill(Theme.red).frame(width: 7, height: 7)
    default: EmptyView()
    }
  }
}
