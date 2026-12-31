#if DEBUG
import Foundation

/// A scripted session for `-demo` that plays like a live agent: types, runs tools, shows a diff, asks approval.
@MainActor final class DemoSession {
    private var chats = Demo.chats
    private var live: [String: LiveTurn] = [:]
    private var revs: [String: Int] = [:]
    private var played = false
    /// Shows or removes the scripted agent's approval.
    var asking: (Bool) -> Void = { _ in }

    private static let agent = "a1"

    private var now: Int { Int(Date.now.timeIntervalSince1970 * 1000) }

    private func changed(_ id: String) { revs[id, default: 0] += 1 }

    private func put(_ message: ChatMessage, in id: String) {
        if let i = chats[id, default: []].firstIndex(where: { $0.id == message.id }) { chats[id]?[i] = message }
        else { chats[id, default: []].append(message) }
        changed(id)
    }

    private func turn(_ id: String, _ verb: String?, tokens: Int = 0) {
        live[id] = verb.map { LiveTurn(verb: $0, startedAt: live[id]?.startedAt ?? now, tokens: tokens, model: "opus", queued: nil) }
        changed(id)
    }

    func chat(_ id: String, since: String?, wait: Int) async throws -> Chat {
        if id == Self.agent && !played {
            played = true
            Task { await play() }
        }
        let end = Date.now.addingTimeInterval(Double(wait))
        while since == String(revs[id, default: 0]) && Date.now < end {
            try await Task.sleep(for: .milliseconds(150))
        }
        return Chat(agent: id, messages: chats[id] ?? [], rev: String(revs[id, default: 0]), live: live[id])
    }

    private func pause(_ seconds: Double) async { try? await Task.sleep(for: .seconds(seconds)) }

    private func play() async {
        let id = Self.agent
        asking(false)
        chats[id] = []
        put(ChatMessage(id: "1", role: .you, text: "The showcase page breaks on mobile. Fix it and run the tests."), in: id)
        turn(id, "Cooking")
        await pause(0.8)
        put(ChatMessage(id: "2", role: .agent, text: "I'll look at the page first."), in: id)
        var read = ChatMessage(id: "3", role: .tool, text: "src/showcase.tsx", status: "running", name: "Read")
        put(read, in: id)
        await pause(1)
        read.status = "ok"
        read.output = "export function Showcase() {\n  return (\n    <div style={{ width: 960 }}>\n      <Grid columns={3} />\n    </div>\n  )\n}"
        put(read, in: id)
        turn(id, "Cooking", tokens: 1400)
        await pause(0.8)
        put(ChatMessage(id: "4", role: .agent,
                        text: "Found it. The grid has a **fixed width**:\n- `width: 960` never shrinks\n- three columns are too many on a phone"), in: id)
        await pause(1.2)
        put(ChatMessage(id: "5", role: .tool, text: "src/showcase.tsx", status: "ok", name: "Update", diff: [
            DiffLine(sign: "-", text: "<div style={{ width: 960 }}>"),
            DiffLine(sign: "-", text: "  <Grid columns={3} />"),
            DiffLine(sign: "+", text: "<div style={{ maxWidth: 960 }}>"),
            DiffLine(sign: "+", text: "  <Grid min={240} />"),
        ]), in: id)
        turn(id, "Testing", tokens: 3100)
        await pause(1.2)
        put(ChatMessage(id: "6", role: .tool, text: "npm test", status: "running", name: "Bash"), in: id)
        asking(true)
    }

    /// The scripted approval was answered.
    func answered(_ allow: Bool) {
        let id = Self.agent
        Task {
            await pause(0.6)
            put(ChatMessage(id: "6", role: .tool, text: "npm test", status: allow ? "ok" : "error", name: "Bash",
                            output: allow ? "✓ showcase renders\n✓ grid wraps at 390px\n✓ no horizontal scroll\n\n42 passed (3.1s)"
                                : "Denied from Crew."), in: id)
            await pause(0.8)
            put(ChatMessage(id: "7", role: .agent,
                            text: allow ? "All green. The page fits a phone now." : "Okay, I won't run it. Tell me how to check instead."), in: id)
            turn(id, nil)
        }
    }

    func say(_ text: String, to id: String) {
        put(ChatMessage(id: UUID().uuidString, role: .you, text: text), in: id)
        turn(id, "Pondering")
        Task {
            await pause(1.5)
            put(ChatMessage(id: UUID().uuidString, role: .agent, text: "On it."), in: id)
            turn(id, nil)
        }
    }

    func stop(_ id: String) { turn(id, nil) }

    func press(_ action: String) {
        for i in chats["chief", default: []].indices { chats["chief"]?[i].actions?.removeAll { $0.id == action } }
        put(ChatMessage(id: UUID().uuidString, role: .agent, text: "Done."), in: "chief")
    }
}
#endif
