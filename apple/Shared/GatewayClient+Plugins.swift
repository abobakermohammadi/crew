import Foundation

// The phone and watch already poll CrewState and answer through v1/answer.
// The entire plugin request is in detail. Management stays on the local Mac.
extension GatewayClient {
    func pluginApprovals() async throws -> [Approval] {
        try await state(since: nil, wait: 0).approvals.filter { $0.id.hasPrefix("plugin-") }
    }

    func answerPlugin(_ item: Approval, allow: Bool) async throws {
        guard item.id.hasPrefix("plugin-"), !allow || (!item.truncated && !item.detail.isEmpty) else {
            throw CrewError(message: "Open the complete request in Crew.")
        }
        try await answer(approval: item.id, allow: allow, answers: nil)
    }

    #if os(macOS)
    func plugins() async throws -> PluginList { try await get("v1/plugins") }

    func changePlugin(_ change: PluginChange) async throws -> PluginList {
        guard pairing.urls.count == 1, pairing.urls.first?.host == "127.0.0.1" else {
            throw CrewError(message: "Manage plugins on this Mac.")
        }
        return try await post("v1/plugins", json: change)
    }
    #endif
}

#if os(macOS)
struct PluginList: Decodable, Sendable {
    struct Item: Decodable, Identifiable, Sendable {
        let id, name, url, summary: String
        let linked, failed, needsKey, waiting: Bool?
        let source, error: String?
        let agents, projects, rooms, chats: [String]?
    }
    let plugins: [Item]
    let agents: [String]
    let approvals: [Approval]
}

struct PluginChange: Encodable, Sendable {
    var action, id: String
    var agent, project, chat, room, key: String?
    var on: Bool?
}
#endif
