import Foundation

enum AgentKind: String, Codable, Sendable { case claude, codex, antigravity, orca, other
    init(from d: Decoder) throws { self = Self(rawValue: try d.singleValueContainer().decode(String.self)) ?? .other }
}
enum AgentState: String, Codable, Sendable { case working, waiting, done, idle, failed
    init(from d: Decoder) throws { self = Self(rawValue: try d.singleValueContainer().decode(String.self)) ?? .idle }
}
struct Team: Codable, Hashable, Sendable { var total: Int, working: Int, waiting: Int, done: Int, failed: Int }
/// How full the context window is, in tokens. `max` only when the tool reports it.
struct ContextUse: Codable, Hashable, Sendable { var used: Double; var max: Double? = nil }
struct Agent: Codable, Identifiable, Hashable, Sendable {
    var id: String, kind: AgentKind, tool: String, title: String, doing: String, project: String, machine: String
    var state: AgentState, at: Int, canSend: Bool, canStop: Bool, approvalId: String?
    /// Set on a worker: the agent that started it. nil = a lead.
    var parentId: String? = nil, model: String? = nil, effort: String? = nil, team: Team? = nil, harness: String? = nil
    /// The chat is open in a window on the Mac, so a send would start a second copy.
    var openOnMac: Bool? = nil
    /// The name of the Crew account the chat lives on, when it has one.
    var account: String? = nil
    var context: ContextUse? = nil
    /// The owner's own mark in Crew; the tool's chat is untouched.
    var archived: Bool? = nil
    /// "full" while the owner lets this chat run without questions; show it all the time.
    var mode: String? = nil
    /// The request that started it in Crew, and the room whose work copy it runs in.
    var requestId: String? = nil, room: String? = nil
    /// "mac", "pc" or "cloud". An offline computer keeps its last chats: offline, with when it was last seen.
    var `where`: String? = nil, offline: Bool? = nil, seenAt: Int? = nil
    /// A cloud chat: where "Open in Claude" goes.
    var url: String? = nil
    /// A message can be written while it answers; how many are waiting.
    var canQueue: Bool? = nil, queued: Int? = nil
    /// Words can go into the running answer. Without it, offer "stop and send now" while `canStop`.
    var canSteer: Bool? = nil
    /// "any": from any message. "end": only from the end. nil: not offered. `forkedFrom`: the chat it came from.
    var canFork: String? = nil, forkedFrom: String? = nil
    /// "Also in the Claude app": "off", "on" (reachable there now) or "away". nil: not offered for this chat.
    var claudeApp: String? = nil
    var date: Date { Date(timeIntervalSince1970: Double(at) / 1000) }
    /// The pinned agent that knows everything.
    var isChief: Bool { id == "chief" }
}
struct Choice: Codable, Hashable, Sendable { var label: String; var description: String? }
struct Question: Codable, Hashable, Sendable { var question: String; var header: String?; var multiSelect: Bool; var options: [Choice] }
struct Approval: Codable, Identifiable, Hashable, Sendable {
    var id: String, agentId: String?, project: String, title: String, detail: String, note: String?
    var truncated: Bool, at: Int, questions: [Question]?
    var plan: Bool? = nil
}
struct Machine: Codable, Hashable, Sendable { var name: String; var connected: Bool; var note: String? }
struct HarnessModel: Codable, Identifiable, Hashable, Sendable { var id: String; var name: String; var efforts: [String]; var effort: String? }
/// How much a session may do on its own: "ask", "edits" or "full". Only the modes the tool has.
struct HarnessMode: Codable, Identifiable, Hashable, Sendable { var id: String; var name: String; var says: String? = nil }
struct Harness: Codable, Identifiable, Hashable, Sendable {
    var id: String, name: String, ready: Bool, why: String?, models: [HarnessModel], restingUntil: Int?
    var modes: [HarnessMode]? = nil
}
struct HarnessList: Codable, Sendable { var harnesses: [Harness] }
enum PickScope: String, Codable, Sendable { case message, chat, project }
struct Pick: Codable, Hashable, Sendable { var harness: String; var model: String?; var effort: String? }

