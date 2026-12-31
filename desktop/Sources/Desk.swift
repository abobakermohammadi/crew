import SwiftUI

enum Panel: Equatable {
  case jump, stats, browser // Crew Browser
  case settings(Agent)
  case pairing, phone, memory, accounts
}

@MainActor @Observable final class Desk {
  let demo: Bool
  var client: GatewayClient?
  var state = CrewState.empty
  var projects = [CrewProject]()
  var hosts = [MachineHealth]()
  /// The last ten minutes of each machine, from the readings that came anyway.
  var history = [String: [HealthSample]]()
  var lastWindows: MachineHealth?
  var healthDevice = HealthDevice.mac
  var finished = FinishedChats()
  var clock = WorkClock()
  /// Charcoal and cream. Off: the grey look, kept as a fallback.
  var dial = !UserDefaults.standard.bool(forKey: "grey") { didSet { Look.dial = dial && !cli; if !demo { UserDefaults.standard.set(!dial, forKey: "grey") } } }
  var dialLook: Bool { dial && !cli }
  var dialOpen = Set(UserDefaults.standard.stringArray(forKey: "openFolders") ?? []) {
    didSet { if !demo { UserDefaults.standard.set(dialOpen.sorted(), forKey: "openFolders") } }
  }
  /// The folder of the chat on screen opens by itself.
  func unfold(_ id: String?) {
    guard let a = state.agents.first(where: { $0.id == id }), !a.isChief else { return }
    if let p = folders.first(where: { sessions($0).contains { $0.id == a.id } }) { dialOpen.insert(p.id) }
  }
  var projectFiles = [String: [SideFile]]()
  /// A file open on the cream sheet.
  var sheetFile: SideFile?
  /// The project whose files are open on the sheet, and whether this server can list them at all.
  var browsing: CrewProject?
  var filesMissing = false
  /// Start times the Mac reported for what runs now, and what was shown today.
  var liveStarts = [String: Date]()
  var feed = [FeedItem]()
  /// Only the owner opens or closes these, and they stay the way they were left.
  /// The living board in the middle; off is the chat in the middle, as before.
  var roomLive = true { didSet { store?.set(roomLive, forKey: "roomLive") } }
  /// The chat beside the living board, until the owner closes it.
  var roomChat = true { didSet { store?.set(roomChat, forKey: "roomChat") } }
  /// What a room has at the right: the chat beside the living board, else the board.
  var roomPanel: Bool {
    get { dialLook && roomLive ? roomChat : roomBoard }
    set { if dialLook && roomLive { roomChat = newValue } else { roomBoard = newValue } }
  }
  /// Whose messages show beside the living board.
  var roomPick: String?
  var roomBoard = false { didSet { store?.set(roomBoard, forKey: "roomBoard") } }
  /// "plan" or "board" for rooms that have a plan; remembered across launches.
  var roomView = "plan" { didSet { store?.set(roomView, forKey: "roomView") } }
  /// Optional node pre-opened in the plan detail drawer (used by snapshots).
  var planDrawerNode: String?
  func hasPlan(_ id: String?) -> Bool {
    guard let id, id != "new" else { return false }
    return RoomsModel.shared.session(id).room?.plan != nil
  }
  var showingPlan: Bool { hasPlan(roomRoute) && roomView == "plan" }
  var sheetOpen = false { didSet { store?.set(sheetOpen, forKey: "sheetOpen") } }
  @ObservationIgnored let store: UserDefaults?
  /// How each project's chats are ordered in the side panel.
  var folderSort = [String: FolderSort]()
  /// "We are done" with cards still open: the sheet that asks what happens to them.
  var roomClosing = false
  /// Why the last send of a chat did not go. Shown beside its draft.
  var revealChat: String?
  var lines = [String: LineCount]()
  var alfredPose: AlfredState?
  var alfredHome: AlfredHome = .inside { didSet { store?.set(alfredHome.rawValue, forKey: "alfredHome") } }
  var alfredHiddenUntil = Date.distantPast { didSet { store?.set(alfredHiddenUntil, forKey: "alfredHiddenUntil") } }
  var alfredOnScreen = true { didSet { store?.set(alfredOnScreen, forKey: "alfredOnScreen") } }
  var alfredCorner = "br" { didSet { store?.set(alfredCorner, forKey: "alfredCorner") } }
  var alfredBubble: AlfredReaction?
  var alfredFloatingOpen = false
  @ObservationIgnored var alfredReactions = AlfredReactionQueue()
  @ObservationIgnored var alfredBubbleTimer: Task<Void, Never>?
  var liveHosts: [MachineHealth] {
    guard connection.isEmpty else { return [] }
    return hosts.filter { host in
      host.device == .mac || !state.machines.contains { $0.name == host.name && !$0.connected }
    }
  }
  func canClose(_ name: String, _ id: String) -> Bool {
    liveHosts.contains { $0.name == name && $0.containsProcess(id) }
  }
  func recordHealth(_ machines: [MachineHealth]) {
    hosts = machines
    for h in machines {
      history[h.name] = HealthWords.keep(history[h.name] ?? [], .init(at: .now, heat: h.heat, cpu: h.cpu, memory: h.memoryPercent))
    }
    guard let pc = machines.first(where: { $0.device == .windows }) else { return }
    lastWindows = pc
    if !demo, let client {
      // Persist gauges only, never process names or handles.
      UserDefaults.standard.set(try? JSONEncoder().encode(pc.summary), forKey: "lastPC." + client.pairing.name)
    }
  }
  var accountList = AccountList(accounts: [])
  /// Every account by tool, as last read for the choice of a new chat.
  var logins = [LoginAccount]()
  /// Kept between starts, so the lines aren't empty while the first reading is on its way.
  var limits = UserDefaults.standard.data(forKey: "limits").flatMap { try? JSONDecoder().decode([ToolLimit].self, from: $0) } ?? [] {
    didSet { if !demo, limits != oldValue { UserDefaults.standard.set(try? JSONEncoder().encode(limits), forKey: "limits") } }
  }
  var jumpTarget: String?
  var expandedTool: String?
  var expandedRequest: String?
  var shelf = RequestShelf()
  var draftLines = [String: DraftLine]()
  func draftText(_ id: String) -> String {
    let text = drafts[id] ?? ""
    guard let line = draftLines[id] else { return text }
    return [text, line.reference].filter { !$0.isEmpty }.joined(separator: "\n\n")
  }
  var sidebar = true { didSet { store?.set(!sidebar, forKey: "sidebarClosed") } }
  var folded = Set<String>()
  var browserMine = false // Crew Browser
  var inspector: Inspector?
  var lastInspector = Inspector.changes
  /// One shell per chat; it keeps running while you look at another tab.
  @ObservationIgnored private var shells = [String: Shell]()
  func shell(_ id: String) -> Shell {
    if let old = shells[id] { return old }
    let new = Shell()
    shells[id] = new
    return new
  }
  var snapshot = ""
  var usage = [String: UsageStats]()
  var usageRange = "all"
  var todos = [String: [TodoItem]]()
  var newProject: String? = UserDefaults.standard.string(forKey: "newProject") {
    didSet { if !demo { UserDefaults.standard.set(newProject, forKey: "newProject") } }
  }
  /// Counts up when an empty chat is asked for, so the field takes the cursor.
  var freshCount = 0
  var moreProjects = false
  var files = [String: [Attachment]]()
  var modes = [String: String]() { didSet { store?.set(modes, forKey: "chatModes") } }
  /// The floating cards beside a chat: they never open by themselves.
  var activityOpen = false { didSet { store?.set(activityOpen, forKey: "activityOpen") } }
  var hiddenCards = Set<String>() { didSet { store?.set(hiddenCards.sorted(), forKey: "hiddenCards") } }
  var pictures: PictureShow?
  var renaming: Renaming?
  /// Chats kept at the top of their project.
  var pinned = Set<String>() { didSet { store?.set(pinned.sorted(), forKey: "pinned") } }
  /// Counts up when words are put into a chat's field, so it takes the cursor.
  var focusField = 0
  /// The chat a fork is being made of, and whether this server has plugins at all.
  var forking: String?
  var hasPlugins = false
  var hasSkills = false
  var isRepoOwner = false
  var updateStatus: UpdateStatus?
  var toolUpdateStatus: ToolUpdateStatus?
  var toolUpdateWaiting: String?
  var toolManualCommand: String?
  var toolModelRefresh = 0
  var updatePrompt: String?
  /// Whether the page has room for the cards beside the chat, and whether they are shown over the button.
  var cardsFit = true
  var cardsOver = false
  func cardsButton() {
    if panelOpen {
      closePanel()
      if !activityOpen { toggleActivity() }
    } else if !cardsFit { cardsOver.toggle() }
    else { toggleActivity() }
  }
  /// Everything said and not yet in a transcript.
  let outgoing = Outgoing()
  /// Real chat id -> the provisional one its page began with.
  var origins = [String: String]()
  /// Chats that have taken words before: while one answers it cannot, but what is said waits its turn.
  @ObservationIgnored var takers = Set<String>()
  @ObservationIgnored var justSent: (chat: String, words: String, at: Date)?
  /// Another account with room, by the message that could not start.
  var offers = [UUID: CrewError.Better]()
  var spaces = [String: SpaceParts]()
  var zoom: CGFloat = 1 {
    didSet {
      Look.zoom = zoom
      store?.set(Double(zoom), forKey: "zoom")
    }
  }
  /// A step bigger or smaller; 0 is back to normal.
  func zoom(by step: Int) {
    let at = Look.zooms.firstIndex { abs($0 - zoom) < 0.01 } ?? 2
    zoom = step == 0 ? 1 : Look.zooms[max(0, min(Look.zooms.count - 1, at + step))]
  }
  func toggleActivity() {
    // The side panel lies where the cards are: asking for them puts it away.
    if panelOpen { togglePanel(); activityOpen = true } else { activityOpen.toggle() }
    // Asked for again: everything that was put away comes back.
    if activityOpen { hiddenCards = [] }
  }
  var directories = [String: URL]()
  var route = [String]() {
    didSet {
      if route.last != oldValue.last {
        alfredFloatingOpen = false
        inspector = nil
        if let id = route.last { finished.read(id) }
        unfold(route.last)
        sheetFile = nil
        browsing = nil
      }
    }
  }
  var panel: Panel? {
    // What used to be a page of its own opens in the Settings window.
    didSet { if let page = SettingsPage.of(panel) { panel = nil; settings = page } }
  }
  var settings: SettingsPage?
  /// The "Share to my GitHub" sheet.
  var sharing: ShareTarget?
  /// The "Send it to Crew" sheet.
  var sending: SendCrewTarget?
  var welcome: WelcomePayload?
  var showingWelcome = false
  var welcomeReplay = false
  var showQuietTour = false
  var profileName = "" { didSet { store?.set(profileName, forKey: "profileName") } }
  var profilePicture: Data? { didSet { store?.set(profilePicture, forKey: "profilePicture") } }
  var expanded = Set<String>()
  var all = Set<String>()
  var drafts = [String: String]() { didSet { draftFile?.keep(drafts) } }
  @ObservationIgnored var draftFile: DraftFile?
  let keys = KeyState()
  let notices = Notices()
  let cardLayout = CardLayout()
  var chats = [String: Chat]()
  @ObservationIgnored private var recentChats = [String]()
  @ObservationIgnored private var metricsPairing: Pairing?

