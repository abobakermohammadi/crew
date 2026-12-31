import SwiftUI

/// Where a chat starts, and what you see when the app opens: type and send, nothing in between.
@MainActor struct Fresh: View {
  @Environment(Desk.self) var d
  static let key = "new"
  @State private var picker = PickerModel()
  @State private var places = [PlaceOption]()
  @State private var place = "mac"
  @State private var mode: String?
  @State private var ready = false
  @State private var why = ""
  @State private var controls = false
  /// Another Codex account than the one Orca has selected.
  @State private var account: String?
  @State private var folder: URL?
  @State private var voice = Voice()
  @State private var slash = SlashModel()
  @State private var mention = MentionModel()
  @Environment(\.accessibilityReduceMotion) private var still
  @FocusState private var focus: Bool

  private var text: String { d.drafts[Self.key] ?? "" }
  private var project: CrewProject? { ["__none", "__folder"].contains(d.newProject ?? "") ? nil : d.projects.first { $0.id == d.newProject } ?? d.projects.max { ($0.at ?? 0) < ($1.at ?? 0) } }
  private var modes: [HarnessMode] { picker.harness?.modes ?? [] }
  private var blocked: String? {
    if place != "mac", !(d.files[Self.key] ?? []).isEmpty { return "Choose This Mac for attachments." }
    return places.first { $0.place == place }.flatMap { $0.ok ? nil : $0.why ?? "Can’t start here right now." } }
  private var isTour: Bool { WelcomeRule.isTourCommand(text) }
  private var valid: Bool { isTour || (blocked == nil && Outgoing.canStart(text, files: d.files[Self.key] ?? []) && (!ready || picker.harness.map { picker.usable($0) } ?? false)) }
  /// While the tools are still being read, the last one used.
  private var chosen: Pick {
    if ready { return picker.pick }
    let last = UserDefaults.standard.data(forKey: "pick.last").flatMap { try? JSONDecoder().decode(Pick.self, from: $0) }
    return d.demo ? Pick(harness: "claude") : last ?? Pick(harness: "claude")
  }

  var body: some View {
    VStack(spacing: 0) {
      // Only your numbers, then the field at the bottom where it also stands in a chat.
      GeometryReader { geo in
        // A low window loses the squares first, then the tiles. Never the field.
        ViewThatFits(in: .vertical) {
          StatsCard(squares: true)
          StatsCard(squares: false)
          Color.clear.frame(height: 0)
        }.padding(.horizontal, Look.air - 18)
          .frame(width: geo.size.width, height: geo.size.height)
      }.overlay { if controls { Color.clear.contentShape(Rectangle()).onTapGesture { controls = false } } }
      StrugglesWeekLine().frame(maxWidth: Look.field).padding(.horizontal, Look.air - 18).padding(.bottom, 10)
      if d.showQuietTour {
        HStack(spacing: 10) {
          Text(d.welcome?.quietLine ?? "I'm Alfred — I look after your crew. Say /tour anytime for a quick look around.")
            .font(.ui(size: 12)).foregroundStyle(Theme.dim).fixedSize(horizontal: false, vertical: true)
          Spacer(minLength: 8)
          Button("Show me around") { d.openWelcomeTour() }.buttonStyle(.plain).font(.ui(size: 12, weight: .medium))
          Button("Dismiss") { d.dismissQuietTour() }.buttonStyle(.plain).font(.ui(size: 12)).foregroundStyle(Theme.dim)
        }
        .padding(.horizontal, 12).padding(.vertical, 8).card(10)
        .frame(maxWidth: Look.field).padding(.horizontal, Look.air - 18).padding(.bottom, 10)
      }
      VStack(alignment: .leading, spacing: 8) {
        if let blocked { Label(blocked, systemImage: "exclamationmark.triangle").font(.ui(size: 13)).foregroundStyle(Theme.orange).frame(maxWidth: .infinity, alignment: .leading) }
        if !why.isEmpty { Text(why).foregroundStyle(Theme.orange).frame(maxWidth: .infinity, alignment: .leading) }
        if voice.listening { VoiceMound(voice: voice) }
        box
        footer
      }
        // Floats over the page; nothing below it moves.
        .overlay(alignment: .bottomTrailing) {
          if controls {
            ModelPopup(picker: picker, account: $account).padding(.bottom, 34).transition(.scale(scale: 0.97, anchor: .bottomTrailing).combined(with: .opacity))
          }
        }
        .frame(maxWidth: Look.field).padding(.horizontal, Look.air - 18).padding(.bottom, 18).animation(still ? nil : .spring(duration: 0.2, bounce: 0), value: controls)
    }
    .onAppear { focus = true }.onDisappear { voice.stop() }
    // At launch the window is not key yet when the page appears.
    .task { try? await Task.sleep(for: .milliseconds(150)); focus = true }
    .onChange(of: d.freshCount) { focus = true }
    .onChange(of: picker.pick.harness) { account = nil; mode = d.rememberedMode(for: picker.pick.harness, among: modes) }
    .onChange(of: controls) { if controls { Task { await tools(refresh: true) } } }
    .onChange(of: d.toolModelRefresh) { Task { await tools(refresh: true) } }
    .task(id: project?.id) { await options() }
    .task(id: [project?.id ?? "", place]) { await tools() }
  }

