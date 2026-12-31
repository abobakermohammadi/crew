// The slash commands a chat or a new chat really has: what GET /v1/chat/commands returns.
import Foundation

struct SlashCommand: Decodable, Hashable, Sendable { var name: String; var about: String; var hint: String? = nil; var source: String }
struct SlashCommands: Decodable, Sendable { var commands: [SlashCommand]; var note: String? = nil }

extension GatewayClient {
    /// The slash commands of a chat, or of a new one (`harness`, `project`). Send "/name …" as a message.
    func commands(agent: String? = nil, harness: String? = nil, project: String? = nil) async throws -> SlashCommands {
        let query = [("agent", agent), ("harness", harness), ("project", project)].compactMap { k, v in v.map { URLQueryItem(name: k, value: $0) } }
        return try await get("v1/chat/commands", query: query, timeout: 90)
    }
}
