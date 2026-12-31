import SwiftUI

@main struct CrewApp: App {
  @State private var desk: Desk
  @State private var alfredDesktop: AlfredDesktopController
  @FocusedValue(\.roomPlanZoom) private var planZoom
  @Environment(\.openWindow) private var openWindow
  init() {
    let args = CommandLine.arguments
    if let i = args.firstIndex(of: "--snapshot") {
      guard args.indices.contains(i + 1) else { exit(2) }
      do {
        let only = args.firstIndex(of: "--only").flatMap { args.indices.contains($0 + 1) ? args[$0 + 1].split(separator: ",").map(String.init) : nil }
        try Snapshots.write(URL(fileURLWithPath: args[i + 1], isDirectory: true), only: only)
        exit(0)
      } catch {
        print(error)
        exit(1)
      }
    }
    if let i = args.firstIndex(of: "--film") {
      guard args.indices.contains(i + 2) else { exit(2) }
      do {
        try Snapshots.film(args[i + 1], into: URL(fileURLWithPath: args[i + 2], isDirectory: true), seconds: args.indices.contains(i + 3) ? Double(args[i + 3]) ?? 4 : 4)
        exit(0)
      } catch {
        print(error)
        exit(1)
      }
    }
    let desk = Desk(demo: args.contains("--demo"))
    _desk = State(initialValue: desk)
    _alfredDesktop = State(initialValue: AlfredDesktopController(desk))
    if !args.contains("--demo") { Keeper.shared.start() }
  }
  var body: some Scene {
    Window("Crew", id: "main") {
      ObservedWindow {
      Root().id(desk.zoom).environment(desk).frame(minWidth: 800, minHeight: 570)
        .onAppear { alfredDesktop.reopenCrew = { openWindow(id: "main") } }
        .task { if let icon = Bundle.main.url(forResource: "Crew", withExtension: "icns").flatMap(NSImage.init(contentsOf:)) { NSApp.applicationIconImage = icon } }
        .whileSeen(desk.client?.pairing) { await desk.refresh() }
        .whileSeen(desk.client?.pairing) { await desk.checkWelcome() }
        .whileSeen(desk.client?.pairing) { await desk.loadUpdate() }
        .whileSeen([desk.client?.pairing.name ?? "", desk.settings == .mac ? "page" : ""]) { await desk.metrics() }
        .whileSeen(desk.panel == nil ? desk.route.last : nil) { if desk.panel == nil { await desk.watch(desk.route.last) } }
        .whileSeen(desk.panel == nil ? desk.route.last : nil) { if desk.panel == nil { await desk.watchTodos(desk.route.last) } }
      }
    }.defaultSize(width: 1280, height: 860).windowResizability(.contentMinSize).windowStyle(.hiddenTitleBar)
      .commands {
        CommandGroup(replacing: .appSettings) {
          Button("Settings…") { desk.settings = desk.settings ?? .profile }.keyboardShortcut(",")
        }
        CommandGroup(after: .toolbar) {
          Button("Zoom In") {
            if let planZoom { planZoom.zoomIn() } else { desk.zoom(by: 1) }
          }.keyboardShortcut("+", modifiers: .command)
          Button("Zoom Out") {
            if let planZoom { planZoom.zoomOut() } else { desk.zoom(by: -1) }
          }.keyboardShortcut("-", modifiers: .command)
          Button(planZoom == nil ? "Actual Size" : "Fit Plan") {
            if let planZoom { planZoom.fit() } else { desk.zoom(by: 0) }
          }.keyboardShortcut("0", modifiers: .command)
        }
        CommandMenu("Crew") {
          Button("Alfred on the desktop") { desk.alfredHiddenUntil = .distantPast; desk.alfredOnScreen = true; desk.alfredHome = desk.alfredHome == .desktop ? .inside : .desktop }.keyboardShortcut("a", modifiers: [.command, .control, .shift])
          Button("Find in chat") { instantly { ChatFind.shared.open(desk.selected?.id) } }.keyboardShortcut("f").disabled(desk.selected == nil)
          Button("Jump anywhere") { desk.panel = .jump }.keyboardShortcut("k").disabled(
            !desk.demo && desk.client == nil)
          Button("New chat") { instantly { desk.fresh(desk.selected.flatMap { desk.project($0) }) } }.keyboardShortcut("n").disabled(!desk.demo && desk.client == nil)
          Button("Toggle chat list") { instantly { desk.sidebar.toggle() } }.keyboardShortcut("s",modifiers:[.command,.control])
          ForEach(1...9,id: \.self) { n in
            Button("Chat \(n)") {
              let rows = desk.shortcuts
              if rows.count >= n { instantly { desk.switchChat(rows[n-1]) } }
            }.keyboardShortcut(KeyEquivalent(Character(String(n)))).disabled(desk.route.isEmpty || desk.panel != nil)
          }
          Button(desk.bot) { instantly { desk.open("chief") } }.keyboardShortcut("j").disabled(desk.chief == nil)
          Button("Back") { instantly { desk.escape() } }.keyboardShortcut(.escape, modifiers: []).disabled(
            desk.route.isEmpty && desk.panel == nil && !desk.panelOpen && desk.pictures == nil && desk.renaming == nil && desk.settings == nil && !desk.alfredFloatingOpen)
          Button("Switch appearance") { desk.cli.toggle() }.keyboardShortcut(
            "l", modifiers: [.command, .shift])
          Divider()
          // Also here, because the quiet pages have nothing at the top.
          if desk.demo || LocalCrew.available { Button("Connect iPhone…") { desk.panel = .phone } }
          Button("What \(desk.bot) knows") { desk.open("chief"); desk.panel = .memory }.disabled(desk.chief == nil)
          Button("Browser") { desk.toggleBrowser() }.keyboardShortcut("b") // Crew Browser
          Button("Browser page") { desk.browserPage() } // Crew Browser
          Button("Chat tools") { desk.inspector = desk.lastInspector }.disabled(desk.selected == nil || desk.panel != nil)
          Button("Accounts") { desk.inspector = nil; desk.panel = .accounts }
          Button("Health and limits") { desk.panel = .stats }
          Button(desk.dial ? "Use the grey look" : "Use charcoal and cream") { desk.dial.toggle() }.disabled(desk.cli)
          if !desk.demo && !LocalCrew.available {
            Button("Forget pairing") {
              desk.ask("Forget this pairing and quit Crew?") {
                PairingStore.clear()
                NSApp.terminate(nil)
              }
            }
          }
        }
      }
    WindowGroup("Room plan", id: "room-plan", for: String.self) { $roomId in
      if let roomId {
        RoomPlanWindowView(roomId: roomId)
          .environment(desk)
          .frame(minWidth: 780, minHeight: 520)
          .background(Look.page)
          .environment(\.colorScheme, .dark)
          .preferredColorScheme(.dark)
      }
    }
    .defaultSize(width: 1320, height: 840)
    .windowResizability(.contentMinSize)
  }
}
/// Keys are pressed a hundred times a day: what they do never animates.
@MainActor func instantly(_ work: () -> Void) {
  var t = Transaction()
  t.disablesAnimations = true
  withTransaction(t, work)
}
struct Root: View {
  @Environment(Desk.self) var d
  @Environment(\.accessibilityReduceMotion) private var still
  @Environment(\.colorSchemeContrast) private var contrast
  @ScaledMetric var size = 13.0
  var body: some View {
    return VStack(spacing: 0) {
      if (!d.demo && d.client == nil) || d.panel == .pairing {
        PairForm().frame(maxWidth: .infinity, maxHeight: .infinity)
      } else {
        // Two sheets side by side, up to the very top of the window: no strip, no lines between.
        GeometryReader { window in
        let wide = window.size.width >= 940
        HStack(spacing: 0) {
          if d.sidebar {
            // The panel and the page, one thin line between them, over the full height.
            HStack(spacing: 0) {
              if d.dialLook { DialSide().frame(width: Look.side) }
              else { Sessions().frame(width: 236) }
              Rectangle().fill(Color.white.opacity(Palette.line)).frame(width: 1).accessibilityHidden(true)
            }.transition(.move(edge: .leading))
          }
          // Under his face the chat runs to the very top, so the bar lies over it.
          let floating = d.panel == nil && d.selected?.isChief == true
          VStack(spacing: 0) {
            if !floating { header }
            if !d.connection.isEmpty { Text(d.connection).font(.ui(size: 13)).foregroundStyle(Theme.orange).padding(8) }
            if d.panel == .browser { BrowserPage(chat: d.selected, full: true).id(d.selected?.id) } // Crew Browser
            else if let panel = d.panel {
              ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                  switch panel {
                  case .browser: EmptyView() // Crew Browser
                  case .jump: Jump()
                  case .stats: EmptyView()
                  case .settings(let a): Setup(agent: a, demo: d.demo)
                  case .pairing: EmptyView()
                  case .phone: PhoneCode()
                  case .memory: MemoryPage()
                  case .accounts: AccountsPage()
                  }
                }.frame(maxWidth: 540, alignment: .leading).padding(32).frame(maxWidth: .infinity)
              }
            } else if let room = d.roomRoute {
              RoomsPage(route: room).id(room)
            } else if d.route.last == Desk.roomsRoute {
              RoomsList()
            } else if let project = d.page {
              ThreadsPage(project: project).id(project)
            } else if d.selected == nil && !d.route.isEmpty {
              Text("Opening…").foregroundStyle(Theme.dim).frame(maxHeight: .infinity)
            } else {
              Workspace(a: d.selected)
            }
          }.frame(maxWidth: .infinity).overlay(alignment: .top) { if floating { header } }
          if d.dialLook && wide { DialSheetHost() }
        }.overlay(alignment: .trailing) {
          // Short of room, the panel lies over the page.
          if d.dialLook && !wide && d.panelOpen && (d.sheetFile != nil || d.browsing != nil || (d.selected?.isChief == true && d.inspector != .browser) || (d.selected == nil && d.inspector != nil)) { DialSheetHost() }
        }.overlay(alignment: .topTrailing) { CornerButtons(activity: activityButton) }
          .environment(\.sheetOutside, d.dialLook && wide).animation(still ? nil : .snappy(duration: 0.24), value: d.sidebar)
        }
      }
    }
    .overlay { if let page = d.settings { SettingsWindow(page: page) } }
    .overlay(alignment: .topLeading) {
      if AlfredDesktopPlace.surface(home: d.alfredHome, hiddenUntil: d.alfredHiddenUntil, now: Date()) == .inside && d.alfredOnScreen {
        AlfredOverlay().environment(d).accessibilityHidden(d.settings != nil || d.pending != nil || d.pictures != nil)
          .allowsHitTesting(d.settings == nil && d.pending == nil && d.pictures == nil)
      }
    }
    .overlay { if d.showingWelcome { WelcomeOverlay() } }
    .overlay {
      if let id = d.toolUpdateWaiting {
        VStack(spacing: 12) {
          Text("Waiting for \(d.toolUpdateStatus?.tools.first(where: { $0.id == id })?.name ?? id) to finish its chats.")
          Button("Cancel update") { Task { await d.cancelWaitingToolUpdate() } }.buttonStyle(.plain).chip()
        }.padding(16).background(Theme.raised, in: RoundedRectangle(cornerRadius: 14)).shadow(radius: 16)
      }
    }
    .overlay {
      if let command = d.toolManualCommand {
        VStack(alignment: .leading, spacing: 10) {
          Text("Run this command by hand:").font(.ui(size: 13))
          Text(command).textSelection(.enabled).font(.ui(size: 12, design: .monospaced))
          HStack {
            Button("Close") { d.toolManualCommand = nil }.buttonStyle(.plain).chip()
            Button("Copy") { NSPasteboard.general.clearContents(); NSPasteboard.general.setString(command, forType: .string) }.buttonStyle(.plain).chip()
          }
        }.padding(16).background(Theme.raised, in: RoundedRectangle(cornerRadius: 14)).shadow(radius: 16)
      }
    }
    .overlay(alignment: .bottomTrailing) {
      if (d.toolUpdateStatus?.updates.isEmpty == false || d.updateStatus?.showLine == true), !d.demo, !d.needsOwner,
         d.pending == nil, d.updatePrompt == nil, d.settings == nil, d.sharing == nil, d.sending == nil,
         !(NSApp.keyWindow?.firstResponder is NSTextView) {
        UpdateLine(status: d.updateStatus?.showLine == true ? d.updateStatus : nil, tools: d.toolUpdateStatus?.updates ?? []).padding(18).transition(.move(edge: .bottom).combined(with: .opacity))
      }
    }
    .sheet(item: Binding(get: { d.sharing }, set: { d.sharing = $0 })) { ShareSheet(target: $0).environment(d) }
    .sheet(item: Binding(get: { d.sending }, set: { d.sending = $0 })) { SendCrewSheet(target: $0).environment(d) }
    .sheet(isPresented: Binding(get: { d.updatePrompt != nil }, set: { if !$0 { d.updatePrompt = nil } })) {
      if let prompt = d.updatePrompt { UpdatePromptSheet(prompt: prompt).environment(d) }
    }
    .disabled(d.pictures != nil).accessibilityHidden(d.pictures != nil)
    .overlay { if let shown = d.pictures { PictureViewer(shown: shown) } }
    // Messages float; the page never jumps.
    .overlay(alignment: .top) {
      if !d.error.isEmpty {
        HStack(spacing: 12) {
          Image(systemName: "exclamationmark.triangle").foregroundStyle(Theme.orange)
          Text(d.error).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
          Button { d.error = "" } label: { Image(systemName: "xmark").padding(5).contentShape(Rectangle()) }.accessibilityLabel("Dismiss")
        }.font(.ui(size: 13)).padding(.horizontal, 14).padding(.vertical, 9).background(Theme.raised, in: RoundedRectangle(cornerRadius: 12))
          .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.paper.opacity(0.12))).shadow(color: .black.opacity(0.5), radius: 16, y: 6)
          .frame(maxWidth: 520).padding(.top, 46).transition(.move(edge: .top).combined(with: .opacity))
      }
    }.animation(still ? nil : .snappy(duration: 0.25), value: d.error)
    .font(d.dialLook ? Dial.font(size) : .ui(size: d.cli ? 14 : size, design: d.cli ? .monospaced : .default))
    .foregroundStyle(contrast == .increased ? Color.white : Theme.paper).buttonStyle(QuietButton()).tint(Theme.orange)
    .frame(maxWidth: .infinity, maxHeight: .infinity).background(Look.page).ignoresSafeArea(.container, edges: .top).environment(
      \.colorScheme, .dark
    ).preferredColorScheme(.dark)
    .alert(
      d.pending ?? "",
      isPresented: Binding(get: { d.pending != nil }, set: { if !$0 { d.pending = nil } })
    ) {
      Button("Cancel", role: .cancel) { d.confirm = nil }.keyboardShortcut(.defaultAction)
      Button("Confirm") {
        let action = d.confirm
        d.confirm = nil
        action?()
      }
    }
  }
  private var activityButton: Bool { d.panel == nil && d.selected != nil && d.selected?.isChief != true }
  /// Pages that speak for themselves: nothing at the top.
  private var plain: Bool {
    d.panel == nil && (d.route.isEmpty || d.selected?.isChief == true || d.route.last == Desk.roomsRoute || d.page == "")
  }
  var header: some View {
    HStack(spacing: 12) {
      if !d.sidebar { PanelButton().padding(.leading, Look.lights) }
      if !plain {
        if d.panel != nil || !d.route.isEmpty {
          Button {
            d.back()
          } label: {
            Image(systemName: "chevron.left").frame(width: 32, height: 32).contentShape(Rectangle())
          }.accessibilityLabel("Back").help("Back (Esc)")
        }
        if let a = d.selected, d.panel == nil {
          if d.renaming == Renaming(id: a.id, inSide: false) { NameField(a: a).frame(maxWidth: 320) }
          else { Text(a.title).lineLimit(1) }
          if d.dialLook { Text(a.project).foregroundStyle(Theme.dim).lineLimit(1) }
          ChatMenu(a: a).id(a.id)
        } else {
          Text(d.panel == .browser ? "Browser" : d.panel == .memory ? d.bot : d.panel == .accounts ? "Health and limits" : d.panel != nil ? "Crew" : d.roomTitle ?? "Project")
          if d.panel == nil, let round = d.roomRound { Text(round).foregroundStyle(Theme.dim).lineLimit(1) }
        }
        if d.demo { Text("Demo").font(.ui(size: 11)).foregroundStyle(Theme.dim) }
      }
      Spacer()
      // With the side panel open everything is in there, by name.
      let side = (d.dialLook && d.sidebar) || (d.panel == nil && (d.sidebar || d.roomRoute != nil)) || d.panel == .memory || d.panel == .accounts
      if d.panel == nil, let room = d.roomRoute, room != "new" { RoomControls(session: RoomsModel.shared.session(room)) }
      if !side && !plain {
      Button {
        d.panel = .jump
      } label: {
        Label("⌘K", systemImage: "magnifyingglass").chip()
      }.accessibilityLabel("Jump anywhere")
      Button {
        d.open("chief")
      } label: {
        HStack(spacing: 7) {
          Text(d.bot).font(.ui(size: 14, weight: .medium))
        }
      }.disabled(d.chief == nil).help(d.bot + " (⌘J)")
      }
      if d.selected?.isChief == true && d.panel == nil && !d.dialLook {
        Button { d.panel = .memory } label: { Label("What \(d.bot) knows", systemImage: "book.closed").foregroundStyle(Theme.dim).fixedSize() }
          .help("Read, correct or forget what \(d.bot) has learned")
      }
      // The corner button lies over the window, so it is in the same place open or closed.
      if d.hasPanel && plain { Color.clear.frame(width: 28, height: 1) }
      // A chat's own actions sit beside its name; the rest is in the Crew menu.
      if !plain && (d.panel != nil || d.selected == nil) {
      Menu {
        if d.panel == nil, let id = d.roomRoute, id != "new", let room = RoomsModel.shared.session(id).room, !room.state.ended, room.state != .finishing {
          Button("We are done") { d.finishRoom(RoomsModel.shared.session(id)) }
          Divider()
        }
        if d.demo || LocalCrew.available { Button("Connect iPhone…") { d.panel = .phone }; Divider() }
        if d.selected?.isChief == true { Button("What \(d.bot) knows") { d.panel = .memory } }
        Button("Accounts") { d.inspector = nil; d.panel = .accounts }
        Button("Health and limits") { d.panel = .stats }
        Button(d.cli ? "Use the clean look" : "Use the CLI look") { d.cli.toggle() }
        if !d.cli { Button(d.dial ? "Use the grey look" : "Use charcoal and cream") { d.dial.toggle() } }
        if !d.demo && !LocalCrew.available {
          Divider()
          Button("Forget pairing") {
            d.ask("Forget this pairing and quit Crew?") {
              PairingStore.clear()
              NSApp.terminate(nil)
            }
          }.disabled(d.busy)
        }
      } label: {
        Image(systemName: "ellipsis")
      }.menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).foregroundStyle(Theme.dim).fixedSize()
      }
      if d.hasPanel && !plain { Color.clear.frame(width: activityButton ? 96 : (d.selected == nil ? 28 : 62), height: 1) }
    }.frame(height: 24).font(.ui(size: 13)).padding(.horizontal, 16).padding(.top, Look.bar).frame(height: 38, alignment: .top)
  }
}
struct PairForm: View {
  @Environment(Desk.self) var d
  @State var link = ""
  @State var other = false
  var body: some View {
    VStack(spacing: 22) {
      Bot(size: 86, pose: d.starting ? .thinking : .idle)
      Text(d.starting ? "Starting Crew…" : "Connect to Crew").font(.ui(size: 32, weight: .bold, design: .rounded))
      if d.starting { ProgressView().controlSize(.small) }
      else {
        if LocalCrew.available { Button("Try again on this Mac") { Task { await d.connectHere() } }.chip() }
        if other || !LocalCrew.available {
          SecureField("crew:// link from the other computer", text: $link).textFieldStyle(.plain).padding().card().onSubmit { pair() }
          Button("Connect") { pair() }.chip().disabled(link.isEmpty)
        } else { Button("Use another computer instead") { other = true }.foregroundStyle(Theme.dim) }
      }
    }.frame(width: 420)
  }
  func pair() {
    if !d.demo { d.pair(link) }
    link = ""
  }
}
struct Jump: View {
  @Environment(Desk.self) var d
  func jump(_ p: CrewProject) {
    d.folded.remove(p.id)
    d.fresh(p)
  }
  @State var q = ""
  @FocusState var focused: Bool
  var body: some View {
    let projects = d.folders.filter { q.isEmpty || $0.name.localizedCaseInsensitiveContains(q) }
    let hits = d.state.agents.filter { $0.archived != true }.filter {
      q.isEmpty
        || [$0.isChief ? d.bot : $0.title, $0.project, $0.tool].joined(separator: " ").localizedCaseInsensitiveContains(
          q)
    }
    TextField("Find a chat, project or tool", text: $q).textFieldStyle(.plain).padding().card()
      .focused($focused).onAppear { focused = true }.onSubmit {
        if let p = projects.first(where: {
          $0.name.localizedCaseInsensitiveCompare(q) == .orderedSame
        }) {
          jump(p)
        } else if let a = hits.first {
          d.open(a.id)
        } else if let p = projects.first {
          jump(p)
        }
      }
    HStack {
      Button("New chat") { d.fresh() }.chip()
      Button("Health & limits") { d.panel = .stats }.chip()
    }
    ForEach(projects) { p in
      Button {
        jump(p)
      } label: {
        Label(p.name, systemImage: "folder")
      }
    }
    Divider()
    ForEach(hits) { a in SessionRow(a: a, compact: true) }
    FoundInChats(q: q)
  }
}
/// The few sizes and greys everything shares.
enum Look {
  nonisolated(unsafe) static var dial = !UserDefaults.standard.bool(forKey: "grey") && !UserDefaults.standard.bool(forKey: "cli")
  static var page: Color { dial ? sheetPage : Color(white: 0.105) }
  static var sideFill: Color { dial ? sheetSide : Color(white: 0.075) }
  private static let sheetSide = Color(nsColor: NSColor(name: nil) { a in
    a.bestMatch(from: [.aqua, .darkAqua]) == .aqua ? NSColor(Dial.cream) : NSColor(Dial.side)
  })
  /// Charcoal, or cream on the sheet.
  private static let sheetPage = Color(nsColor: NSColor(name: nil) { a in
    a.bestMatch(from: [.aqua, .darkAqua]) == .aqua ? NSColor(Dial.cream) : NSColor(Dial.charcoal)
  })
  /// Like a browser: 80 to 130 %. Every font and main measure goes through `s`.
  nonisolated(unsafe) static var zoom: CGFloat = 1
  static let zooms: [CGFloat] = [0.8, 0.9, 1, 1.1, 1.2, 1.3]
  static func s(_ v: CGFloat) -> CGFloat { v * zoom }
  static var column: CGFloat { s(680) }
  /// The field reaches this much further than the text on each side; the text keeps `air` to the edges.
  static var field: CGFloat { column + 36 }
  static var air: CGFloat { s(40) }
  /// Chat text: 14 pt regular on a 21 pt line.
  static var chat: Font { .system(size: s(14)) }
  static var leading: CGFloat { s(4) }
  static var side: CGFloat { s(264) }
  static var row: CGFloat { s(30) }
  static var panel: CGFloat { s(340) }
  /// Room for the window's three buttons, and the line they sit on.
  static let lights: CGFloat = 62, bar: CGFloat = 3
}
struct PanelButton: View {
  @Environment(Desk.self) var d
  var body: some View {
    Button { d.sidebar.toggle() } label: { Image(systemName: "sidebar.left").font(.ui(size: 14)).foregroundStyle(Theme.dim).frame(width: 32, height: 32).contentShape(Rectangle()) }
      .help("Side panel (⌃⌘S)").accessibilityLabel("Side panel")
  }
}

