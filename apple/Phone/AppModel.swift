import SwiftUI

/// What the screens read and do. Wraps `CrewStore`, or canned data with `-demo`.
@MainActor @Observable final class AppModel {
    static let shared = AppModel()
    private init() {
        if !demo { outgoing = PhoneDrafts.read().mapValues { Typed(text: $0) } }
    }

    /// One message being written. The id stays the same across retries of the same text.
    struct Typed { var text = ""; var sentText: String?; var id = UUID() }

    #if DEBUG
    let demo = !Set(ProcessInfo.processInfo.arguments).isDisjoint(with: ["-demo", "-demo-big"])
    /// `-screen home|chat|approval|team|settings|pairing|handoff`, for screenshots.
    let screen: String? = {
        let args = ProcessInfo.processInfo.arguments
        guard let i = args.firstIndex(of: "-screen"), args.indices.contains(i + 1) else { return nil }
        return args[i + 1]
    }()
    private var demoState = ProcessInfo.processInfo.arguments.contains("-demo-big") ? Demo.big : Demo.state
    @ObservationIgnored private lazy var session = makeSession()
    #else
    let demo = false
    let screen: String? = nil
    #endif

    var outgoing: [String: Typed] = [:] { didSet { if !demo { PhoneDrafts.keep(outgoing.mapValues(\.text)) } } }
    /// What waits on the Mac for each chat's answer to end.
    var queued: [String: [QueuedMessage]] = [:]
    /// Everything on its way from the clean screens: it stands in the chat at once and waits its turn.
    private(set) var outbox = Outgoing()
    @ObservationIgnored private(set) lazy var route = makeRoute()
    /// A new chat's first id to the real one, so its page stays where it is.
    private(set) var aliases: [String: String] = [:]
    /// Files of a message taken back with "Edit", for the field that asked.
    var restored: [String: [Attachment]] = [:]
    /// One terminal per agent, kept so reopening is instant.
    @ObservationIgnored private var feeds: [String: TerminalFeed] = [:]
    /// Screens opened from a notification or link.
    var approvalToShow: String?
    var agentToShow: String?
    var screenRequest: ScreenRequest?
    var showPalette = false
    /// A project picked in the palette, for a new session.
    var startInProject: CrewProject?
    /// Recent CPU readings per machine, for the sparklines.
    @ObservationIgnored var cpuHistory: [String: [Double]] = [:]
    /// The boot lines run once per launch.
    @ObservationIgnored var booted = false
    /// The creature tapped to open a terminal ("scene-<id>" or "row-<id>").
    @ObservationIgnored var zoomSource: String?
    /// Sent lines that already made their entrance.
    @ObservationIgnored var shot: Set<UUID> = []

    private var store: CrewStore { .shared }

    #if DEBUG
    private func makeSession() -> DemoSession {
        let session = DemoSession()
        let first = demoState.approvals.first { $0.id == "p1" }
        session.asking = { [weak self] on in
            guard let self, let first else { return }
            demoState.approvals.removeAll { $0.id == first.id }
            if on { demoState.approvals.insert(first, at: 0) }
            if let i = demoState.agents.firstIndex(where: { $0.id == first.agentId }) {
                demoState.agents[i].state = on ? .waiting : .working
            }
        }
        return session
    }
    #endif

    var state: CrewState {
        #if DEBUG
        if demo { return demoState }
        #endif
        return store.state
    }
    var link: CrewStore.Link { demo ? .live : store.link }
    var lastUpdate: Date? { demo ? .now : store.lastUpdate }
    var paired: Bool { link != .unpaired }

    func agent(_ id: String?) -> Agent? { state.agents.first { $0.id == id } }

    func client() throws -> GatewayClient {
        guard let client = store.client else { throw CrewError(message: "Not paired with your Mac.") }
        return client
    }

    /// The Mac being connected to, while that takes its time.
    private(set) var connectingTo: String?

    func pair(_ pairing: Pairing) async throws {
        connectingTo = pairing.name
        defer { connectingTo = nil }
        try await store.pair(pairing)
        PhoneLink.shared.send(pairing)
        store.start()
        await Notifications.enable()
    }

    func unpair() {
        store.unpair()
        PhoneLink.shared.sendUnpair()
        LiveActivity.end()
        outgoing = [:]
        outbox = Outgoing()
        queued = [:]
        aliases = [:]
        restored = [:]
        feeds = [:]
        FeedImages.clear()
        SavedFeed.clear()
        ChiefUpload.shared.clear()
    }

