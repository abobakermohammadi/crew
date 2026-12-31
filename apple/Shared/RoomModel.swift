// The rooms and one room, for the iPhone and the Mac (desktop/Sources links here). The watch keeps its own small one.
import Observation
import SwiftUI

/// Where the rooms come from. The iPhone's own is built in; the Mac sets its two when it shows a room.
@MainActor enum RoomsHost {
    // The widgets compile this folder too, so nothing of the app itself is named here.
    #if os(iOS)
    static var client: () -> GatewayClient? = { CrewStore.shared.client }
    #if DEBUG
    static var demo = !Set(ProcessInfo.processInfo.arguments).isDisjoint(with: ["-demo", "-demo-big"])
    #else
    static var demo = false
    #endif
    #else
    static var client: () -> GatewayClient? = { nil }
    static var demo = false
    #endif
}

/// The rooms this device knows about. `list` stays nil until the Mac has answered once,
/// so an older gateway (404) shows nothing about rooms and no error.
@MainActor @Observable final class RoomsModel {
    static let shared = RoomsModel()

    private(set) var list: [Room]?
    private(set) var roomsError: String?
    @ObservationIgnored private var latestLoad = UUID()
    @ObservationIgnored private var sessions: [String: RoomSession] = [:]

    var live: [Room] { (list ?? []).filter { !$0.state.ended } }

    func session(_ id: String) -> RoomSession {
        if let s = sessions[id] { return s }
        let s = RoomSession(id: id)
        sessions[id] = s
        return s
    }

    func refresh() async {
        #if DEBUG || os(macOS)
        if RoomsHost.demo {
            seed()
            return
        }
        #endif
        guard await loadList({
            guard let client = RoomsHost.client() else {
                #if !os(macOS)
                list = nil
                #endif
                throw CrewError(message: "Not connected to Crew.")
            }
            return try await client.rooms()
        }) else { return }
        // Home shows the newest line of the first two running rooms.
        for room in live.prefix(2) { await session(room.id).refresh() }
    }

    /// The sidebar, Rooms page and a manual retry can all be asking at once.
    @discardableResult
    func loadList(_ fetch: () async throws -> [Room]) async -> Bool {
        let request = UUID()
        latestLoad = request
        do {
            let rooms = try await fetch()
            guard !Task.isCancelled, request == latestLoad else { return false }
            list = rooms
            roomsError = nil
            return true
        } catch {
            if !Task.isCancelled, request == latestLoad { roomsError = error.localizedDescription }
            return false
        }
    }

    #if DEBUG || os(macOS)
    /// The sample rooms, at once, so a picture of the screen has them.
    func seed() {
        roomsError = nil
        if list == nil { list = RoomDemo.rooms }
        for room in live { session(room.id).seed() }
    }
    func reset() {
        latestLoad = UUID()
        roomsError = nil
        list = nil
        sessions = [:]
    }
    #endif

    /// Keeps the list in step with what a room's own screen has just learned.
    func update(_ room: Room) {
        guard var rooms = list else { return }
        if let i = rooms.firstIndex(where: { $0.id == room.id }) { rooms[i] = room } else { rooms.insert(room, at: 0) }
        list = rooms
    }
}

/// One room: everything received so far, merged.
@MainActor @Observable final class RoomSession {
    let id: String
    private(set) var room: Room?
    private(set) var messages: [RoomMessage] = []
    private(set) var tasks: [RoomTask] = []
    private(set) var ideas: [RoomIdea] = []
    private(set) var results: [RoomResult] = []
    private(set) var reused: [RoomReused] = []
    private(set) var cards: [RoomCard] = []
    /// The same change keeps its id across retries.
    @ObservationIgnored private var cardRequests: [RoomCardChange: UUID] = [:]
    /// The newest message that arrived while we were watching. Only this moves a dot.
    private(set) var spoke: RoomMessage?
    private(set) var spokeSerial = 0
    var error: String?
    /// Last error from a plan action (e.g. 409 conflict on Go).
    var planError: String?
    /// Plan rev currently shown on screen.
    var planRev: String {
        let pRev = room?.plan?.rev ?? ""
        return pRev.isEmpty ? (rev ?? "") : pRev
    }
    @ObservationIgnored private var rev: String?
    struct Say: Hashable {
        let text: String
        let to: [String]?
        init(_ text: String, to: [String]?) {
            self.text = text
            self.to = to.map { Set($0).sorted() }
        }
    }
    @ObservationIgnored private var sayRequests: [Say: UUID] = [:]
    @ObservationIgnored private var demoStep = 0

