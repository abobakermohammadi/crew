// Sending is instant (docs/SIMPLE.md 20): what was said stands in the chat at once, waits its turn, and a new
// chat has its page before the tool has answered. Shared by the Mac and the iPhone; no views, nothing stored.
import Foundation
import Observation

/// What a new chat is started with, kept so that "Try again" asks for exactly the same.
struct NewChat: Equatable, Sendable {
    var project: String
    var projectName: String
    var place: String
    var pick: Pick
    /// Shown while it starts: "Claude".
    var tool: String
    var mode: String? = nil
    var account: String? = nil
    var confirmCloud = false
    var folder: String? = nil
}

struct OutgoingMessage: Identifiable, Equatable, Sendable {
    /// `sent`: the server has it, the transcript does not show it yet.
    enum State: Equatable, Sendable { case waiting, sending, sent, failed(String) }
    /// The request id: the same on every try, so nothing is ever sent twice.
    var id = UUID()
    var chat: String
    var text: String
    var files: [Attachment] = []
    /// Rooms only: who it is for.
    var to: [String]? = nil
    var state: State = .waiting
    var at = Date()
    /// Set on the first message of a new chat.
    var new: NewChat? = nil
    /// How often the transcript already had these words when this was sent.
    var seenBefore = 0
}

/// A chat that has its page before the tool has answered.
struct StartingChat: Identifiable, Equatable, Sendable {
    /// "new:<uuid>" until the real chat takes over.
    let id: String
    var new: NewChat
    var title: String
    /// One quiet line: "Starting Claude…", "Reading…".
    var line: String
    var real: String? = nil
    /// The chats that were there before, so a new one can be told apart.
    var known: Set<String>
    var at = Date()
}

/// Thrown by a route when the chat cannot take it just yet: the message keeps waiting.
struct OutgoingNotYet: Error {}

/// How the app really sends. The Mac and the iPhone each have their own.
@MainActor protocol OutgoingRoute: AnyObject {
    /// True when the transcript shows it already, so the outgoing copy can go at once.
    func deliver(_ message: OutgoingMessage) async throws -> Bool
    /// Starts the chat with this first message. `report` says what is going on, and the chat's id as soon as
    /// it is known. Returns the id, or nil when the server did not name one.
    func begin(_ new: NewChat, message: OutgoingMessage, report: @escaping @MainActor (_ line: String?, _ chat: String?) -> Void) async throws -> String?
}

@MainActor @Observable final class Outgoing {
    private(set) var messages: [OutgoingMessage] = []
    private(set) var starting: [StartingChat] = []
    @ObservationIgnored weak var route: (any OutgoingRoute)?
    /// The real chat takes over: move the page and the drafts from the first id to the second.
    @ObservationIgnored var became: ((String, String) -> Void)?
    @ObservationIgnored private var busy = Set<String>()
    @ObservationIgnored private var work: [UUID: Task<Void, Never>] = [:]
    /// Which chat a first id turned into; a message may be gone before its sending is through.
    @ObservationIgnored private var turned: [String: String] = [:]
    @ObservationIgnored var pause: Duration = .seconds(2)

    nonisolated static func isProvisional(_ id: String) -> Bool { id.hasPrefix("new:") }

    func messages(_ chat: String) -> [OutgoingMessage] { messages.filter { $0.chat == chat } }
    /// By the provisional or the real id.
    func starting(_ chat: String) -> StartingChat? { starting.first { $0.id == chat || $0.real == chat } }

    /// `seen`: the person's messages the transcript shows now.
    func send(_ text: String, files: [Attachment] = [], to chat: String, recipients: [String]? = nil, seen: [String] = []) {
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !files.isEmpty else { return }
        var message = OutgoingMessage(chat: chat, text: text, files: files, to: recipients)
        message.seenBefore = Self.count(text, in: seen) + messages(chat).filter { $0.text == text }.count
        messages.append(message)
        pump(chat)
    }