    func feed(_ agent: String) -> TerminalFeed {
        if let feed = feeds[agent] { return feed }
        let feed = TerminalFeed()
        feeds[agent] = feed
        return feed
    }

    /// Long poll: waits up to `wait` seconds while the chat still has revision `since`.
    func chat(_ agent: String, since: String?, wait: Int) async throws -> Chat {
        #if DEBUG
        if demo { return try await session.chat(agent, since: since, wait: wait) }
        #endif
        return try await client().chat(agent: agent, limit: 60, since: since, wait: wait)
    }

    /// Returns only after the gateway accepted the message.
    private func post(_ text: String, to agent: String, id: UUID) async throws {
        #if DEBUG
        if demo { session.say(text, to: agent); return }
        #endif
        try await client().send(agent: agent, text: text, requestId: id)
    }

    /// Files that go with a queued message, kept until the Mac has them so a retry sends them again.
    @ObservationIgnored private var attached: [UUID: [Attachment]] = [:]

    /// From the prompt: shows at once as "sending" in the terminal.
    func submit(_ text: String, to agent: String, attachments: [Attachment] = []) {
        let item = feed(agent).queue(text)
        if !attachments.isEmpty { attached[item.id] = attachments }
        deliver(item, to: agent)
    }

    func retry(_ item: TerminalFeed.Outgoing, to agent: String) {
        feed(agent).retrying(item.id)
        deliver(item, to: agent)
    }

    private func deliver(_ item: TerminalFeed.Outgoing, to agent: String) {
        let feed = feed(agent)
        Task {
            do {
                if let files = attached[item.id], !demo {
                    try await client().send(agent: agent, text: item.text, requestId: item.id, attachments: files)
                } else {
                    try await post(item.text, to: agent, id: item.id)
                }
                attached[item.id] = nil
                feed.confirmed(item.id)
            } catch {
                feed.failed(item.id, error.localizedDescription)
            }
        }
    }

    /// Into the chat at once. `seen`: the person's words the transcript shows now.
    func say(_ text: String, to chat: String, files: [Attachment] = [], recipients: [String]? = nil, seen: [String]? = nil) {
        ready()
        outbox.send(text, files: files, to: chat, recipients: recipients, seen: seen ?? said(chat))
    }

    /// The new chat's page opens with this id, before the tool has answered.
    func startChat(_ new: NewChat, text: String) -> String? {
        ready()
        return outbox.start(new, text: text, known: Set(state.agents.map(\.id)))
    }

    private func ready() {
        outbox.route = route
        outbox.became = { [weak self] old, new in
            guard let self else { return }
            aliases[old] = new
            if let typed = outgoing.removeValue(forKey: old) { outgoing[new] = typed }
            if let files = restored.removeValue(forKey: old) { restored[new] = files }
        }
    }

    private func said(_ chat: String) -> [String] { feed(chat).rows.filter { $0.role == .you }.map(\.text) }

    /// The agent, or a stand-in while its chat is still starting.
    func shown(_ id: String) -> Agent? {
        if let agent = agent(id) { return agent }
        guard let s = outbox.starting(id) else { return nil }
        return Agent(id: id, kind: AgentKind(rawValue: s.new.pick.harness) ?? .other, tool: s.new.tool, title: s.title, doing: s.line,
                     project: s.new.projectName, machine: s.new.place == "windows" ? "Windows" : "MacBook", state: .working,
                     at: Int(s.at.timeIntervalSince1970 * 1000), canSend: true, canStop: false, approvalId: nil)
    }

    private func makeRoute() -> PhoneRoute {
        PhoneRoute(PhoneWire(
            send: { [unowned self] message in
                if demo { try await post(message.text, to: message.chat, id: message.id) }
                else if message.files.isEmpty {
                    _ = try await client().send(agent: message.chat, text: message.text, requestId: message.id, steer: false)
                }
                // Alfred takes one picture by his own route, as on the Mac.
                else if message.chat == "chief", message.files.count == 1, message.files[0].isPicture { try await client().noteToAlfred(message) }
                else { try await client().send(agent: message.chat, text: message.text, requestId: message.id, attachments: message.files) }
                return false
            },
            room: { [unowned self] id, message in
                let session = RoomsModel.shared.session(id)
                if demo { _ = await session.say(message.text, to: message.to); return true }
                try await client().say(room: id, text: message.text, to: message.to, requestId: message.id)
                await session.refresh()
                return Outgoing.count(message.text, in: session.messages.map(\.text)) > message.seenBefore
            },
            start: { [unowned self] new, message in
                try await startSession(project: new.project, place: new.place, pick: new.pick, task: message.text,
                                       confirmCloud: new.confirmCloud, requestId: message.id, mode: new.mode, account: new.account)
            },
            job: { [unowned self] id, since in try await job(id, since: since, wait: 15) }))
    }

