// Rooms: a crew of agents working on one goal in rounds. Contract v1 is at the end of docs/ROOM.md.
// Decoding is tolerant on purpose: a missing or odd field never hides a whole room, unknown fields are ignored.
import Foundation

enum RoomState: String, Codable, Sendable {
    case setup, running, resting, asking, paused, finishing, done, failed
    init(from d: Decoder) throws { self = Self(rawValue: try d.singleValueContainer().decode(String.self)) ?? .paused }
    var ended: Bool { self == .done || self == .failed }
}

struct RoomMember: Codable, Identifiable, Hashable, Sendable {
    var id: String, role: String, name: String, harness: String
    var model: String? = nil, effort: String? = nil, account: String? = nil
    var job: String = ""
    var state: String = "idle"
    var doing: String? = nil, agentId: String? = nil
    /// "mac", "windows" or "cloud"; "auto" only when setting up (best place).
    var `where`: String? = nil, machine: String? = nil
    /// Set while it waits for a limit to reset.
    var waitingUntil: Double? = nil
    /// Models the owner allowed to take over while this one's accounts are full.
    var standIn: [RoomStandIn]? = nil
    var busy: Bool { state == "thinking" || state == "working" }
}

struct RoomRules: Codable, Hashable, Sendable {
    var skills: [String] = [], always: [String] = []
    var maxWorkers: Int = 2
    var newFeatures: String = "ask"
}

struct RoomStandIn: Codable, Hashable, Sendable { var harness: String; var model: String }
struct RoomWindow: Codable, Hashable, Sendable { var name: String; var used: Double; var resetsAt: Double? = nil }
/// One of the owner's accounts. `label` is never a full e-mail address.
struct RoomAccount: Codable, Identifiable, Hashable, Sendable {
    var id: String, tool: String, label: String
    var windows: [RoomWindow] = []
    var state = "free"
    var resumeAt: Double? = nil
}
struct RoomBudget: Codable, Hashable, Sendable {
    var usedPercent: Double? = nil, stopAt: Double? = nil
    var accounts: [RoomAccount]? = nil
}
/// One wish on the owner's board, in their own words.
struct RoomCard: Codable, Identifiable, Hashable, Sendable {
    var id: String
    var at: Double = 0
    var from = "owner", words = "", title = ""
    /// "next", "now", "check", "done" or "parked".
    var column = "next"
    var order: Double = 0
    var taskIds: [String] = []
    var proof: String? = nil, why: String? = nil
    var doneAt: Double? = nil
}
struct RoomCounts: Codable, Hashable, Sendable { var ideas: Int? = nil; var results: Int? = nil; var unread: Int? = nil }

struct Room: Codable, Identifiable, Hashable, Sendable {
    var id: String, title: String
    var goal = "", style = "", project = "", projectId = ""
    var state: RoomState = .setup
    var round = 0
    var startedAt: Double? = nil, updatedAt: Double? = nil
    var restingWhy: String? = nil
    var resumeAt: Double? = nil
    var push: Bool? = nil
    var budget: RoomBudget? = nil
    var members: [RoomMember] = []
    var rules = RoomRules()
    var counts: RoomCounts? = nil
    var unchecked: [RoomUnchecked]? = nil
    /// Nil on old servers and rooms made before planning existed.
    var plan: RoomPlan? = nil
}

/// Plan state on `room.plan`. Unknown values decode to `.draft`.
enum RoomPlanState: String, Codable, Hashable, Sendable {
    case draft, ready, go
    init(from d: Decoder) throws {
        self = Self(rawValue: (try? d.singleValueContainer().decode(String.self)) ?? "") ?? .draft
    }
}

/// Kind of box on the plan canvas. Unknown values decode to `.plain`.
enum RoomPlanNodeKind: String, Codable, Hashable, Sendable {
    case goal, person, screen, service, data, flow, money, reuse, skill, risk
    case needsYou = "needs-you"
    case plain
    init(from d: Decoder) throws {
        self = Self(rawValue: (try? d.singleValueContainer().decode(String.self)) ?? "") ?? .plain
    }
    var label: String {
        switch self {
        case .needsYou: "needs you"
        case .plain: "note"
        default: rawValue
        }
    }
}