    nonisolated static func canStart(_ text: String, files: [Attachment]) -> Bool {
        !files.isEmpty || !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// The page to open at once.
    @discardableResult
    func start(_ new: NewChat, text: String, files: [Attachment] = [], known: Set<String>) -> String? {
        guard Self.canStart(text, files: files) else { return nil }
        let title = text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? (files.first?.name ?? "Picture") : text
        let id = "new:" + UUID().uuidString
        starting.append(StartingChat(id: id, new: new, title: String(title.prefix(60)), line: "Starting \(new.tool)…", known: known))
        messages.append(OutgoingMessage(chat: id, text: text, files: files, new: new))
        pump(id)
        return id
    }

    /// The same request again. With changes to a new chat (another account) it is a new request.
    func retry(_ id: UUID, with new: NewChat? = nil) {
        guard let i = messages.firstIndex(where: { $0.id == id }), case .failed = messages[i].state else { return }
        if let new, new != messages[i].new {
            messages[i].new = new
            messages[i].id = UUID()
            if let s = starting.firstIndex(where: { $0.id == messages[i].chat || $0.real == messages[i].chat }) { starting[s].new = new }
        }
        messages[i].state = .waiting
        if let s = starting.firstIndex(where: { $0.id == messages[i].chat }) { starting[s].line = "Starting \(starting[s].new.tool)…" }
        pump(messages[i].chat)
    }

    /// Takes a failed message back for the field. A chat that never started goes with it,
    /// and what waited behind its first message comes back too.
    func edit(_ id: UUID) -> (chat: String, text: String, files: [Attachment])? {
        guard let message = messages.first(where: { $0.id == id }), case .failed = message.state else { return nil }
        if Self.isProvisional(message.chat) {
            let all = messages(message.chat)
            messages.removeAll { $0.chat == message.chat }
            starting.removeAll { $0.id == message.chat }
            return (message.chat, all.map(\.text).joined(separator: "\n\n"), all.flatMap(\.files))
        }
        messages.removeAll { $0.id == id }
        pump(message.chat)
        return (message.chat, message.text, message.files)
    }

    /// The transcript was read: what it shows now needs no copy, also when the server has not yet said that
    /// the sending is through (a new chat shows its first words seconds before that).
    func arrived(_ chat: String, userTexts: [String], queuedIDs: Set<String> = []) {
        // The queue snapshot can acknowledge a POST whose reply was lost, even after a timeout.
        if !queuedIDs.isEmpty {
            messages.removeAll { $0.chat == chat && queuedIDs.contains($0.id.uuidString) }
            pump(chat)
        }
        guard messages.contains(where: { $0.chat == chat && ($0.state == .sent || $0.state == .sending) }) else { return }
        messages.removeAll { m in
            guard m.chat == chat, m.state == .sent || m.state == .sending else { return false }
            return Self.count(m.text, in: userTexts) > m.seenBefore || (m.state == .sent && Date().timeIntervalSince(m.at) > 120)
        }
    }

    /// Every new state from the server: find chats the server did not name, and let real ones take over.
    func seen(_ agents: [Agent]) {
        for chat in starting where chat.real == nil {
            // The server names the request on the chat it made: that is the one, at once, so it never stands
            // in the list next to its own placeholder.
            let requests = Set(messages.filter { $0.chat == chat.id }.map { $0.id.uuidString.lowercased() })
            if let named = agents.first(where: { a in a.requestId.map { requests.contains($0.lowercased()) } ?? false }) {
                bind(chat.id, to: named.id)
                continue
            }
            // A chat named for another request is never ours. Don't guess between unnamed candidates.
            guard messages.contains(where: { $0.chat == chat.id && $0.state == .sent && $0.new != nil }) else { continue }
            let taken = Set(starting.compactMap(\.real))
            let place = chat.new.place == "windows" ? "pc" : chat.new.place
            let found = agents.filter { a in
                a.requestId == nil && (a.where == nil || a.where == place)
                    && !chat.known.contains(a.id) && !taken.contains(a.id) && a.parentId == nil && a.project == chat.new.projectName
                    && Self.sameTool(a, chat.new.pick.harness)
            }
            if found.count == 1 { bind(chat.id, to: found[0].id) }
        }
        let ids = Set(agents.map(\.id))
        starting.removeAll { chat in chat.real.map { real in ids.contains(real) && !messages.contains { $0.chat == real && $0.new != nil && $0.state != .sent } } ?? false }
    }

    /// For tests: everything that is under way.
    func settle() async {
        while let task = work.values.first { await task.value }
    }

    nonisolated static func sameTool(_ a: Agent, _ harness: String) -> Bool {
        (a.harness.map { $0 == harness || ($0 == "agy" && harness == "antigravity") } ?? false)
            || a.kind.rawValue == harness || a.tool.lowercased().replacingOccurrences(of: " ", with: "").hasPrefix(harness)
    }
    /// Attachments add their names or paths to what the transcript shows, so it is "begins with".
    nonisolated static func count(_ text: String, in said: [String]) -> Int {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return words.isEmpty ? said.count : said.filter { $0.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix(words) }.count
    }

    private func bind(_ provisional: String, to real: String) {
        guard let s = starting.firstIndex(where: { $0.id == provisional }), starting[s].real == nil else { return }
        starting[s].real = real
        turned[provisional] = real
        for i in messages.indices where messages[i].chat == provisional { messages[i].chat = real }
        if busy.remove(provisional) != nil { busy.insert(real) }
        became?(provisional, real)
        pump(real)
    }

    /// One at a time and in order for each chat; a failed one holds those behind it.
    private func pump(_ chat: String) {
        guard !busy.contains(chat), let next = messages.first(where: { $0.chat == chat && $0.state != .sent }), next.state == .waiting else { return }
        // Nothing can go to a chat that has no id yet, except the message that starts it.
        if Self.isProvisional(chat) && next.new == nil { return }
        guard let route else { return }
        busy.insert(chat)
        set(next.id, .sending)
        let key = UUID()
        work[key] = Task { [weak self] in
            await self?.run(next, on: route)
            self?.work[key] = nil
        }
    }

    private func run(_ message: OutgoingMessage, on route: any OutgoingRoute) async {
        defer {
            let chat = turned[message.chat] ?? message.chat
            busy.remove(chat)
            pump(chat)
        }
        do {
            // A chat that was already named is written to, never started a second time.
            if let new = message.new, Self.isProvisional(message.chat) {
                let provisional = message.chat
                let real = try await route.begin(new, message: message) { [weak self] line, named in
                    guard let self, let s = starting.firstIndex(where: { $0.id == provisional }) else { return }
                    if let line, !line.isEmpty { starting[s].line = line }
                    if let named, !named.isEmpty { bind(provisional, to: named) }
                }
                set(message.id, .sent)
                if let real, !real.isEmpty { bind(provisional, to: real) }
            } else {
                while true {
                    do {
                        if try await route.deliver(message) { messages.removeAll { $0.id == message.id } }
                        else { set(message.id, .sent) }
                        return
                    } catch is OutgoingNotYet {
                        try await Task.sleep(for: pause)
                        if Date().timeIntervalSince(message.at) > 6 * 3600 { throw CrewError(message: "The chat did not take it.") }
                    }
                }
            }
        } catch {
            set(message.id, .failed(error.localizedDescription))
        }
    }

    private func set(_ id: UUID, _ state: OutgoingMessage.State) {
        if let i = messages.firstIndex(where: { $0.id == id }) { messages[i].state = state }
    }
}