  // Bound inactive transcripts independently of drafts and attachments.
  func cache(_ chat: Chat, for id: String) {
    recentChats.removeAll { $0 == id }
    recentChats.append(id)
    chats[id] = chat
    while recentChats.count > 4 { chats[recentChats.removeFirst()] = nil }
  }
  var locked = Set<String>()
  var busy = false
  var error = ""
  var connection = ""
  var chatError = ""
  var progress = ""
  var cli = false { didSet { Look.dial = dial && !cli; if !demo { UserDefaults.standard.set(cli, forKey: "cli") } } }
  var pending: String?
  var confirm: (() -> Void)?
  nonisolated static func named(_ agent: Agent) -> Agent {
    var a = agent
    if !a.isChief { a.title = ShortName.of(a.title) }
    return a
  }
  /// Something waits for a yes or an answer.
  var needsOwner: Bool { !shelf.visible(state.approvals).isEmpty || state.agents.contains { $0.state == .waiting } }
  /// The permission picked last time for this tool. "Bypass permissions" is never picked for you.
  func rememberMode(_ mode: String, for harness: String) {
    store?.set(mode == "full" ? nil : mode, forKey: "mode." + harness)
  }
  func rememberedMode(for harness: String, among modes: [HarnessMode]) -> String? {
    let last = store?.string(forKey: "mode." + harness) ?? "ask"
    return modes.contains { $0.id == last && $0.id != "full" } ? last : nil
  }
  var selected: Agent? {
    route.last.flatMap { id in state.agents.first { $0.id == id } ?? placeholder(id) }
  }
  var chief: Agent? { state.agents.first { $0.isChief } }
  func open(_ id: String) {
    panel = nil
    if id != route.last { route.append(id) }
  }
  func back() { if showingWelcome { finishWelcome(skip: true) } else if settings != nil { settings = nil } else if renaming != nil { renaming = nil } else if pictures != nil { pictures = nil } else if panel != nil { panel = nil } else if panelOpen && !chatBesideBoard { closePanel() } else if !route.isEmpty { route.removeLast() } }
  private var boardRoom: Bool { roomRoute.map { $0 != "new" } ?? false }
  /// The room's chat belongs to the living board, so Back leaves the room and does not close it first.
  private var chatBesideBoard: Bool { boardRoom && dialLook && roomLive && sheetFile == nil && browsing == nil && inspector == nil }
  /// Something stands at the right of the page.
  var panelOpen: Bool {
    panel == nil && !showingPlan && (sheetFile != nil || browsing != nil || inspector != nil || (boardRoom && roomPanel) || (selected?.isChief == true && sheetOpen))
  }
  /// Whether this page has a panel to open at all.
  var hasPanel: Bool { panel == nil && !showingPlan && (panelOpen || selected != nil || boardRoom) }
  /// Only ever by the owner: the corner button, or Escape to close.
  func closePanel() {
    if sheetFile != nil || browsing != nil || inspector != nil {
      sheetFile = nil
      browsing = nil
      inspector = nil
    }
    else if boardRoom { roomPanel = false }
    if selected?.isChief == true { sheetOpen = false }
  }
  func togglePanel() {
    if panelOpen { closePanel() }
    else if boardRoom { roomPanel = true }
    else if selected?.isChief == true && dialLook { sheetOpen = true }
    else if selected != nil { inspector = lastInspector }
  }
  func ask(_ text: String, _ action: @escaping () -> Void) {
    confirm = action
    pending = text
  }
  init(demo: Bool, store: UserDefaults? = nil) {
    self.demo = demo
    let store = store ?? (demo ? nil : .standard)
    self.store = store
    if let store {
      sidebar = !store.bool(forKey: "sidebarClosed")
      sheetOpen = store.bool(forKey: "sheetOpen")
      roomBoard = store.bool(forKey: "roomBoard")
      roomChat = store.object(forKey: "roomChat") as? Bool ?? true
      roomLive = store.object(forKey: "roomLive") as? Bool ?? true
      roomView = store.string(forKey: "roomView") == "board" ? "board" : "plan"
      activityOpen = store.bool(forKey: "activityOpen")
      profileName = store.string(forKey: "profileName") ?? ""
      pinned = Set(store.stringArray(forKey: "pinned") ?? [])
      profilePicture = store.data(forKey: "profilePicture")
      hiddenCards = Set(store.stringArray(forKey: "hiddenCards") ?? [])
      alfredHome = store.string(forKey: "alfredHome").flatMap(AlfredHome.init(rawValue:)) ?? ((store.object(forKey: "alfredOnScreen") as? Bool == false) ? .nowhere : .inside)
      alfredHiddenUntil = store.object(forKey: "alfredHiddenUntil") as? Date ?? .distantPast
      alfredOnScreen = store.object(forKey: "alfredOnScreen") as? Bool ?? true
      alfredCorner = AlfredCorner.valid(store.string(forKey: "alfredCorner"))
      modes = store.dictionary(forKey: "chatModes") as? [String: String] ?? [:]
      let size = store.double(forKey: "zoom")
      if size >= 0.8 && size <= 1.3 {
        zoom = size
        Look.zoom = size
      }
    }
    // Only the real app keeps drafts on disk; demos and tests never touch the file.
    if store === UserDefaults.standard {
      let file = DraftFile()
      drafts = file.read()
      draftFile = file
    }
    notices.start(self)
    cardLayout.start(store)
    outgoing.route = self
    outgoing.became = { [weak self] in self?.took(over: $0, by: $1) }
    if demo {
      seed()
      dialOpen = ["Fieldnotes"]
    } else {
      cli = UserDefaults.standard.bool(forKey: "cli")
      // This Mac's own Crew comes first and needs no pairing. A saved link is for another computer.
      if LocalCrew.available { starting = true; Task { await connectHere() } }
      else if let p = PairingStore.load() {
        client = GatewayClient(pairing: p)
        connection = "Connecting…"
      }
    }
  }
  /// Looking for (or starting) Crew on this Mac.
  var starting = false
  func connectHere() async {
    starting = true
    error = ""
    defer { starting = false }
    do { client = try await LocalCrew.connect() } catch { self.error = error.localizedDescription }
  }
  func pair(_ link: String) {
    guard let p = Pairing(link: link) else {
      error = "Paste a valid Crew pairing link."
      return
    }
    do {
      try PairingStore.save(p)
      client = GatewayClient(pairing: p)
      connection = "Connecting…"
      error = ""
    } catch { self.error = error.localizedDescription }
  }
  func refresh() async {
    guard let client else { return }
    while !Task.isCancelled {
      do {
        let view = try await client.state(since: state.rev, wait: 15)
        try Task.checkCancellation()
        if !connection.isEmpty { connection = "" }
        if !view.rev.isEmpty && view.rev == state.rev {
          try await Task.sleep(for: .milliseconds(350))
          continue
        }
        shelf.retain(view.approvals)
        let reactions = AlfredReaction.changes(from: state, to: view)
        alfredReactions.add(reactions)
        notices.read(state.agents, view.agents.map(Desk.named), view.approvals, open: route.last)
        finished.update(from: state.agents, to: view.agents, open: route.last)
        clock.update(from: state.agents, to: view.agents)
        if !liveStarts.isEmpty {
          let active = Set(view.agents.filter { $0.state == .working }.map(\.id))
          liveStarts = liveStarts.filter { active.contains($0.key) }
        }
        var named = view
        named.agents = named.agents.map(Desk.named)
        state = named
        showAlfredReactionIfReady()
        outgoing.seen(state.agents)
        noteTakers()
        locked = locked.intersection(state.agents.filter { $0.openOnMac == true }.map(\.id))
      } catch {
        if Task.isCancelled { return }
        connection = error.localizedDescription + " Retrying…"
        client.recheckAddress()
        // The server on this Mac went away: bring it back.
        if client.pairing.urls.first?.host() == "127.0.0.1" { _ = try? await LocalCrew.connect() }
      }
      try? await Task.sleep(for: .milliseconds(connection.isEmpty ? 350 : 3000))
    }
  }
  func showAlfredReactionIfReady() {
    let typing = NSApp.keyWindow?.firstResponder is NSTextView || NSApp.keyWindow?.firstResponder is NSTextField
    let visibleApproval = pending != nil || settings != nil || pictures != nil || (selected.map { a in state.approvals.contains { $0.agentId == a.id || $0.id == a.approvalId } } ?? false)
    guard alfredHome == .inside && alfredOnScreen,
          let next = alfredReactions.take(now: Date(), typing: typing, quiet: alfredQuietToday, cardVisible: visibleApproval) else { return }
    alfredBubble = next
    alfredBubbleTimer?.cancel()
    alfredBubbleTimer = Task { [weak self] in
      try? await Task.sleep(for: .seconds(6))
      guard !Task.isCancelled else { return }
      self?.alfredBubble = nil
    }
  }
  var alfredQuietToday: Bool {
    store?.string(forKey: "alfredQuietDay") == Self.dayKey(.now)
  }
  func quietAlfredToday() {
    store?.set(Self.dayKey(.now), forKey: "alfredQuietDay")
    alfredReactions.quietToday()
    alfredBubble = nil
  }
  private static func dayKey(_ date: Date) -> String {
    let parts = Calendar.current.dateComponents([.year, .month, .day], from: date)
    return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
  }
  func metrics() async {
    guard let client else { return }
    if metricsPairing != client.pairing {
      metricsPairing = client.pairing
      hosts = []
      lastWindows = UserDefaults.standard.data(forKey: "lastPC." + client.pairing.name)
        .flatMap { try? JSONDecoder().decode(MachineHealth.self, from: $0) }
    }
    var tick = 0
    // The side panel's three lines can be old by a while; the open page can not.
    let every = settings == .mac ? 12 : 30
    while !Task.isCancelled {
      async let h: Health? = try? client.get("v1/health")
      let machines = await h?.machines
      guard !Task.isCancelled else { return }
      recordHealth(machines ?? [])
      if tick % (60 / every) == 0 {
        async let l: Limits? = try? client.get("v1/limits", timeout: 20)
        async let accounts: AccountList? = try? client.get("v1/accounts", timeout: 35)
        async let p = try? client.projects()
        // A reading that is briefly missing doesn't wipe the last one.
        let (limitList, accountResult, projectResult) = await (l, accounts, p)
        guard !Task.isCancelled else { return }
        if let new = limitList?.tools {
          let updated = new.map { t in t.windows.isEmpty ? limits.first { $0.id == t.id && !$0.windows.isEmpty } ?? t : t }
          let wasFull = limits.contains { $0.windows.contains { $0.used >= 100 } }
          let isFull = updated.contains { $0.windows.contains { $0.used >= 100 } }
          if wasFull && !isFull { alfredReactions.add([.init(chat: "", kind: .limit, text: "A limit is back.")]) }
          limits = updated
        }
        accountList = accountResult ?? AccountList(accounts: [], why: "Accounts unavailable.")
        if let list = projectResult { projects = list.projects.filter { Self.isProject($0.name) } }
      }
      tick += 1
      try? await Task.sleep(for: .seconds(every))
    }
  }
  func watch(_ id: String?) async {
    chatError = ""
    guard let client, let id, page == nil, roomRoute == nil, id != Desk.roomsRoute, !Outgoing.isProvisional(id) else { return }
    while !Task.isCancelled {
      do {
        let rev = chats[id]?.rev
        let chat = try await client.chat(
          agent: id, limit: 100, since: rev, wait: rev == nil ? 0 : 15)
        try Task.checkCancellation()
        if rev == nil || rev != chat.rev { cache(chat, for: id) }
        outgoing.arrived(id, userTexts: userTexts(id), queuedIDs: Set((chat.queued ?? []).map(\.id)))
        chatError = ""
      } catch {
        if Task.isCancelled { return }
        // A chat named this second may have no transcript yet.
        chatError = outgoing.starting(id) == nil ? error.localizedDescription : ""
      }
      try? await Task.sleep(for: .seconds(chatError.isEmpty && chats[id]?.rev != nil ? 0.4 : 3))
    }
  }
  func run(_ operation: @escaping (GatewayClient?) async throws -> Void) {
    guard !busy else { return }
    busy = true
    error = ""
    Task {
      defer {
        busy = false
        progress = ""
      }
      do { try await operation(client) } catch { self.error = error.localizedDescription }
    }
  }
  /// The field is empty at once and the words stand in the chat; sending goes on by itself.
  func send(_ a: Agent) {
    let raw = draftText(a.id)
    if WelcomeRule.isTourCommand(raw) {
      drafts[a.id] = ""
      draftLines[a.id] = nil
      files[a.id] = []
      openWelcomeTour()
      return
    }
    guard let current = state.agents.first(where: { $0.id == a.id }) ?? placeholder(a.id), current.canSend || current.state == .working,
      current.openOnMac != true, !locked.contains(a.id)
    else { return }
    let text = raw
    let items = files[a.id] ?? []
    guard !items.isEmpty || !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
    justSent = (a.id, drafts[a.id] ?? "", Date())
    drafts[a.id] = ""
    draftLines[a.id] = nil
    files[a.id] = []
    outgoing.send(text, files: items, to: a.id, seen: userTexts(a.id))
  }
  func follow(_ c: GatewayClient, _ job: String, newChat: Bool = false, reveal: Bool = false) async throws {
    var since = "0"
    for _ in 0..<120 {
      let result = try await c.job(id: job, since: since, wait: 10)
      progress = result.lines.last?.text ?? "Starting…"
      if result.state == "failed" { throw CrewError(message: result.error ?? progress) }
      if result.state == "done" {
        panel = nil
        if let id = result.agentId, !id.isEmpty {
          if reveal { revealChat = id }
          open(id)
        } else if newChat {
          throw CrewError(message: "No chat was returned. Check Projects before trying again.")
        }
        return
      }
      since = result.rev ?? String(result.lines.count)
      try await Task.sleep(for: .milliseconds(500))
    }
    throw CrewError(message: "Still waiting. Check Projects before starting again.")
  }
  /// Archived chats stay out of every list but their project's own "Archived".
  func sessions(_ p: CrewProject) -> [Agent] { allSessions(p).filter { $0.archived != true } }
  func allSessions(_ p: CrewProject) -> [Agent] {
    let ids = Set(p.places.flatMap { $0.sessions ?? [] })
    // Chats still starting stand here from the first second.
    let coming = outgoing.starting.filter { $0.new.projectName == p.name && !state.agents.map(\.id).contains($0.real ?? $0.id) }
      .compactMap { placeholder($0.id) }
    return coming + state.leads.filter { a in
      !a.isChief
        && (ids.contains(a.id)
          || (a.project == p.name
            && !projects.contains { other in
              other.id != p.id && other.places.contains { $0.sessions?.contains(a.id) == true }
            }))
    }
  }
  var folders: [CrewProject] {
    let names = Set(projects.map(\.name))
    let ids = Set(projects.flatMap { $0.places.flatMap { $0.sessions ?? [] } })
    return projects.filter { Self.isProject($0.name) }
      + state.projects.compactMap { group in
        guard Self.isProject(group.name), !names.contains(group.name),
          group.agents.contains(where: { !$0.isChief && $0.archived != true && !ids.contains($0.id) })
        else { return nil }
        return CrewProject(
          id: "local:" + group.name, name: group.name, remote: nil, places: [], at: nil)
      }
  }
  func checkWelcome() async {
    guard !demo, let client else { return }
    guard let loaded = try? await client.welcome(device: "mac") else { return }
    welcome = loaded
    if !loaded.name.isEmpty && profileName.isEmpty { profileName = loaded.name }
    if loaded.status == "welcome" {
      welcomeReplay = false
      showingWelcome = true
    } else if loaded.status == "existing" {
      showQuietTour = true
    }
  }