  private var box: some View {
    FieldBox {
      DraftItems(chat: Self.key)
    } words: {
      TextField("What are we building?",
                text: Binding(get: { text }, set: { d.type($0, in: Self.key) }), axis: .vertical)
        .lineLimit(1...8).textFieldStyle(.plain).focused($focus).onSubmit { if valid { start() } }.frame(maxWidth: .infinity, alignment: .topLeading)
        .slashKeys(slash, text, write: { d.type($0, in: Self.key); focus = true }, send: { if valid { start() } })
        .mentionKeys(mention, text, write: { d.type($0, in: Self.key); focus = true })
    } plus: {
      if place == "mac" && d.sameMac { PlusButton(help: "Add a file or folder to the task", connector: { d.openAddConnector() }, createFile: { d.createFile(Self.key) }) { d.addPaths(Self.key); focus = true } }
    } actions: {
      MicButton(voice: voice, id: Self.key)
      Button { start() } label: { SendArrow(ready: valid) }
        .disabled(!valid).keyboardShortcut(.return, modifiers: .command).accessibilityLabel("Start")
    }.card(18).slashList(slash, text: text, harness: picker.pick.harness, project: project?.id, client: d.client, demo: d.demo, write: { d.type($0, in: Self.key); focus = true }, send: { if valid { start() } }).mentionList(mention, text: text, project: project?.id, client: d.client, demo: d.demo, write: { d.type($0, in: Self.key); focus = true }).modifier(PictureInput(chat: Self.key))
  }

  private var footer: some View {
    ComposerFooter { compact in
      Menu {
        Button("No project") { folder = nil; d.newProject = "__none"; place = "mac" }
        if d.sameMac { Button("Choose or create a folder…") { chooseFolder() } }
        ForEach(d.projects) { p in Button(p.name) { folder = nil; d.newProject = p.id } }
      } label: { FootLabel(icon: "folder", text: project?.name ?? folder?.lastPathComponent ?? "No project", iconOnly: compact) }.foot().help(project?.name ?? "Project")
      Menu {
        ForEach(places) { p in Button(Self.title(p.place) + (p.ok ? "" : " · " + (p.why ?? "not available"))) { place = p.place }.disabled(!p.ok) }
      } label: { FootLabel(icon: place == "cloud" ? "cloud" : place == "windows" ? "pc" : "laptopcomputer", text: Self.title(place), iconOnly: compact) }.foot().help("Where it runs · " + Self.title(place))
    } permissions: {
      ModeButton(modes: modes, selected: mode) { mode = $0; d.rememberMode($0, for: picker.pick.harness) }
    } model: {
      Button { controls.toggle() } label: { FootLabel(icon: nil, text: ready ? Self.line(picker) : "Loading…", bright: true, kind: AgentKind(rawValue: picker.pick.harness) ?? .other) }.help("Model and thinking effort")
    }
  }

  static let name = NSFullUserName().split(separator: " ").first.map(String.init) ?? ""
  static func title(_ place: String) -> String { place == "mac" ? "This Mac" : place.capitalized }
  static func line(_ p: PickerModel) -> String {
    [p.model?.name ?? p.harness?.name ?? "Model", p.pick.effort.map { Look.dial ? $0 : $0.capitalized }].compactMap(\.self).joined(separator: Look.dial ? ", " : " · ")
  }

  private func options() async {
    guard let project, let c = d.client else {
      places = [.init(place: "mac", ok: true, why: nil, agents: nil)]
      place = "mac"
      return
    }
    do {
      let o = try await c.projectOptions(id: project.id)
      try Task.checkCancellation()
      places = o.places
      why = ""
      let ok = places.filter(\.ok)
      place = ok.first { $0.place == o.last?.place }?.place ?? ok.first { $0.place == "mac" }?.place ?? ok.first?.place ?? "mac"
    } catch { if !Task.isCancelled { why = error.localizedDescription } }
  }
  private func tools(refresh: Bool = false) async {
    let next = PickerModel(project: project?.name)
    if d.demo { next.use(Desk.tools); picker = next; ready = true; controls = d.snapshot == "start-model"; return }
    guard let c = d.client else { return }
    if !refresh { ready = false }
    do {
      let list = try await c.harnesses(place: place)
      try Task.checkCancellation()
      let allowed = places.first { $0.place == place }?.agents
      next.use(list.filter { allowed?.contains($0.id) ?? true })
      if refresh { next.select(picker.pick) }
      picker = next
      ready = true
    } catch { if !Task.isCancelled { why = error.localizedDescription } }
  }

