// Codex and Claude accounts (GET/POST /v1/logins). The Mac and the iPhone share this; nothing is stored here,
// and no password, mail code or token ever passes through an app.
import Foundation

struct LoginAccount: Decodable, Identifiable, Hashable, Sendable {
    var id: String, tool: String, label: String, name: String, state: String, signedIn: Bool
    var email: String? = nil, color: String? = nil
    var windows: [LimitWindow] = []
    /// "orca" (managed by Orca) or "mac" (the normal login): only Use, Name and Hide. nil: Crew's own.
    var source: String? = nil
    var asOf: Int? = nil, resumeAt: Int? = nil
    /// Skills of yours that stayed behind (links leading elsewhere, hooks, too big).
    var skillsLeft: [String]? = nil
    var left: String? {
        guard let skillsLeft, !skillsLeft.isEmpty else { return nil }
        return "\(skillsLeft.count) skill\(skillsLeft.count == 1 ? "" : "s") not copied: " + skillsLeft.prefix(3).joined(separator: ", ") + (skillsLeft.count > 3 ? "…" : "")
    }

    /// The two lines on a row: the 5 hour and the weekly window, else whatever there is.
    var lines: [LimitWindow] { Array(windows.prefix(2)) }
    var back: String? {
        guard let resumeAt else { return nil }
        let minutes = max(1, (resumeAt / 1000 - Int(Date.now.timeIntervalSince1970)) / 60)
        return minutes >= 1440 ? "Back in \(minutes / 1440) d \(minutes % 1440 / 60) h"
            : minutes >= 60 ? "Back in \(minutes / 60) h \(minutes % 60) min" : "Back in \(minutes) min"
    }
}

/// A sign-in that is under way, or how it just ended.
struct LoginPending: Decodable, Identifiable, Hashable, Sendable {
    var id: String, tool: String, state: String
    var url: String? = nil, code: String? = nil, why: String? = nil, email: String? = nil
    var text: String {
        switch state {
        case "waiting": "Waiting for the browser…"
        case "confirm": why ?? "Use this sign-in?"
        case "swapping": "Putting it in place…"
        case "signed_in": "Signed in as \(email ?? "your account")"
        case "cancelled": "Cancelled"
        case "timed_out": "Timed out. Try again."
        default: why ?? "The sign-in did not finish."
        }
    }
}

struct Logins: Decodable, Sendable {
    struct Defaults: Decodable, Sendable { var codex: String, claude: String; var byAgent: [String: String]? = nil }
    var accounts: [LoginAccount], pending: [LoginPending], defaults: Defaults
    struct Hidden: Decodable, Identifiable, Hashable, Sendable { var id: String, tool: String, label: String }
    /// Linked accounts the owner hid ("show" brings one back).
    var hidden: [Hidden]? = nil

    static let tools = [("codex", "Codex"), ("claude", "Claude")]
    func fixed(_ account: LoginAccount) -> Bool { (account.tool == "codex" ? defaults.codex : defaults.claude) == account.id }
    var waiting: Bool { pending.contains { ["waiting", "confirm", "swapping"].contains($0.state) } }
    /// The tool is fixed to an account that is no longer there: new chats stop until the owner chooses.
    func gone(_ tool: String) -> Bool {
        let id = tool == "codex" ? defaults.codex : defaults.claude
        return id != "auto" && !accounts.contains { $0.id == id }
    }
    /// How long to wait before looking again, while somebody looks.
    var pause: Duration { waiting ? .seconds(2) : accounts.contains { $0.windows.isEmpty } ? .seconds(6) : .seconds(30) }
}

struct LoginChange: Encodable, Sendable {
    var what: String
    var tool: String? = nil, id: String? = nil, name: String? = nil, color: String? = nil, account: String? = nil
    var device: Bool? = nil, confirm: Bool? = nil, chat: String? = nil, useAll: Bool? = nil, clear: Bool? = nil
    enum CodingKeys: String, CodingKey { case what = "do", tool, id, name, color, account, device, confirm, chat, useAll, clear }
}

extension GatewayClient {
    func logins() async throws -> Logins { try await get("v1/logins") }
    /// Every change answers with the new list.
    func logins(_ change: LoginChange) async throws -> Logins { try await post("v1/logins", json: change, timeout: 45) }
}