  func openWelcomeTour() {
    settings = nil
    panel = nil
    welcomeReplay = true
    showingWelcome = true
  }

  func finishWelcome(skip: Bool, prefill: String? = nil, target: String? = nil) {
    showingWelcome = false
    showQuietTour = false
    let name = WelcomeRule.cleanName(profileName)
    if !demo, let client {
      Task { _ = try? await client.welcomeAction(skip ? "skip" : "complete", device: "mac", name: name.isEmpty ? nil : name) }
    }
    if let prefill, !prefill.isEmpty {
      drafts[Fresh.key] = prefill
      fresh()
      return
    }
    if let target {
      switch target {
      case "new": fresh()
      case "rooms": openRooms()
      case "work": openThreads()
      case "accounts": settings = .accounts
      case "plugins": settings = .plugins
      case "devices": settings = .devices
      case "telegram": settings = .telegram
      case "struggles": settings = .struggles
      default: fresh()
      }
    }
  }

  func dismissQuietTour() {
    showQuietTour = false
    if !demo, let client {
      Task { _ = try? await client.welcomeAction("dismiss", device: "mac") }
    }
  }

  func project(_ a: Agent) -> CrewProject? {
    projects.first { $0.places.contains { $0.sessions?.contains(a.id) == true } }
      ?? projects.first { $0.name == a.project }
  }
}