  private func chooseFolder() {
    let panel = NSOpenPanel()
    panel.canChooseFiles = false
    panel.canChooseDirectories = true
    panel.canCreateDirectories = true
    panel.allowsMultipleSelection = false
    panel.message = "Choose a folder for this chat. You can create a new folder here."
    if panel.runModal() == .OK, let chosen = panel.url { folder = chosen; d.newProject = "__folder"; place = "mac" }
  }

  private func start() {
    if isTour {
      d.drafts[Self.key] = ""
      d.openWelcomeTour()
      return
    }
    voice.stop()
    controls = false
    let pick = chosen
    let new = NewChat(project: project?.id ?? "", projectName: project?.name ?? folder?.lastPathComponent ?? "No project", place: place, pick: pick,
                      tool: picker.harness?.name ?? pick.harness.capitalized, mode: mode, account: account, confirmCloud: place == "cloud", folder: folder?.path)
    let task = text.trimmingCharacters(in: .whitespacesAndNewlines)
    let option = places.first { $0.place == place }
    if ready { picker.remember() }
    let go = { d.startChat(new, text: task, projectID: project?.id ?? (folder == nil ? "__none" : "__folder")) }
    // Only what leaves this Mac asks once more.
    if place == "cloud" { d.ask(option?.note ?? "Start this in the cloud?") { go() } } else { go() }
  }
}

/// Keep the model and permission names readable, even beside an inspector.
struct ComposerFooter<Leading: View, Permissions: View, Model: View>: View {
  @ViewBuilder let leading: (Bool) -> Leading
  @ViewBuilder let permissions: () -> Permissions
  @ViewBuilder let model: () -> Model
  var body: some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 4) {
        leading(false)
        permissions()
        Spacer(minLength: 8)
        model()
      }.frame(minWidth: 480)
      VStack(spacing: 4) {
        HStack(spacing: 4) {
          leading(true)
          Spacer(minLength: 4)
          permissions()
        }
        HStack(spacing: 4) { Spacer(minLength: 0); model() }
      }
    }
  }
}

struct FootIcon: View {
  let name: String
  init(_ name: String) { self.name = name }
  var body: some View {
    Image(systemName: name).font(.ui(size: 14)).foregroundStyle(Theme.supporting).frame(width: Look.s(28), height: Look.s(28))
      .contentShape(Rectangle())
  }
}
struct FootLabel: View {
  let icon: String?
  let text: String
  var bright = false
  var kind: AgentKind? = nil
  var iconOnly = false
  var body: some View {
    HStack(spacing: 6) {
      if let kind { Face(kind: kind).frame(width: 18, height: 14) }
      if let icon { Image(systemName: icon) }
      if !iconOnly { Text(text).fixedSize(horizontal: false, vertical: true) }
    }.font(.ui(size: 13)).foregroundStyle(bright ? Theme.paper : Theme.supporting).padding(.horizontal, 8).frame(minHeight: 32).contentShape(Rectangle()).accessibilityElement(children: .ignore).accessibilityLabel(text).help(text)
  }
}
extension View {
  func foot() -> some View { menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize() }
}

/// Permission in one tap, always in the same place.
struct ModeButton: View {
  @Environment(Desk.self) var d
  let modes: [HarnessMode], selected: String?
  let choose: (String) -> Void
  /// False for a chat that was not started in Crew: the server refuses bypass there.
  var bypass = true
  var body: some View {
    if !modes.isEmpty {
      Menu {
        ForEach(modes) { m in
          if m.id == "full" && !bypass { Button("\(m.name): only for chats started in Crew") {}.disabled(true) } else {
          Button {
            if m.id == "full" { d.ask("Bypass permissions?\n" + (m.says ?? "This tool can run commands and change files without asking again.")) { choose(m.id) } } else { choose(m.id) }
          } label: { if selected == m.id { Label(m.name, systemImage: "checkmark") } else { Text(m.name) } }
          }
        }
      } label: {
        FootLabel(icon: selected == "full" ? "exclamationmark.shield.fill" : "shield", text: modes.first { $0.id == selected }?.name ?? "Permissions")
      }.foot().help("What it may do without asking")
    }
  }
}

extension Desk {
  /// Straight to an empty chat, in this project if given.
  func fresh(_ p: CrewProject? = nil) {
    if let p { newProject = p.id }
    panel = nil
    route = []
    freshCount += 1
  }
  func watchTodos(_ id: String?) async {
    guard let id, let client, page == nil, roomRoute == nil, !Outgoing.isProvisional(id) else { return }
    while !Task.isCancelled {
      if let list: TodoList = try? await client.get("v1/todos", query: [.init(name: "agent", value: id)], timeout: 15) { todos[id] = list.items }
      try? await Task.sleep(for: .seconds(state.agents.first { $0.id == id }?.state == .working ? 5 : 30))
    }
  }
}