/// An agent is stuck on something only the person can do. The words come from the agent.
struct Hands: Codable, Identifiable, Hashable, Sendable {
    var id: String, agentId: String?, project: String, reason: String, app: String?, url: String?, at: Int, worker: String? = nil
}
struct FeedItem: Codable, Identifiable, Hashable, Sendable {
    var id: String, at: Int, kind: String, title: String, text: String?, url: String?, hasImage: Bool, w: Int?, h: Int?
    var agentId: String?, project: String, by: String, worker: String?, saved: Bool? = nil
}
struct FeedPage: Codable, Sendable { var items: [FeedItem]; var next: String? }
struct CrewState: Codable, Hashable, Sendable {
    var rev: String, at: Int, away: Bool, machines: [Machine], agents: [Agent], approvals: [Approval]
    var hands: [Hands]? = nil
    static let empty = CrewState(rev: "", at: 0, away: false, machines: [], agents: [], approvals: [])
    /// Agents nobody listed here started. A worker whose lead is missing counts as a lead, so it is never lost.
    var leads: [Agent] { let ids = Set(agents.map(\.id)); return agents.filter { a in a.parentId.map { !ids.contains($0) } ?? true } }
    func workers(of id: String) -> [Agent] { agents.filter { $0.parentId == id && $0.id != id } }
    var working: Int { agents.filter { $0.state == .working }.count }
    var waiting: Int { max(approvals.count + (hands?.count ?? 0), agents.filter { $0.state == .waiting }.count) }
    /// Projects in display order: the ones that need you first, then the most recently active.
    var projects: [(name: String, agents: [Agent])] {
        func rank(_ a: Agent) -> Int {
            if let t = a.team, a.state != .waiting { if t.waiting > 0 { return 0 }; if t.failed > 0 { return 1 } }
            return switch a.state { case .waiting: 0; case .failed: 1; case .done: 2; case .working: 3; case .idle: 4 }
        }
        return Dictionary(grouping: leads, by: \.project).map { name, list in
            (name, list.sorted { (rank($0), -$0.at, $0.id) < (rank($1), -$1.at, $1.id) })
        }.sorted { l, r in
            let a = l.1[0], b = r.1[0]
            return (rank(a), -a.at, l.0) < (rank(b), -b.at, r.0)
        }.map { (name: $0.0, agents: $0.1) }
    }
}
enum Role: String, Codable, Sendable { case you, agent, tool }
struct DiffLine: Codable, Hashable, Sendable { var sign: String; var text: String }
struct ChatMessage: Codable, Identifiable, Hashable, Sendable {
    var id: String; var role: Role; var text: String; var status: String?
    /// When it was said, in ms, when the source says so.
    var at: Int? = nil
    /// Tool rows only: tool name, first lines of the result, changed lines.
    var name: String? = nil, output: String? = nil, diff: [DiffLine]? = nil
    /// Chief only: buttons under its message. Each works once.
    var actions: [ChatAction]? = nil
    /// Chief only: "morning" is the once a day card.
    var card: String? = nil
    /// Pictures the step took, read or made (GatewayClient.picture).
    var images: [StepImage]? = nil
}
struct StepImage: Codable, Identifiable, Hashable, Sendable { var id: String; var name: String; var w: Int? = nil; var h: Int? = nil }
struct ChatAction: Codable, Identifiable, Hashable, Sendable { var id: String; var label: String }
/// Present only while the agent is working.
struct LiveTurn: Codable, Hashable, Sendable { var verb: String; var startedAt: Int; var tokens: Int?; var model: String?; var queued: Int? }
struct Chat: Codable, Sendable { var agent: String; var messages: [ChatMessage]; var rev: String? = nil; var live: LiveTurn? = nil; var queued: [QueuedMessage]? = nil }
/// Waiting for the answer to end. `failed`: why it did not go out; editing tries again.
struct QueuedMessage: Codable, Identifiable, Hashable, Sendable {
    var id: String; var text: String; var at: Int; var failed: String? = nil; var sending: Bool? = nil; var files: Int? = nil
    var names: [String]? = nil, images: [StepImage]? = nil, uncertain: Bool? = nil
    #if os(macOS)
    /// Only until the first server snapshot supplies preview IDs.
    var localFiles: [Attachment] = []
    private enum CodingKeys: String, CodingKey { case id, text, at, failed, sending, files, names, images, uncertain }
    #endif
}
struct VoiceDraft: Codable, Sendable { var transcript: String; var kind: String; var agentId: String?; var text: String; var say: String? }
struct Draft: Codable, Sendable { var agentId: String; var text: String }
struct Brief: Codable, Sendable { var text: String; var at: Int }

struct Pairing: Codable, Equatable, Sendable {
    var v: Int, urls: [URL], token: String, fp: String, name: String
    init?(link: String) {
        guard let c = URLComponents(string: link.trimmingCharacters(in: .whitespacesAndNewlines)), c.scheme == "crew", c.host == "pair",
              var s = c.queryItems?.first(where: { $0.name == "d" })?.value else { return nil }
        s = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        s += String(repeating: "=", count: (4 - s.count % 4) % 4)
        guard let data = Data(base64Encoded: s), let p = try? JSONDecoder().decode(Pairing.self, from: data),
              p.v == 1, !p.urls.isEmpty, p.urls.allSatisfy({ $0.scheme == "https" }), p.fp.count == 64, !p.token.isEmpty else { return nil }
        self = p
    }
}

struct LimitWindow: Codable, Hashable, Sendable { var name: String; var used: Double; var resetsAt: Int? }
struct ToolLimit: Codable, Identifiable, Hashable, Sendable { var id: String; var windows: [LimitWindow]; var state: String; var why: String? }
struct Limits: Codable, Hashable, Sendable { var at: Int; var tools: [ToolLimit] }