/// Progress sign on a plan node. Unknown values decode to `.planned`.
enum RoomPlanNodeState: String, Codable, Hashable, Sendable {
    case planned, building, works
    case needsYou = "needs-you"
    case dropped
    init(from d: Decoder) throws {
        self = Self(rawValue: (try? d.singleValueContainer().decode(String.self)) ?? "") ?? .planned
    }
    var label: String {
        switch self {
        case .planned: "Planned"
        case .building: "Building now"
        case .works: "Works"
        case .needsYou: "Needs you"
        case .dropped: "Dropped"
        }
    }
}

struct RoomPlanItem: Codable, Hashable, Sendable {
    var k: String = ""
    var v: String = ""
    var link: String? = nil
}

struct RoomPlanNode: Codable, Identifiable, Hashable, Sendable {
    var id: String = ""
    var kind: RoomPlanNodeKind = .plain
    var title: String = ""
    var text: String = ""
    var items: [RoomPlanItem] = []
    var state: RoomPlanNodeState = .planned
    var owner: String = ""
    var by: String = ""
    var at: Double? = nil
    var why: String? = nil
    var isNew: Bool = false
    var x: Double? = nil
    var y: Double? = nil
}

struct RoomPlanEdge: Codable, Identifiable, Hashable, Sendable {
    var id: String = ""
    var from: String = ""
    var to: String = ""
    var label: String? = nil
}

struct RoomPlanQuestion: Codable, Identifiable, Hashable, Sendable {
    var id: String = ""
    var text: String = ""
    var suggest: String = ""
    var answer: String? = nil
}

struct RoomPlan: Codable, Hashable, Sendable {
    var rev: String = ""
    var state: RoomPlanState = .draft
    var goAt: Double? = nil
    var goRev: String? = nil
    var days: Int = 2
    var nodes: [String: RoomPlanNode] = [:]
    var edges: [String: RoomPlanEdge] = [:]
    var questions: [String: RoomPlanQuestion] = [:]
}

/// Finished work the room ended without checking; it stays on its own branch until the owner says.
struct RoomUnchecked: Codable, Hashable, Sendable {
    var title: String, branch: String
}

struct RoomAttachment: Codable, Hashable, Sendable { var kind: String, title: String, ref: String }

struct RoomMessage: Codable, Identifiable, Hashable, Sendable {
    var id: String
    var at: Double = 0
    var round = 0
    var from: String
    var to: [String] = []
    var kind = "say"
    var text = ""
    var attachments: [RoomAttachment] = []
}

struct RoomTask: Codable, Identifiable, Hashable, Sendable {
    var id: String
    var round = 0
    var title = "", member = "", state = "next"
    var startedAt: Double? = nil, doneAt: Double? = nil
}

struct RoomIdea: Codable, Identifiable, Hashable, Sendable {
    var id: String
    var at: Double = 0
    var from = "", title = "", why = ""
    var link: String? = nil, image: String? = nil
    var state = "new"
}

struct RoomResult: Codable, Identifiable, Hashable, Sendable {
    var id: String
    var at: Double = 0
    var round = 0
    var title = "", note = ""
    var image: String? = nil, before: String? = nil, open: String? = nil, proof: String? = nil
}

struct RoomReused: Codable, Identifiable, Hashable, Sendable {
    var name: String
    var url = "", licence = "", what = ""
    var id: String { name + " " + url }
}

/// One answer of `GET /v1/rooms/:id`. With `since`, only what is new or changed.
struct RoomUpdate: Sendable {
    var rev: String
    var room: Room
    var messages: [RoomMessage] = [], tasks: [RoomTask] = [], ideas: [RoomIdea] = []
    var results: [RoomResult] = [], reused: [RoomReused] = []
    var cards: [RoomCard] = []
}

/// The saved "always" rules and the last crew.
struct RoomSaved: Codable, Sendable { var rules: RoomRules? = nil; var members: [RoomMember] = [] }

// MARK: - Tolerant decoding

private struct RoomLossy<T: Decodable>: Decodable {
    var value: T?
    init(from d: Decoder) throws { value = try? T(from: d) }
}

private extension KeyedDecodingContainer {
    func opt<T: Decodable>(_ key: Key) -> T? { (try? decodeIfPresent(T.self, forKey: key)) ?? nil }
    func list<T: Decodable>(_ key: Key) -> [T] {
        let items: [RoomLossy<T>]? = opt(key)
        return items?.compactMap(\.value) ?? []
    }
}