    init(id: String) { self.id = id }

    func member(_ id: String) -> RoomMember? { room?.members.first { $0.id == id } }

    /// Returns false when the Mac could not be asked.
    @discardableResult
    func refresh(wait: Int = 0) async -> Bool {
        #if DEBUG || os(macOS)
        if RoomsHost.demo {
            seed()
            return true
        }
        #endif
        guard let client = RoomsHost.client() else { return false }
        do {
            let since = rev
            let update = try await client.room(id: id, since: since, wait: since == nil ? 0 : wait)
            // Another poll got there first: applying an older answer would turn things back.
            guard since == rev else { return true }
            apply(update, full: since == nil)
            error = nil
            return true
        } catch is CancellationError {
            return true
        } catch {
            if !Task.isCancelled { self.error = error.localizedDescription }
            return false
        }
    }

    #if DEBUG || os(macOS)
    func seed() { if room == nil { apply(RoomDemo.update(id), full: true) } }
    #endif

    /// Long poll while the room is on screen.
    func watch() async {
        #if DEBUG || os(macOS)
        if RoomsHost.demo { await play(); return }
        #endif
        while !Task.isCancelled {
            let before = rev
            let ok = await refresh(wait: 25)
            // A server that answers at once must not be asked in a tight loop.
            try? await Task.sleep(for: .seconds(!ok ? 5 : before == rev ? 3 : 0.5))
        }
    }

    private func apply(_ u: RoomUpdate, full: Bool) {
        let known = Set(messages.map(\.id))
        let fresh = full ? [] : u.messages.filter { !known.contains($0.id) }
        rev = u.rev.isEmpty ? nil : u.rev
        room = u.room
        messages = Self.merge(full ? [] : messages, u.messages).sorted { $0.at < $1.at }
        tasks = Self.merge(full ? [] : tasks, u.tasks)
        ideas = Self.merge(full ? [] : ideas, u.ideas).sorted { $0.at > $1.at }
        results = Self.merge(full ? [] : results, u.results).sorted { $0.at > $1.at }
        reused = Self.merge(full ? [] : reused, u.reused)
        cards = Self.merge(full ? [] : cards, u.cards).filter { $0.column != "removed" }
        if let last = fresh.max(by: { $0.at < $1.at }) { speak(last) }
        RoomsModel.shared.update(u.room)
    }

    private func speak(_ message: RoomMessage) {
        spoke = message
        spokeSerial += 1
    }

    private static func merge<T: Identifiable>(_ old: [T], _ new: [T]) -> [T] where T.ID: Hashable {
        var out = old
        var index = Dictionary(old.enumerated().map { ($0.element.id, $0.offset) }, uniquingKeysWith: { a, _ in a })
        for item in new {
            if let i = index[item.id] { out[i] = item } else { index[item.id] = out.count; out.append(item) }
        }
        return out
    }

    private func client() throws -> GatewayClient {
        guard let client = RoomsHost.client() else { throw CrewError(message: "Not paired with your Mac.") }
        return client
    }

    /// Retry the same payload, including the recipients in the same order on the wire.
    func requestID(for message: Say) -> UUID {
        if let request = sayRequests[message] { return request }
        let request = UUID()
        sayRequests[message] = request
        return request
    }