    /// Sends an edited draft (handoff). The same text keeps its id across retries.
    func send(to agent: String) async throws {
        var message = outgoing[agent] ?? Typed()
        let text = message.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        if message.sentText != text { message.sentText = text; message.id = UUID() }
        outgoing[agent] = message
        try await post(text, to: agent, id: message.id)
        // Keep anything typed while the request was in flight.
        if outgoing[agent]?.text.trimmingCharacters(in: .whitespacesAndNewlines) == text { outgoing[agent] = nil }
    }

    func answer(_ approval: Approval, allow: Bool, answers: [String: String]?) async throws {
        #if DEBUG
        if demo {
            demoState.approvals.removeAll { $0.id == approval.id }
            if let i = demoState.agents.firstIndex(where: { $0.id == approval.agentId }) {
                demoState.agents[i].state = .working
            }
            if approval.id == "p1" { session.answered(allow) }
            return
        }
        #endif
        try await store.answer(approval, allow: allow, answers: answers)
        confirmedHaptic()
    }

    /// Returns only after the gateway confirmed.
    func finishHands(_ hands: Hands, done: Bool) async throws {
        #if DEBUG
        if demo { demoState.hands?.removeAll { $0.id == hands.id }; return }
        #endif
        try await client().hands(id: hands.id, done: done)
        confirmedHaptic()
        await store.refresh()
    }

    func feedPage(before: String?, saved: Bool) async throws -> FeedPage {
        #if DEBUG
        if demo { return saved ? FeedPage(items: DemoFeed.page.items.filter { $0.saved == true }) : DemoFeed.page }
        #endif
        return try await client().feed(before: before, saved: saved)
    }

    func saveFeed(_ id: String, on: Bool) async throws {
        if demo { return }
        try await client().saveFeed(id: id, on: on)
    }

    /// Hands saves made on this iPhone to the Mac. What can't be moved stays for next time.
    func moveLocalSaves() async {
        guard !demo, let client = store.client else { return }
        for item in SavedFeed.items() {
            guard (try? await client.saveFeed(id: item.id, on: true)) != nil else { continue }
            SavedFeed.remove(item)
        }
    }

    func feedImage(_ id: String, full: Bool) async throws -> Data {
        #if DEBUG
        if demo { return DemoFeed.image(id) }
        #endif
        return try await client().feedImage(id: id, full: full)
    }

    // MARK: Picker and projects

    func load(_ picker: PickerModel, place: String? = nil) async {
        #if DEBUG
        if demo { picker.use(DemoProjects.harnesses); return }
        #endif
        await picker.load(client: store.client, place: place)
    }

    func apply(_ picker: PickerModel) async throws -> SessionChange {
        #if DEBUG
        if demo {
            picker.remember()
            if let i = demoState.agents.firstIndex(where: { $0.id == picker.agent?.id }), !picker.handsOff {
                demoState.agents[i].model = picker.pick.model
                demoState.agents[i].effort = picker.pick.effort
            }
            return SessionChange()
        }
        #endif
        let change = try await picker.apply(client: store.client)
        await store.refresh()
        return change
    }

    func projects() async throws -> ProjectList {
        #if DEBUG
        if demo { return DemoProjects.list }
        #endif
        return try await client().projects()
    }

    func projectOptions(_ id: String) async throws -> ProjectOptions {
        #if DEBUG
        if demo { return DemoProjects.options }
        #endif
        return try await client().projectOptions(id: id)
    }

    func startSession(project: String, place: String, pick: Pick, task: String, confirmCloud: Bool,
                      requestId: UUID, mode: String? = nil, account: String? = nil) async throws -> String {
        #if DEBUG
        if demo {
            if pick.harness == "codex" && place == "mac" && account == nil {
                throw CrewError(message: "This Codex account is out until 2:30.", code: "account_out",
                                better: .init(id: "a-demo", label: "sam…@example.com", left: 100))
            }
            return "demo-\(requestId)"
        }
        #endif
        return try await client().startSession(project: project, place: place, pick: pick, task: task,
                                               confirmCloud: confirmCloud, requestId: requestId, mode: mode, account: account)
    }