extension RoomMember {
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        role = c.opt(.role) ?? "worker"
        harness = c.opt(.harness) ?? ""
        model = c.opt(.model)
        name = c.opt(.name) ?? model ?? role
        effort = c.opt(.effort)
        account = c.opt(.account)
        job = c.opt(.job) ?? ""
        state = c.opt(.state) ?? "idle"
        doing = c.opt(.doing)
        agentId = c.opt(.agentId)
        `where` = c.opt(.where)
        machine = c.opt(.machine)
        waitingUntil = c.opt(.waitingUntil)
        standIn = c.opt(.standIn)
    }
}

extension RoomRules {
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        skills = c.list(.skills)
        always = c.list(.always)
        maxWorkers = c.opt(.maxWorkers) ?? 2
        newFeatures = c.opt(.newFeatures) ?? "ask"
    }
}

extension Room {
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        goal = c.opt(.goal) ?? ""
        title = c.opt(.title) ?? goal
        style = c.opt(.style) ?? ""
        project = c.opt(.project) ?? ""
        projectId = c.opt(.projectId) ?? ""
        state = c.opt(.state) ?? .paused
        round = c.opt(.round) ?? 0
        startedAt = c.opt(.startedAt)
        updatedAt = c.opt(.updatedAt)
        restingWhy = c.opt(.restingWhy)
        resumeAt = c.opt(.resumeAt)
        push = c.opt(.push)
        budget = c.opt(.budget)
        members = c.list(.members)
        rules = c.opt(.rules) ?? RoomRules()
        counts = c.opt(.counts)
        let left: [RoomUnchecked] = c.list(.unchecked)
        unchecked = left.isEmpty ? nil : left
        plan = c.opt(.plan)
    }
}

private extension KeyedDecodingContainer {
    func stringOrNumber(_ key: Key) -> String? {
        if let s: String = opt(key) { return s }
        if let i: Int = opt(key) { return String(i) }
        if let d: Double = opt(key), d.isFinite {
            return d.rounded() == d ? String(Int(d)) : String(d)
        }
        return nil
    }
    func lossyDict<T: Decodable & Identifiable>(_ key: Key, setID: (inout T, String) -> Void) -> [String: T] where T.ID == String {
        if let raw: [String: RoomLossy<T>] = opt(key) {
            var out: [String: T] = [:]
            for (k, entry) in raw {
                guard var item = entry.value else { continue }
                if item.id.isEmpty { setID(&item, k) }
                out[k] = item
            }
            return out
        }
        let arr: [T] = list(key)
        var out: [String: T] = [:]
        for item in arr where !item.id.isEmpty { out[item.id] = item }
        return out
    }
}

extension RoomPlanItem {
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        k = c.opt(.k) ?? ""
        v = c.opt(.v) ?? ""
        link = c.opt(.link)
    }
}

extension RoomPlanNode {
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.opt(.id) ?? ""
        kind = c.opt(.kind) ?? .plain
        title = c.opt(.title) ?? ""
        text = c.opt(.text) ?? ""
        items = c.list(.items)
        state = c.opt(.state) ?? .planned
        owner = c.opt(.owner) ?? ""
        by = c.opt(.by) ?? ""
        at = c.opt(.at)
        why = c.opt(.why)
        isNew = c.opt(.isNew) ?? false
        if let nx: Double = c.opt(.x), nx.isFinite { x = nx } else { x = nil }
        if let ny: Double = c.opt(.y), ny.isFinite { y = ny } else { y = nil }
    }
}

extension RoomPlanEdge {
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.opt(.id) ?? ""
        from = c.opt(.from) ?? ""
        to = c.opt(.to) ?? ""
        label = c.opt(.label)
    }
}

extension RoomPlanQuestion {
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.opt(.id) ?? ""
        text = c.opt(.text) ?? ""
        suggest = c.opt(.suggest) ?? ""
        answer = c.opt(.answer)
    }
}

extension RoomPlan {
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        rev = c.stringOrNumber(.rev) ?? ""
        state = c.opt(.state) ?? .draft
        goAt = c.opt(.goAt)
        goRev = c.stringOrNumber(.goRev)
        let rawDays: Int = c.opt(.days) ?? 2
        days = max(1, min(7, rawDays))
        nodes = c.lossyDict(.nodes) { $0.id = $1 }
        edges = c.lossyDict(.edges) { $0.id = $1 }
        questions = c.lossyDict(.questions) { $0.id = $1 }
    }
}

extension RoomAttachment {
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        kind = c.opt(.kind) ?? "file"
        ref = c.opt(.ref) ?? ""
        title = c.opt(.title) ?? ref
    }
}

