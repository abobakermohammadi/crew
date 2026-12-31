// Writing never stops (docs/SIMPLE.md 26, 27): what waits on the Mac for the answer to end, half-written words
// that survive quitting, and the "/" list. The Mac's WaitingRow.swift, Drafts.swift and SlashList.swift are the model.
import SwiftUI

/// The server owns the message. Asking again never makes another turn.
private struct QueueNow: Encodable {
    let agent, id: String
    let interrupt: Bool
    let now = true
}

extension AppModel {
    /// Sends what waits into the running answer, or stops the answer and sends it.
    func sendWaiting(_ waiting: QueuedMessage, in agent: Agent) async throws {
        guard !demo else { queued[agent.id]?.removeAll { $0.id == waiting.id }; return }
        guard let client = CrewStore.shared.client else { throw CrewError(message: "Not paired with your Mac.") }
        let _: SendResult = try await client.post("v1/queue", json: QueueNow(agent: agent.id, id: waiting.id, interrupt: agent.canSteer != true), timeout: 180)
        queued[agent.id]?.removeAll { $0.id == waiting.id }
    }

    /// Takes a waiting message back. With `change`, its words and pictures return to the field.
    func unqueue(_ waiting: QueuedMessage, in chat: String, change: Bool) async throws {
        var files: [Attachment] = []
        if !demo {
            guard let client = CrewStore.shared.client else { throw CrewError(message: "Not paired with your Mac.") }
            // Every original first: if one can't be read, the message stays where it is.
            if change, let count = waiting.files, count > 0 {
                guard let names = waiting.names, names.count == count, count <= Attachment.maxCount else {
                    throw CrewError(message: "Crew couldn’t get the attachments back. The message is still waiting.")
                }
                for (index, name) in names.enumerated() {
                    let data: Data = try await client.get("v1/queue/file", query: [
                        .init(name: "agent", value: chat), .init(name: "id", value: waiting.id), .init(name: "index", value: String(index)),
                    ], timeout: 90)
                    files.append(Attachment(name: name, data: data))
                }
            }
            try await client.queue(agent: chat, id: waiting.id, remove: true, edit: change)
        }
        queued[chat]?.removeAll { $0.id == waiting.id }
        if change { takeBack(chat, waiting.text, files) }
    }

    /// The words go into the running answer where the tool can do that, else the answer is stopped for them.
    func sendNow(_ text: String, to agent: Agent) async throws -> SendResult {
        guard !demo else { say(text, to: agent.id); return SendResult(ok: true) }
        guard let client = CrewStore.shared.client else { throw CrewError(message: "Not paired with your Mac.") }
        return try await client.send(agent: agent.id, text: text, requestId: UUID(),
                                                  steer: agent.canSteer == true, interrupt: agent.canSteer != true)
    }
}

/// A message waiting for the answer to end: change it, remove it, or send it now.
struct WaitingRow: View {
    var agent: Agent
    var waiting: QueuedMessage
    var model = AppModel.shared
    @State private var doing: String?
    @State private var error: String?

    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            if !waiting.text.isEmpty { YouBubble(text: waiting.text).opacity(0.55) }
            if let count = waiting.files, count > 0 {
                Label(waiting.names?.joined(separator: ", ") ?? "\(count) attached", systemImage: "paperclip")
                    .font(Dial.text(.footnote)).foregroundStyle(Clean.dim).lineLimit(2)
            }
            Text(doing ?? (waiting.sending == true ? "Sending…" : waiting.failed ?? "Goes out after this answer"))
                .font(Dial.text(.footnote)).foregroundStyle(waiting.failed != nil && doing == nil ? Dial.red : Clean.dim)
                .multilineTextAlignment(.trailing)
            CleanError(text: error)
            if doing == nil && waiting.sending != true {
                ButtonRow {
                    if waiting.uncertain != true {
                        if agent.canSteer == true || agent.canStop {
                            Button(agent.canSteer == true ? "Send now" : "Stop and send now") {
                                run("Sending…") { try await model.sendWaiting(waiting, in: agent) }
                            }
                        }
                        Button("Change") { run("Getting it back…") { try await model.unqueue(waiting, in: agent.id, change: true) } }
                    }
                    Button("Remove") { run("Removing…") { try await model.unqueue(waiting, in: agent.id, change: false) } }
                }
                .buttonStyle(CleanButtonStyle())
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }

    private func run(_ words: String, _ work: @escaping @MainActor () async throws -> Void) {
        guard doing == nil else { return }
        doing = words
        error = nil
        Task { @MainActor in
            defer { doing = nil }
            do { try await work() } catch { self.error = error.localizedDescription }
        }
    }
}