    func moveSession(agent: String, place: String, includeUnsaved: Bool, confirmCloud: Bool,
                     requestId: UUID) async throws -> String {
        #if DEBUG
        if demo { return "demo-\(requestId)" }
        #endif
        return try await client().moveSession(agent: agent, place: place, includeUnsaved: includeUnsaved,
                                              confirmCloud: confirmCloud, requestId: requestId)
    }

    func job(_ id: String, since: String, wait: Int) async throws -> Job {
        #if DEBUG
        if demo { return await DemoProjects.job(id) }
        #endif
        return try await client().job(id: id, since: since, wait: wait)
    }

    func cleanUp(project: String, machine: String) async throws -> CleanUp {
        if demo { return CleanUp(machines: [.init(machine: machine, removed: 2, freed: 800_000_000, kept: nil)]) }
        let result = try await client().cleanUp(project: project, machine: machine)
        confirmedHaptic()
        return result
    }

    func limits() async throws -> Limits {
        #if DEBUG
        if demo {
            return Limits(at: 0, tools: [
                ToolLimit(id: "claude", windows: [LimitWindow(name: "5h", used: 74, resetsAt: Int(Date().timeIntervalSince1970 + 5400) * 1000),
                                                  LimitWindow(name: "week", used: 22, resetsAt: nil)], state: "ok", why: nil),
                ToolLimit(id: "codex", windows: [LimitWindow(name: "week", used: 96, resetsAt: nil)], state: "low", why: nil),
                ToolLimit(id: "antigravity", windows: [], state: "unknown", why: nil),
            ])
        }
        #endif
        return try await client().limits()
    }

    /// Only a head start for the Mac's speech model, so failures do not matter.
    func warmVoice() async {
        guard !demo else { return }
        try? await store.client?.warmVoice()
    }

    /// One of Chief's buttons.
    func chiefAction(_ id: String) async throws {
        #if DEBUG
        if demo { session.press(id); return }
        #endif
        try await client().chiefAction(id: id)
        confirmedHaptic()
    }

    private func confirmedHaptic() { UINotificationFeedbackGenerator().notificationOccurred(.success) }

    func stop(_ agent: String) async throws {
        #if DEBUG
        if demo {
            if let i = demoState.agents.firstIndex(where: { $0.id == agent }) {
                demoState.agents[i].state = .idle
                demoState.agents[i].canStop = false
            }
            session.stop(agent)
            return
        }
        #endif
        try await client().stop(agent: agent)
        await store.refresh()
    }

    func setAway(_ on: Bool) async throws {
        #if DEBUG
        if demo { demoState.away = on; return }
        #endif
        _ = try await client().setAway(on)
        await store.refresh()
    }

    func brief() async throws -> Brief {
        #if DEBUG
        if demo { return Brief(text: "Two need you, five working. Harbor wants to run tests.", at: 0) }
        #endif
        return try await client().brief()
    }

    func handoff(from: String, to: String, note: String?) async throws -> Draft {
        #if DEBUG
        if demo {
            let last = feed(from).rows.last { $0.role == .agent }?.text ?? ""
            let name = agent(from)?.tool ?? "Another agent"
            return Draft(agentId: to, text: "\(name) says: \(last)\(note.map { "\n\nNote: \($0)" } ?? "")")
        }
        #endif
        return try await client().handoff(from: from, to: to, note: note)
    }

    /// Names the recogniser should expect.
    var speechHints: [String] {
        let names = ["Claude", "Codex", "Antigravity", "Orca", "Chief", "Crew"]
            + state.agents.flatMap { [$0.project, $0.tool, $0.title] }
        var seen: Set<String> = []
        return Array(names.filter { !$0.isEmpty && $0.count <= 40 && seen.insert($0).inserted }.prefix(100))
    }

    func voice(_ file: URL, agent: String?) async throws -> VoiceDraft {
        #if DEBUG
        if demo {
            try? FileManager.default.removeItem(at: file)
            return VoiceDraft(transcript: "run the tests again", kind: "send", agentId: agent, text: "Run the tests again.")
        }
        #endif
        return try await client().voice(file: file, agent: agent)
    }
}