extension RoomMessage {
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        at = c.opt(.at) ?? 0
        round = c.opt(.round) ?? 0
        from = c.opt(.from) ?? ""
        to = c.list(.to)
        kind = c.opt(.kind) ?? "say"
        text = c.opt(.text) ?? ""
        attachments = c.list(.attachments)
    }
}

extension RoomTask {
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        round = c.opt(.round) ?? 0
        title = c.opt(.title) ?? ""
        member = c.opt(.member) ?? ""
        state = c.opt(.state) ?? "next"
        startedAt = c.opt(.startedAt)
        doneAt = c.opt(.doneAt)
    }
}

extension RoomIdea {
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        at = c.opt(.at) ?? 0
        from = c.opt(.from) ?? ""
        title = c.opt(.title) ?? ""
        why = c.opt(.why) ?? ""
        link = c.opt(.link)
        image = c.opt(.image)
        state = c.opt(.state) ?? "new"
    }
}

extension RoomResult {
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        at = c.opt(.at) ?? 0
        round = c.opt(.round) ?? 0
        title = c.opt(.title) ?? ""
        note = c.opt(.note) ?? ""
        image = c.opt(.image)
        before = c.opt(.before)
        open = c.opt(.open)
        proof = c.opt(.proof)
    }
}

extension RoomReused {
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        name = c.opt(.name) ?? ""
        url = c.opt(.url) ?? ""
        licence = c.opt(.licence) ?? ""
        what = c.opt(.what) ?? ""
    }
}

extension RoomUpdate: Decodable {
    private enum CodingKeys: String, CodingKey { case rev, room, plan, messages, tasks, ideas, results, reused, cards }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        let number: Int? = c.opt(.rev)
        rev = c.opt(.rev) ?? number.map(String.init) ?? ""
        var decodedRoom = try c.decode(Room.self, forKey: .room)
        if decodedRoom.plan == nil, let topPlan: RoomPlan = c.opt(.plan) {
            decodedRoom.plan = topPlan
        }
        room = decodedRoom
        messages = c.list(.messages)
        tasks = c.list(.tasks)
        ideas = c.list(.ideas)
        results = c.list(.results)
        reused = c.list(.reused)
        cards = c.list(.cards)
    }
}

extension RoomAccount {
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        tool = c.opt(.tool) ?? ""
        label = c.opt(.label) ?? "account"
        windows = c.list(.windows)
        state = c.opt(.state) ?? "free"
        resumeAt = c.opt(.resumeAt)
    }
}

extension RoomBudget {
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        usedPercent = c.opt(.usedPercent)
        stopAt = c.opt(.stopAt)
        accounts = c.list(.accounts)
    }
}

extension RoomCard {
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        at = c.opt(.at) ?? 0
        from = c.opt(.from) ?? "owner"
        words = c.opt(.words) ?? c.opt(.title) ?? ""
        title = c.opt(.title) ?? ""
        column = c.opt(.column) ?? "next"
        order = c.opt(.order) ?? at
        taskIds = c.list(.taskIds)
        proof = c.opt(.proof)
        why = c.opt(.why)
        doneAt = c.opt(.doneAt)
    }
}

extension RoomSaved {
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        rules = c.opt(.rules)
        members = c.list(.members)
    }
}

// MARK: - Calls (owner token only)

/// `{add}`, `{id, move}`, `{id, now}`, `{id, words}` or `{id, remove}`: only what is set is sent.
struct RoomCardChange: Encodable, Hashable, Sendable {
    struct Add: Encodable, Hashable, Sendable { var words: String }
    struct Move: Encodable, Hashable, Sendable { var column: String; var before: String? = nil }
    var id: String? = nil
    var add: Add? = nil
    var move: Move? = nil
    var now: Bool? = nil
    var words: String? = nil
    var remove: Bool? = nil
    var requestId: String? = nil
}

/// `{do: 'move'|'note'|'answer'|'days', ...}` for `POST /v1/rooms/:id/plan`.
struct RoomPlanChange: Encodable, Hashable, Sendable {
    var `do`: String
    var id: String? = nil
    var x: Double? = nil
    var y: Double? = nil
    var text: String? = nil
    var answer: String? = nil
    var days: Int? = nil

    static func move(_ id: String, x: Double, y: Double) -> Self {
        .init(do: "move", id: id, x: x, y: y)
    }
    static func note(_ id: String, text: String) -> Self {
        .init(do: "note", id: id, text: text)
    }
    static func answer(_ id: String, answer: String) -> Self {
        .init(do: "answer", id: id, answer: answer)
    }
    static func days(_ value: Int) -> Self {
        .init(do: "days", days: max(1, min(7, value)))
    }
}