/// The two buttons at the top right: the floating cards and the side panel.
struct CornerButtons: View {
  @Environment(Desk.self) private var d
  let activity: Bool

  var body: some View {
    if d.hasPanel {
      HStack(spacing: 4) {
        if d.selected != nil { corner("globe", "Browser", on: d.inspector == .browser, help: "Browser (⌘B)") { d.toggleBrowser() } // Crew Browser
          .overlay(alignment: .topTrailing) { if d.inspector != .browser && d.selected.map({ d.usedBrowser($0.id) }) == true { Circle().fill(Theme.orange).frame(width: 6, height: 6).offset(x: -3, y: 3).allowsHitTesting(false).accessibilityLabel("The agent is using the browser") } } }
        if activity, let chat = d.selected { cards(chat) }
        corner("sidebar.right", "Side panel", on: d.panelOpen, help: d.panelOpen ? "Close the side panel (Esc)" : "Open the side panel") { d.togglePanel() }
      }.padding(.trailing, 12).padding(.top, 8)
    }
  }
  private func cards(_ chat: Agent) -> some View {
    let on = d.cardsFit ? d.activityOpen && !d.panelOpen : d.cardsOver
    let over = Binding<Bool>(get: { d.cardsOver }, set: { d.cardsOver = $0 })
    return corner("list.bullet", "Activity", on: on, help: "Context, limits and this Mac") { d.cardsButton() }
      .popover(isPresented: over, arrowEdge: .bottom) {
        ActivityCards(a: chat).frame(height: 460).padding(.leading, 16).background(Look.page)
      }
  }
  private func corner(_ icon: String, _ name: String, on: Bool, help: String, _ go: @escaping () -> Void) -> some View {
    Button(action: go) {
      Image(systemName: icon).font(.system(size: Look.s(14))).foregroundStyle(on ? Theme.paper : Theme.dim)
        .frame(width: 30, height: 28).background(Theme.paper.opacity(on ? 0.1 : 0), in: RoundedRectangle(cornerRadius: 8)).contentShape(Rectangle())
    }.help(help).accessibilityLabel(name).accessibilityValue(on ? "On" : "Off")
  }
}