/// Half-written words survive quitting: one small file in the app's own folder, locked while the iPhone is.
@MainActor enum PhoneDrafts {
    private static var url: URL { URL.applicationSupportDirectory.appending(path: "drafts.json") }
    private static var pending: [String: String]?
    private static var waiting: Task<Void, Never>?

    /// A chat that is still starting has no name to come back to.
    nonisolated static func worth(_ drafts: [String: String]) -> [String: String] {
        drafts.filter { !$0.key.hasPrefix("new:") && !$0.value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }

    static func read() -> [String: String] {
        guard let data = try? Data(contentsOf: url) else { return [:] }
        return (try? JSONDecoder().decode([String: String].self, from: data)) ?? [:]
    }

    /// Written a moment after the typing pauses.
    static func keep(_ drafts: [String: String]) {
        pending = worth(drafts)
        waiting?.cancel()
        waiting = Task {
            try? await Task.sleep(for: .milliseconds(400))
            if !Task.isCancelled { flush() }
        }
    }

    static func flush() {
        guard let drafts = pending, let data = try? JSONEncoder().encode(drafts) else { return }
        pending = nil
        try? FileManager.default.createDirectory(at: URL.applicationSupportDirectory, withIntermediateDirectories: true)
        try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}

/// What "/" offers: by name, names that start with it first; else by what the help says.
enum Slash {
    static func query(_ text: String) -> String? {
        guard text.hasPrefix("/") else { return nil }
        let rest = text.dropFirst()
        return rest.contains(where: \.isWhitespace) ? nil : String(rest)
    }

    static func filter(_ all: [SlashCommand], _ query: String) -> [SlashCommand] {
        let needle = query.lowercased()
        guard !needle.isEmpty else { return all }
        let named = all.filter { $0.name.lowercased().hasPrefix(needle) }
            + all.filter { !$0.name.lowercased().hasPrefix(needle) && $0.name.lowercased().contains(needle) }
        return named.isEmpty ? all.filter { ($0.about + " " + ($0.hint ?? "")).lowercased().contains(needle) } : named
    }

    /// A hint in angle brackets, or a plain one, wants words; one in square brackets may be left out.
    static func needsWords(_ command: SlashCommand) -> Bool {
        guard let hint = command.hint?.trimmingCharacters(in: .whitespaces), !hint.isEmpty else { return false }
        return hint.contains("<") || !hint.hasPrefix("[")
    }
}

/// The small list above the field, with what this tool really has.
struct SlashMenu: View {
    var agent: Agent
    var text: String
    var pick: (SlashCommand) -> Void
    var model = AppModel.shared
    @State private var all: [SlashCommand] = []

    var body: some View {
        let found = Slash.query(text).map { Slash.filter(all, $0) } ?? []
        Group {
            if !found.isEmpty {
                ScrollView {
                    VStack(spacing: 0) {
                        ForEach(found, id: \.self) { command in
                            Button { pick(command) } label: {
                                VStack(alignment: .leading, spacing: 1) {
                                    Text("/" + command.name + (command.hint.map { " " + $0 } ?? "")).font(Dial.text(.subheadline).weight(.semibold)).lineLimit(1)
                                    if !command.about.isEmpty { Text(command.about).font(Dial.text(.footnote)).foregroundStyle(Clean.dim).lineLimit(1) }
                                }
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).padding(.horizontal, 14)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(PressStyle())
                        }
                    }
                    .padding(.vertical, 4)
                }
                .frame(height: min(240, CGFloat(found.count) * 46 + 8))
                .background(Dial.raised, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                .accessibilityElement(children: .contain)
                .accessibilityLabel("Slash commands")
            }
        }
        // Read when "/" is typed, not before.
        .task(id: "\(agent.id) \(Slash.query(text) != nil)") {
            guard Slash.query(text) != nil, !Outgoing.isProvisional(agent.id) else { return }
            let tour = SlashCommand(name: "tour", about: "Show Alfred's welcome tour", source: "built in")
            if model.demo {
                all = [SlashCommand(name: "compact", about: "Make room in this chat", source: "built in"),
                       SlashCommand(name: "goal", about: "Set what this chat works towards", hint: "<goal>", source: "built in"),
                       tour]
            } else {
                let loaded = (try? await CrewStore.shared.client?.commands(agent: agent.id))?.commands ?? []
                all = loaded.contains(where: { $0.name == "tour" }) ? loaded : loaded + [tour]
            }
        }
    }
}