private struct RoomIgnored: Decodable {}
private struct RoomEnvelope: Decodable { var room: Room }

extension GatewayClient {
    func rooms() async throws -> [Room] {
        struct Reply: Decodable {
            var rooms: [Room]
            private enum CodingKeys: String, CodingKey { case rooms }
            init(from d: Decoder) throws {
                rooms = try d.container(keyedBy: CodingKeys.self).decode([RoomLossy<Room>].self, forKey: .rooms).compactMap(\.value)
            }
        }
        let reply: Reply = try await get("v1/rooms")
        return reply.rooms
    }

    /// Long poll: with `since` it holds up to `wait` seconds until something changes.
    func room(id: String, since: String?, wait: Int) async throws -> RoomUpdate {
        var query: [URLQueryItem] = []
        if let since, !since.isEmpty { query.append(.init(name: "since", value: since)) }
        if wait > 0 { query.append(.init(name: "wait", value: String(wait))) }
        return try await get("v1/rooms/\(id)", query: query, timeout: Double(wait) + 10)
    }

    /// `push`: the owner agreed that this room may push its own `crew/room-…` branches. Off unless they did.
    /// `pushRepo` names that repository ("github.com/o/r"), which a public one needs.
    func createRoom(title: String, goal: String, style: String, projectId: String, members: [RoomMember],
                    rules: RoomRules, push: Bool, pushRepo: String?, stopAt: Int,
                    useAllAccounts: Bool = false, allowCodexWorkers: Bool = false, requestId: UUID) async throws -> Room {
        struct Body: Encodable {
            var title, goal, style, projectId: String
            var members: [RoomMember]
            var rules: RoomRules
            var push: Bool
            var pushRepo: String?
            var stopAt: Int
            var useAllAccounts: Bool
            var allowCodexWorkers: Bool
            var requestId: String
        }
        let reply: RoomEnvelope = try await post("v1/rooms", json: Body(
            title: title, goal: goal, style: style, projectId: projectId, members: members, rules: rules,
            push: push, pushRepo: push ? pushRepo : nil, stopAt: stopAt,
            useAllAccounts: useAllAccounts, allowCodexWorkers: allowCodexWorkers, requestId: requestId.uuidString), timeout: 60)
        return reply.room
    }

    func say(room: String, text: String, to: [String]?, requestId: UUID) async throws {
        struct Body: Encodable { var text: String; var to: [String]?; var requestId: String }
        let _: RoomIgnored = try await post("v1/rooms/\(room)/say", json: Body(text: text, to: to, requestId: requestId.uuidString))
    }

    /// `answer` is "yes", "later" or "no".
    func answerIdea(room: String, idea: String, answer: String) async throws {
        let _: RoomIgnored = try await post("v1/rooms/\(room)/idea", json: ["idea": idea, "answer": answer])
    }

    /// `action` is "start", "pause", "resume" or "done".
    func control(room: String, do action: String) async throws {
        let _: RoomIgnored = try await post("v1/rooms/\(room)/control", json: ["do": action])
    }

    /// One change to the board.
    func card(room: String, _ change: RoomCardChange, requestId: UUID) async throws {
        var change = change
        change.requestId = requestId.uuidString
        let _: RoomIgnored = try await post("v1/rooms/\(room)/card", json: change)
    }

    /// One change to the plan canvas: move, note, answer, or days.
    func plan(room: String, _ change: RoomPlanChange) async throws {
        let _: RoomIgnored = try await post("v1/rooms/\(room)/plan", json: change)
    }

    /// Accept exactly the plan version currently on screen.
    func go(room: String, rev: String) async throws {
        struct Body: Encodable { var rev: String }
        let _: RoomIgnored = try await post("v1/rooms/\(room)/go", json: Body(rev: rev))
    }

    /// A picture or file the room itself made.
    func roomFile(room: String, ref: String) async throws -> Data {
        try await get("v1/rooms/\(room)/file", query: [.init(name: "ref", value: ref)], timeout: 60)
    }

    func roomSaved() async throws -> RoomSaved { try await get("v1/rooms/rules") }

    func saveRoom(_ saved: RoomSaved) async throws {
        let _: RoomIgnored = try await post("v1/rooms/rules", json: saved)
    }
}
