// What one does with a message (docs/SIMPLE.md 30), on a long press: copy, send it again, fork, undo.
// The routes and words are the Mac's (desktop/Sources/MessageActions.swift, ForkQueue.swift, UndoTurn.swift).
import SwiftUI

struct UndoFile: Decodable, Hashable, Sendable { var path: String; var action: String }
struct UndoLook: Decodable, Sendable { var available: Bool; var turn: String? = nil; var files: [UndoFile]? = nil; var kept: [String]? = nil }
struct UndoDone: Decodable, Sendable { var restored: [String]; var kept: [String]; var undo: String }

extension GatewayClient {
    func undoLook(agent: String, text: String, at: Int?) async throws -> UndoLook {
        var query = [URLQueryItem(name: "agent", value: agent), URLQueryItem(name: "text", value: String(text.prefix(300)))]
        if let at { query.append(.init(name: "at", value: String(at))) }
        return try await get("v1/chat/undo", query: query, timeout: 60)
    }
    func undo(agent: String, turn: String) async throws -> UndoDone {
        struct Body: Encodable { var agent, turn: String }
        return try await post("v1/chat/undo", json: Body(agent: agent, turn: turn), timeout: 60)
    }
}

extension Agent {
    /// Words can be written to it from here.
    var takesWords: Bool { openOnMac != true && (canSend || canQueue == true || state == .working) }
}

extension AppModel {
    /// A second chat from here (or from `message`). Answers with its id once the Mac names it.
    func fork(_ agent: String, from message: String?) async throws -> String {
        guard !demo, let client = CrewStore.shared.client else { throw CrewError(message: "Not paired with your Mac.") }
        let started = try await client.fork(agent: agent, messageId: message, requestId: UUID())
        var since = "0"
        for _ in 0..<120 {
            let result = try await client.job(id: started, since: since, wait: 10)
            if result.state == "failed" { throw CrewError(message: result.error ?? "It could not be forked.") }
            if let id = result.agentId, !id.isEmpty { return id }
            if result.state == "done" { throw CrewError(message: "The fork shows up under its project in a moment.") }
            since = result.rev ?? String(result.lines.count)
            try await Task.sleep(for: .milliseconds(500))
        }
        throw CrewError(message: "It takes too long to fork.")
    }
}

/// The long press on a message.
struct MessageMenu: ViewModifier {
    var message: ChatMessage
    var agent: Agent?
    /// The person's words this answer replied to.
    var asked: String? = nil
    var last: Bool
    var fork: (String) -> Void
    var undo: (ChatMessage) -> Void
    var model = AppModel.shared

    private var mine: Bool { message.role == .you }

    func body(content: Content) -> some View {
        content.contextMenu {
            Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = message.text }
            if let agent, agent.takesWords {
                if mine {
                    Button("Edit and send again", systemImage: "pencil") { model.takeBack(agent.id, message.text, []) }
                } else if let asked {
                    Button("Try again", systemImage: "arrow.clockwise") { model.say(asked, to: agent.id) }
                }
            }
            if let agent, agent.canFork == "any" || (agent.canFork == "end" && last) {
                Button("Fork from here", systemImage: "arrow.triangle.branch") { fork(message.id) }
            }
            if mine, let agent, !agent.isChief {
                Button("Undo from here", systemImage: "arrow.uturn.backward") { undo(message) }
            }
        }
    }
}

/// The files that turn and the ones after it changed, listed first, put back on a yes; that can be taken back too.
struct UndoSheet: View {
    var agent: String
    var message: ChatMessage
    var model = AppModel.shared
    @Environment(\.dismiss) private var dismiss
    @State private var look: UndoLook?
    @State private var done: UndoDone?
    @State private var working = false
    @State private var error: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text("Undo from here").font(Dial.text(.title3)).accessibilityAddTraits(.isHeader)
                if let done {
                    list("Put back", done.restored)
                    list("Left as they are", done.kept)
                } else if let look, look.available {
                    list("These go back", (look.files ?? []).map { "\($0.path), \($0.action)" })
                    list("Left as they are", look.kept ?? [])
                } else if look != nil {
                    Text("Nothing to undo from here.").foregroundStyle(Clean.dim)
                } else if error == nil {
                    Text("Looking what changed…").foregroundStyle(Clean.dim)
                }
                CleanError(text: error)
                if done != nil || look?.available == true {
                    Button { go() } label: {
                        Text(working ? "Working…" : done == nil ? "Undo these changes" : "Take it back").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(CleanButtonStyle(primary: done == nil))
                    .disabled(working)
                }
                Button { dismiss() } label: { Text("Close").frame(maxWidth: .infinity) }.buttonStyle(CleanButtonStyle())
            }
            .padding(24)
        }
        .presentationDetents([.medium, .large])
        .presentationBackground(Dial.page)
        .task {
            guard let client = CrewStore.shared.client, !model.demo else { error = "Not paired with your Mac."; return }
            do { look = try await client.undoLook(agent: agent, text: message.text, at: message.at) }
            catch { self.error = error.localizedDescription }
        }
    }

    @ViewBuilder private func list(_ title: String, _ paths: [String]) -> some View {
        if !paths.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                ForEach(paths, id: \.self) { Text($0).font(Dial.text(.subheadline)).lineLimit(2).truncationMode(.middle) }
            }
        }
    }

    private func go() {
        guard let client = CrewStore.shared.client, let turn = done?.undo ?? look?.turn else { return }
        working = true
        error = nil
        Task {
            defer { working = false }
            do {
                if done == nil { done = try await client.undo(agent: agent, turn: turn) }
                else { _ = try await client.undo(agent: agent, turn: turn); dismiss() }
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
