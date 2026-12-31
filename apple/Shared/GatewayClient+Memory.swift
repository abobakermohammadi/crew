// What Alfred knows about the owner. Kept on the Mac; the apps never store a copy.
import Foundation

struct AlfredMemory: Decodable, Sendable {
    struct Item: Decodable, Identifiable, Hashable, Sendable {
        /// kind: fact, rule, preference or skill (a recipe).
        var id: String, kind: String, body: String
        var date: String? = nil, chat: String? = nil
    }
    var paused: Bool, profile: String, items: [Item], pending: [Item]
}

extension GatewayClient {
    func alfredMemory() async throws -> AlfredMemory { try await get("v1/chief/memory") }

    /// Every change answers with the new list. A corrected entry gets a new id.
    func alfredMemory(_ action: String, id: String? = nil, body: String? = nil, paused: Bool? = nil) async throws -> AlfredMemory {
        struct Body: Encodable { var action: String, id: String?, body: String?, paused: Bool? }
        return try await post("v1/chief/memory", json: Body(action: action, id: id, body: body, paused: paused))
    }
}