    func say(_ text: String, to: [String]?) async -> Bool {
        let payload = Say(text, to: to)
        do {
            #if DEBUG || os(macOS)
            if RoomsHost.demo {
                let message = RoomMessage(id: UUID().uuidString, at: Date.now.timeIntervalSince1970 * 1000, round: room?.round ?? 0,
                                          from: "you", to: to ?? [], text: text)
                messages.append(message)
                speak(message)
                return true
            }
            #endif
            try await client().say(room: id, text: text, to: payload.to, requestId: requestID(for: payload))
            sayRequests[payload] = nil
            error = nil
            await refresh()
            return true
        } catch {
            self.error = error.localizedDescription
            return false
        }
    }

    func answer(_ idea: RoomIdea, _ answer: String) async {
        do {
            if !RoomsHost.demo { try await client().answerIdea(room: id, idea: idea.id, answer: answer) }
            if let i = ideas.firstIndex(where: { $0.id == idea.id }) { ideas[i].state = answer }
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    func control(_ action: String) async {
        do {
            if RoomsHost.demo && (action == "take" || action == "leave") {
                room?.unchecked = nil
                if let room { RoomsModel.shared.update(room) }
            } else if RoomsHost.demo {
                room?.state = action == "pause" ? .paused : action == "done" ? .done : .running
                if action == "done", let n = room?.members.count {
                    for i in 0..<n { room?.members[i].state = "idle"; room?.members[i].doing = nil }
                }
                if let room { RoomsModel.shared.update(room) }
            } else {
                try await client().control(room: id, do: action)
                await refresh()
            }
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    // MARK: The board

    func column(_ name: String) -> [RoomCard] {
        let list = cards.filter { $0.column == name }
        return name == "done" ? list.sorted { ($0.doneAt ?? $0.at) > ($1.doneAt ?? $1.at) } : list.sorted { ($0.order, $0.at) < ($1.order, $1.at) }
    }

    /// Cards still to be finished, parked or dropped before the room ends.
    var openCards: [RoomCard] { ["now", "check", "next"].flatMap(column) }

    /// True once the Mac has taken the change.
    @discardableResult
    func change(_ change: RoomCardChange) async -> Bool {
        let request = cardRequests[change] ?? UUID()
        cardRequests[change] = request
        do {
            if RoomsHost.demo { demoApply(change) }
            else {
                try await client().card(room: id, change, requestId: request)
                // A removal may not come back as a change, so it goes from here at once.
                if change.remove == true { cards.removeAll { $0.id == change.id } }
                await refresh()
            }
            cardRequests[change] = nil
            error = nil
            return true
        } catch {
            self.error = error.localizedDescription
            return false
        }
    }

    // MARK: The plan

    @discardableResult
    func changePlan(_ change: RoomPlanChange) async -> Bool {
        guard var plan = room?.plan else { return false }
        // Apply locally first so dragging nodes feels instant.
        let before = plan
        switch change.do {
        case "move":
            guard let nodeId = change.id, var node = plan.nodes[nodeId], let x = change.x, let y = change.y else { return false }
            node.x = x
            node.y = y
            plan.nodes[nodeId] = node
        case "note":
            guard let nodeId = change.id, var node = plan.nodes[nodeId], let text = change.text else { return false }
            node.text = text
            plan.nodes[nodeId] = node
        case "answer":
            guard let qId = change.id, var q = plan.questions[qId], let answer = change.answer else { return false }
            q.answer = answer
            plan.questions[qId] = q
        case "days":
            guard let days = change.days else { return false }
            plan.days = max(1, min(7, days))
        default:
            return false
        }
        room?.plan = plan
        do {
            if !RoomsHost.demo {
                try await client().plan(room: id, change)
                await refresh()
            } else if let room {
                RoomsModel.shared.update(room)
            }
            planError = nil
            return true
        } catch {
            room?.plan = before
            planError = error.localizedDescription
            return false
        }
    }

    /// Accept the plan version currently on screen. On HTTP 409 it reports that the plan changed.
    @discardableResult
    func go(rev sentRev: String) async -> Bool {
        guard var plan = room?.plan else { return false }
        if RoomsHost.demo {
            plan.state = .go
            plan.goAt = Date.now.timeIntervalSince1970 * 1000
            plan.goRev = sentRev
            for (qId, var q) in plan.questions where (q.answer ?? "").isEmpty {
                q.answer = q.suggest
                plan.questions[qId] = q
            }
            room?.plan = plan
            room?.state = .running
            if (room?.round ?? 0) == 0 { room?.round = 1 }
            if let room { RoomsModel.shared.update(room) }
            planError = nil
            return true
        }
        do {
            try await client().go(room: id, rev: sentRev)
            planError = nil
            await refresh()
            return true
        } catch let crewError as CrewError {
            if crewError.status == 409 || crewError.code == "conflict" || crewError.message.localizedCaseInsensitiveContains("409") {
                planError = "The plan changed. Look again."
                await refresh()
            } else {
                planError = crewError.localizedDescription
            }
            return false
        } catch {
            planError = error.localizedDescription
            return false
        }
    }

    #if DEBUG || os(macOS)
    /// Switch the demo plan between ready and running for snapshots and previews.
    func setDemoPlan(_ plan: RoomPlan, state: RoomState, round: Int) {
        room?.plan = plan
        room?.state = state
        room?.round = round
        if let room { RoomsModel.shared.update(room) }
    }
    #endif

    private func demoApply(_ change: RoomCardChange) {
        if let add = change.add {
            cards.append(RoomCard(id: UUID().uuidString, at: Date.now.timeIntervalSince1970 * 1000, words: add.words,
                                  order: (cards.map(\.order).max() ?? 0) + 1))
        }
        guard let i = cards.firstIndex(where: { $0.id == change.id }) else { return }
        if change.remove == true { cards.remove(at: i); return }
        if let words = change.words { cards[i].words = words }
        if change.now == true {
            cards[i].column = "next"
            cards[i].order = (column("next").first?.order ?? 0) - 1
        }
        if let move = change.move {
            let others = column(move.column).filter { $0.id != change.id }
            cards[i].column = move.column
            if let before = move.before, let at = others.firstIndex(where: { $0.id == before }) {
                cards[i].order = at == 0 ? others[0].order - 1 : (others[at - 1].order + others[at].order) / 2
            } else {
                cards[i].order = (others.last?.order ?? 0) + 1
            }
        }
    }

    #if DEBUG || os(macOS)
    /// A few canned lines, so the dots can be seen travelling.
    private func play() async {
        await refresh()
        while !Task.isCancelled, demoStep < RoomDemo.later.count {
            try? await Task.sleep(for: .seconds(4))
            guard !Task.isCancelled, room?.state == .running else { return }
            var message = RoomDemo.later[demoStep]
            demoStep += 1
            message.at = Date.now.timeIntervalSince1970 * 1000
            messages.append(message)
            speak(message)
            // A small story for the board: a wish is taken, checked and finished.
            switch message.id {
            case "l2": place("k4", in: "now")
            case "l4": place("k4", in: "check")
            case "l5": place("k4", in: "done")
            default: break
            }
        }
    }
    private func place(_ card: String, in column: String) {
        guard let i = cards.firstIndex(where: { $0.id == card }) else { return }
        cards[i].column = column
        if column == "done" { cards[i].proof = "42 tests pass"; cards[i].doneAt = Date.now.timeIntervalSince1970 * 1000 }
    }
    #endif
}

extension RoomMember {
    var kind: AgentKind { AgentKind(rawValue: harness) ?? .other }
    /// Where this member runs, as a small mark and a word.
    var placeMark: (icon: String, name: String)? {
        switch `where` {
        case "mac": ("laptopcomputer", "This Mac")
        case "windows": ("pc", "Windows")
        case "cloud": ("cloud", "Cloud")
        default: nil
        }
    }
    /// The reset it is waiting for, while that is still ahead.
    var waits: Date? {
        waitingUntil.map { Date(timeIntervalSince1970: $0 / 1000) }.flatMap { $0 > .now ? $0 : nil }
    }
    var roleName: String {
        switch role {
        case "lead": "Lead"
        case "advisor": "Advisor"
        case "scout": "Scout"
        case "customer": "Customer"
        case "owner": "You"
        default: "Worker"
        }
    }
    var stateWords: String {
        switch state {
        case "thinking": "thinking"
        case "working": "working"
        case "failed": "failed"
        default: "quiet"
        }
    }
}

extension Room {
    var resumes: Date? { resumeAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
    /// "Codex, account 2": the account the room is waiting for.
    var waitsFor: String? {
        let waiting = (budget?.accounts ?? []).filter { $0.state == "resting" }
        guard let next = waiting.min(by: { ($0.resumeAt ?? .infinity) < ($1.resumeAt ?? .infinity) }) else { return nil }
        let tool = next.tool.capitalized
        return next.label.localizedCaseInsensitiveContains(next.tool) ? next.label : "\(tool), \(next.label)"
    }
    /// Where the room stands, in plain words.
    var stateWords: String {
        switch state {
        case .setup: "Not started"
        case .running: "Running"
        case .resting: "Resting"
        case .asking: "Asking you"
        case .paused: "Paused"
        case .finishing: "Wrapping up"
        case .done: "Done"
        case .failed: "Stopped with a problem"
        }
    }
    var stateColor: Color {
        switch state {
        case .running: Theme.green
        case .asking: Theme.orange
        case .failed: Theme.red
        case .done: .white
        default: Color(white: 0.65)
        }
    }
}

/// "Continues in 2:37:00", counted down by the system. No timer of ours.
struct RoomCountdown: View {
    var until: Date
    var prefix = "Continues in "
    var body: some View {
        if until > .now {
            Text("\(prefix)\(Text(timerInterval: Date.now...until, countsDown: true))").monospacedDigit()
        } else {
            Text("Continues any moment")
        }
    }
}

/// The rules of setting a room up that don't depend on the screen.
@MainActor enum RoomCrew {
    /// A first crew from the tools that can really run.
    static func defaults(_ catalog: PickerModel) -> [RoomMember] {
        var crew: [RoomMember] = []
        func add(_ role: String, _ tool: String, prefer: String?, job: String) {
            let usable = catalog.harnesses.filter { catalog.usable($0) && !$0.models.isEmpty }
            guard let h = usable.first(where: { $0.id == tool }) ?? usable.first,
                  let m = h.models.first(where: { p in prefer.map { p.id.localizedCaseInsensitiveContains($0) } ?? false }) ?? h.models.first
            else { return }
            crew.append(member(role, h.id, m, job: job))
        }
        add("lead", "claude", prefer: "opus", job: "Plan each round and judge what came back")
        add("advisor", "codex", prefer: nil, job: "Say how it could be better and cooler")
        add("scout", "claude", prefer: "haiku", job: "Find code on GitHub we can reuse")
        add("worker", "claude", prefer: "sonnet", job: "Build it and prove it works")
        return crew
    }

    static func member(_ role: String, _ harness: String, _ m: HarnessModel, job: String) -> RoomMember {
        RoomMember(id: newID(role), role: role, name: m.name.capitalized, harness: harness, model: m.id, effort: m.effort,
                   job: job, where: "auto")
    }

    static func newID(_ role: String) -> String { "\(role)-\(UUID().uuidString.prefix(6).lowercased())" }

    static func onGitHub(_ remote: String?) -> Bool { remote?.contains("github.com") == true }

    /// "owner/name" from the project's remote.
    static func repo(_ remote: String?) -> String {
        let remote = remote ?? ""
        return remote.range(of: "github.com").map { String(remote[$0.upperBound...].dropFirst()).replacingOccurrences(of: ".git", with: "") } ?? remote
    }

    /// Why a place can't take this member; nil when it can.
    static func why(_ place: String, _ m: RoomMember, places: [PlaceOption], onGitHub: Bool) -> String? {
        if place != "mac" && !onGitHub { return "the project needs to be on GitHub" }
        guard let option = places.first(where: { $0.place == place }) else { return "not known yet" }
        if !option.ok { return option.why ?? "not available" }
        if let agents = option.agents, !agents.contains(m.harness) { return "this tool can't run there" }
        return nil
    }
}
