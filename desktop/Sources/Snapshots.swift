import SwiftUI

@MainActor enum Snapshots {
  static let healthShots = ["health", "health-windows", "health-connect", "health-off"]
  /// Frames of one page from the moment it opens, at about twelve a second.
  static func film(_ name: String, into dir: URL, seconds: Double = 4) throws {
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let d = Desk(demo: true)
    switch name {
    case "today": d.seedDay()
    case "room": d.roomBoard = true; d.openRoom("demo1")
    default: throw CocoaError(.featureUnsupported)
    }
    let size = NSSize(width: 1220, height: 870)
    let view = NSHostingView(rootView: Root().environment(d).environment(\.windowSeen, true).frame(width: size.width, height: size.height))
    // Far off every screen, but on: SwiftUI only moves what a window shows.
    let window = NSWindow(contentRect: NSRect(origin: NSPoint(x: -20000, y: -20000), size: size), styleMask: .borderless, backing: .buffered, defer: false)
    window.appearance = NSAppearance(named: .darkAqua)
    window.contentView = view
    window.orderFrontRegardless()
    let from = Date()
    var frame = 0
    while Date().timeIntervalSince(from) < seconds {
      RunLoop.current.run(until: from.addingTimeInterval(Double(frame) / 12))
      guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width), pixelsHigh: Int(size.height), bitsPerSample: 8, samplesPerPixel: 4,
                                       hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { break }
      let at = Int(Date().timeIntervalSince(from) * 1000)
      view.cacheDisplay(in: view.bounds, to: rep)
      // The name is the moment in milliseconds, so the film keeps its true speed.
      try rep.representation(using: .jpeg, properties: [.compressionFactor: 0.92])?.write(to: dir.appendingPathComponent(String(format: "%06d.jpg", at)))
      frame += 1
    }
    window.orderOut(nil)
  }
  /// Pages for what is new, each with example content; all but the small photo at 1470x830.
  static let newShots = ["welcome", "slash-list", "mention-list", "request-short", "request-long", "request-questions", "request-plan", "queue", "steer",
    "limit-line", "changes-commit", "commit", "undo", "find", "cards-line", "cards-normal", "cards-big", "photo", "photo-small", "bypass", "accounts-move", "pair-waiting", "pair-found", "pair-done", "android-card", "android-building", "share-sheet", "share-done"]
    + SettingsPage.allCases.map { "settings-" + $0.rawValue }.filter { !["settings-usage", "settings-profile"].contains($0) }
  static let commands = [("review", "Look over the changes"), ("compact", "Make room in the chat"), ("init", "Write the project notes"), ("ship", "Commit and open a request")]
    .map { SlashCommand(name: $0.0, about: $0.1, hint: nil, source: "project") }
  static let files = [("Reader/Photos.swift", "file"), ("Reader", "folder"), ("Reader/StoryView.swift", "file"), ("Art/Cover.png", "file"), ("Reading notes.txt", "file")]
    .map { MentionFile(path: $0.0, kind: $0.1) }

  private static func photo() -> Data {
    let size = NSSize(width: 1600, height: 1000)
    let image = NSImage(size: size, flipped: false) { rect in
      NSGradient(colors: [.systemTeal, .systemIndigo])?.draw(in: rect, angle: 35)
      NSColor.white.withAlphaComponent(0.85).setFill()
      NSBezierPath(ovalIn: NSRect(x: 620, y: 320, width: 360, height: 360)).fill()
      return true
    }
    return image.tiffRepresentation.flatMap { NSBitmapImageRep(data: $0)?.representation(using: .png, properties: [:]) } ?? Data()
  }

  private static func request(_ d: Desk, _ title: String, _ detail: String, questions: [Question]? = nil, plan: Bool? = nil) {
    d.open("0")
    d.state.approvals = [Approval(id: "shot", agentId: "0", project: "Fieldnotes", title: title, detail: detail, note: nil, truncated: false, at: 0, questions: questions, plan: plan)]
  }

  private static func setUp(_ name: String, _ d: Desk) {
    let file = Attachment(name: "Reader.png", data: photo())
    switch name {
    case "slash-list": d.open("0"); d.drafts["0"] = "/"
    case "mention-list": d.open("0"); d.drafts["0"] = "Look at @"
    case "request-short": request(d, "Run a command", "swift test --filter Photos")
    case "request-long": request(d, "Run a command", (1...18).map { "cp stories/\($0).json backup/\($0).json" }.joined(separator: "\n"))
    case "request-questions":
      request(d, "It has a question", "", questions: [
        Question(question: "Where should the photos be kept?", header: nil, multiSelect: false, options: [Choice(label: "In the app", description: "Works offline"), Choice(label: "In the cloud", description: nil)]),
        Question(question: "What comes first?", header: nil, multiSelect: true, options: [Choice(label: "Saving", description: nil), Choice(label: "Sharing", description: nil)])])
    case "request-plan": request(d, "Approve the plan", "# Keep photos offline\n1. Save each photo next to its story.\n2. Read them back without a network.\n3. Show a plain line when one is missing.\n4. Test in airplane mode.\n5. Clean up old copies.\n6. Write it down.\n7. Done.", plan: true)
    case "queue":
      d.open("0")
      d.chats["0"]?.queued = [QueuedMessage(id: "q1", text: "Then make the cover bigger.", at: 0, files: 1, localFiles: [file]),
                             QueuedMessage(id: "q2", text: "And check it in the dark.", at: 0)]
    case "steer": d.open("0"); d.keys.say("Put into the running answer.", in: "0")
    case "limit-line": d.state.agents[0].state = .idle; d.open("0")
    case "changes-commit": d.open("0"); d.inspector = Inspector(rawValue: "changes")
    case "find": d.open("0"); ChatFind.shared.open("0", word: "photo")
    case "cards-line", "cards-normal", "cards-big":
      d.open("0")
      d.activityOpen = true
      d.state.agents[0].context = ContextUse(used: 531_000, max: 1_000_000)
      for card in ChatCard.allCases { d.cardLayout.set(card, CardSize(rawValue: String(name.dropFirst(6))) ?? .normal) }
    case "photo", "photo-small": d.open("0"); d.pictures = .local([file], index: 0, chat: "0")
    case "bypass": d.open("0"); d.ask("Bypass permissions?\nThis tool can run commands and change files without asking again.") {}
    case "accounts-move": d.settings = .accounts
    case "android-card", "android-building": d.settings = .devices
    case "share-sheet", "share-done": d.sharing = ShareTarget(android: true)
    case "pair-waiting", "pair-found", "pair-done": d.panel = .phone
    case "welcome": d.showingWelcome = true
    case "settings-accounts":
      d.logins = AccountsPage.sample.accounts + ["Studio", "Side work"].enumerated().map { i, label in
        LoginAccount(id: "extra\(i)", tool: "codex", label: label, name: label, state: "ok", signedIn: true, color: "blue",
                     windows: [.init(name: "5h", used: Double(20 + i * 30)), .init(name: "week", used: Double(45 + i * 20))])
      }
      d.settings = .accounts
    default:
      if name.hasPrefix("settings-"), let page = SettingsPage(rawValue: String(name.dropFirst(9))) {
        if page == .skills { d.hasSkills = true }
        d.settings = page
      }
    }
  }

  static func write(_ dir: URL, healthOnly: Bool = false, only: [String]? = nil) throws {
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let others = [
      "start", "start-model", "wide", "phone", "changes", "tasks", "artifacts", "terminal", "browser", "page", "image", "text",
      "effort", "model", "permissions", "attachments", "listening", "thinking", "reading", "replying", "alfred",
      "folded", "hidden", "narrow-chat", "narrow-panel", "home", "project", "session", "clawd", "jump", "limits", "settings", "pair",
      "cli-home", "cli-session", "open-on-mac", "diff", "request", "compact",
      "project-page", "working-now", "memory", "room", "rooms", "room-open", "zoomed", "chat-hover", "archived", "settings-usage", "settings-profile", "side-widget", "project-hover", "alfred-sheet", "room-setup", "room-board", "room-resting", "plan-ready", "plan-running", "plan-node", "accounts", "dial-alfred", "dial-files", "dial-all-files", "today",
    ]
    var names = healthShots + (healthOnly ? [] : others + newShots)
    if let only {
      let unknown = only.filter { !names.contains($0) }
      guard unknown.isEmpty else {
        print("Unknown pages: \(unknown.joined(separator: ", ")). There are: \(names.joined(separator: ", "))")
        throw CocoaError(.featureUnsupported)
      }
      names = only
    }
    for name in names {
      try autoreleasepool {
        let d = Desk(demo: true)
        // The dial pictures show the new look; the others keep showing what they always did.
        d.dial = true
        if name.hasPrefix("grey") { d.dial = false }
        d.cli = name.hasPrefix("cli") || name == "clawd"
        d.snapshot = name
        if let panel = Inspector(rawValue:name) { d.open("0"); d.inspector = panel }
        switch name {
        case _ where newShots.contains(name): setUp(name, d)
        case "health", "health-windows", "health-connect", "health-off":
          d.settings = .mac
          d.healthDevice = name == "health" ? .mac : .windows
          if name == "health-connect" || name == "health-off" {
            d.hosts.removeAll { $0.device == .windows }
            if name == "health-connect" { d.lastWindows = nil }
            else { d.lastWindows?.at = Date.now.addingTimeInterval(-7200).timeIntervalSince1970 * 1000 }
          }
          if name == "health" {
            d.lastWindows = nil
            d.hosts.removeAll { $0.device == .windows }
            d.hosts[0].stuck = nil
            d.hosts[0].diskFree = 3.9e9
          }
        case "diff":
          d.open("0")
          d.expandedTool = "4"
        case "request": d.expandedRequest = "ask"
        case "project-page", "working-now":
          d.state.agents[3].state = .done
          d.state.agents[1].model = "claude-opus-5-6"
          d.lines = ["0": LineCount(Changes(files: [.init(path: "Library.swift", status: "modified", added: 12, removed: 3)]))!]
          d.clock.update(from: d.state.agents.map { var a = $0; a.state = .idle; return a }, to: d.state.agents, now: .now.addingTimeInterval(-540))
          if name == "working-now" { d.seedDay() }
          d.openThreads(name == "working-now" ? "" : "Fieldnotes")
        case "room": d.openRoom("demo1")
        case "room-board": d.roomBoard = true; d.openRoom("demo1")
        case "zoomed": d.zoom = 1.3; d.open("0")
        case "settings-usage": d.open("0"); d.logins = AccountsPage.sample.accounts; d.settings = .usage
        case "settings-profile": d.settings = .profile
        case "side-widget":
          d.open("0")
          d.activityOpen = true
          d.state.machines = [.init(name: "MacBook", connected: true), .init(name: "Studio", connected: false)]
          d.state.agents[2].machine = "Cloud"
          d.state.agents[3].machine = "Studio"
        case "chat-hover": d.open("0")
        case "archived": d.state.agents[3].archived = true; d.openThreads("Fieldnotes")
        case "rooms": d.seedRooms(); d.openRooms()
        case "room-open": d.roomBoard = true; d.openRoom("demo1")
        case "project-hover": d.dialOpen = ["Fieldnotes"]
        case "alfred-sheet": d.seedDay(); d.sheetOpen = true; d.open("chief")
        case "room-setup": d.openRoom("new")
        case "room-resting": d.openRoom("demo2")
        case "plan-ready":
          d.roomView = "plan"
          d.planDrawerNode = nil
          d.openRoom("demo3")
        case "plan-running":
          d.roomView = "plan"
          d.planDrawerNode = nil
          d.openRoom("demo3")
          RoomsModel.shared.session("demo3").setDemoPlan(RoomDemo.planRunning, state: .running, round: 2)
        case "plan-node":
          d.roomView = "plan"
          d.planDrawerNode = "service-merge"
          d.openRoom("demo3")
          RoomsModel.shared.session("demo3").setDemoPlan(RoomDemo.planRunning, state: .running, round: 2)
        case "today": d.seedDay()
        case "dial-alfred": d.seedDay(); d.open("chief")
        case "dial-files":
          d.seedDay()
          d.dialOpen = ["Fieldnotes"]
          d.projectFiles["Fieldnotes"] = SideFile.merge([("0", Desk.sampleChanges.files)])
          d.open("0")
          d.sheetFile = d.projectFiles["Fieldnotes"]?.first
        case "dial-all-files": d.open("0"); d.browsing = d.projects.first { $0.name == "Fieldnotes" }
        case "accounts": d.panel = .accounts
        case "memory": d.open("chief"); d.panel = .memory
        case "project": d.expanded.insert("Fieldnotes")
        case "session", "cli-session", "limits", "settings", "open-on-mac":
          d.open("0")
          if name == "limits" { d.panel = .stats }
          if name == "settings" { d.panel = .settings(d.state.agents[0]) }
          if name == "open-on-mac" {
            d.state.agents[0].openOnMac = true
            d.state.agents[0].canStop = false
          }
        case "clawd","alfred","listening","thinking","reading","replying":
          d.open("chief")
          if name == "listening" { d.drafts["chief"] = "What changed in Fieldnotes" }
        case "page","image","text": d.open("0"); d.inspector = .artifacts
        case "effort","model","permissions","folded","hidden","narrow-chat","narrow-panel","attachments":
          d.open("0")
          if name == "folded" { d.folded.insert("Fieldnotes") }
          if name == "hidden" { d.sidebar = false }
          if name == "narrow-panel" { d.inspector = .tasks }
          if name == "attachments" { d.files["0"] = ["Notebook.jpg","Reading notes.txt"].map { Attachment(name:$0,data:Data([1])) } }
        case "jump": d.panel = .jump
        case "wide": d.open("0")
        case "phone": d.panel = .phone
        case "pair": d.panel = .pairing
        default: break
        }
        let drawn = healthShots.contains(name) || ["start", "project-hover", "alfred", "alfred-sheet", "rooms", "room", "room-open", "working-now", "changes", "session", "zoomed", "chat-hover", "archived", "settings-usage", "settings-profile", "side-widget"].contains(name)
        let size = name.hasPrefix("plan-") ? NSSize(width: 1440, height: 900) : name == "photo-small" ? NSSize(width: 900, height: 600) : drawn || newShots.contains(name) ? NSSize(width: 1470, height: 830) : NSSize(
          width: name.hasPrefix("health-") ? 1136 : name == "room-board" ? 920 : name == "today" ? 1220 : name.hasPrefix("dial") ? 1220 : name == "compact" || name.hasPrefix("narrow") ? 680 : name.hasPrefix("start") || name.hasPrefix("room") || name == "wide" || d.inspector != nil ? 1220 : 960,
          height: name == "project" ? 1010 : name == "compact" ? 570 : 870)
        // Popovers are windows of their own, so their insides are drawn alone.
        let alone: AnyView? = name.hasPrefix("share-") ? AnyView(ShareSheet(target: ShareTarget(android: true))) : name == "commit" ? AnyView(CommitForm(agent: "0") {})
          : name == "undo" ? AnyView(UndoTurn(m: ChatMessage(id: "u", role: .you, text: "Save the photos too"), agent: "0", near: false)) : nil
        let root = alone.map { AnyView($0.background(Theme.raised).frame(width: size.width, height: size.height).background(Look.page)) } ?? AnyView(Root())
        let view = NSHostingView(
          rootView: root.environment(d).environment(\.windowSeen, true).frame(width: size.width, height: size.height)
            .transaction { $0.animation = nil; $0.disablesAnimations = true })
        let window = NSWindow(
          contentRect: NSRect(origin: NSPoint(x: -20000, y: -20000), size: size), styleMask: .borderless,
          backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: .darkAqua)
        window.contentView = view
        // A question is a sheet, and only a window that is on can have one.
        if name == "bypass" { window.orderFrontRegardless() }
        // Until two looks in a row are the same; moving things stop at the limit.
        var data = Data(), shown: NSView = view
        let until = Date().addingTimeInterval(name == "page" ? 1.8 : 0.8)
        repeat {
          view.layoutSubtreeIfNeeded()
          RunLoop.current.run(until: Date().addingTimeInterval(0.12))
          shown = window.attachedSheet?.contentView ?? view
          guard let rep = shown.bitmapImageRepForCachingDisplay(in: shown.bounds) else { throw CocoaError(.fileWriteUnknown) }
          shown.cacheDisplay(in: shown.bounds, to: rep)
          guard let next = rep.representation(using: .png, properties: [:]) else { throw CocoaError(.fileWriteUnknown) }
          let same = next == data
          data = next
          if same && name != "page" { break }
        } while Date() < until
        if name == "bypass" && shown === view { print("bypass: no question sheet appeared") }
        try data.write(to: dir.appendingPathComponent(name + ".png"))
        window.orderOut(nil)
        window.contentView = nil
        ChatFind.shared.close()
        Look.zoom = 1
      }
    }
  }
}
