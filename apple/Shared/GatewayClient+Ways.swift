// Carrying a chat on elsewhere, Crew's own names and archive marks, and the pictures of a step.
// An older gateway answers 404 and the app hides it. Not relayed to the watch.
import Foundation

/// Either a command (arguments as a list, never a shell string) or a link.
struct ChatWay: Decodable, Hashable, Sendable {
    var command: String? = nil, args: [String]? = nil, cwd: String? = nil
    /// Set for a chat on one of Crew's own accounts.
    var env: [String: String]? = nil
    var url: String? = nil
}

struct ChatWays: Decodable, Hashable, Sendable {
    var terminal: ChatWay? = nil, app: ChatWay? = nil, cloud: ChatWay? = nil, remote: ChatWay? = nil
    /// Working or open somewhere: ask to stop it before opening it a second time.
    var running: Bool? = nil
}

struct SpacePart: Decodable, Hashable, Sendable { var name: String; var tokens: Int }
/// How full the context is. `parts` add up to `total`; they are estimated, and empty when unknown.
struct ChatSpace: Decodable, Hashable, Sendable {
    var total: Int
    var max: Int? = nil
    var parts: [SpacePart]
    var estimated: Bool
    var at: Int
}

extension GatewayClient {
    func space(agent: String) async throws -> ChatSpace {
        try await get("v1/chat/space", query: [.init(name: "agent", value: agent)], timeout: 30)
    }

    /// "Also in the Claude app" for one chat.
    func claudeApp(agent: String, on: Bool) async throws {
        struct Body: Encodable { var agent: String; var on: Bool }
        struct Reply: Decodable {}
        let _: Reply = try await post("v1/chat/app", json: Body(agent: agent, on: on), timeout: 60)
    }

    /// A second chat from here (or from `messageId`). Watch the job: its `agentId` is the new chat.
    func fork(agent: String, messageId: String? = nil, requestId: UUID) async throws -> String {
        struct Body: Encodable { var agent: String; var messageId: String?; var requestId: String }
        struct Started: Decodable { var job: String }
        let reply: Started = try await post("v1/chat/fork", json: Body(agent: agent, messageId: messageId, requestId: requestId.uuidString), timeout: 60)
        return reply.job
    }

    /// While it answers: `steer` puts the words into the running turn, `interrupt` stops it and sends now.
    /// Neither: the message waits.
    func send(agent: String, text: String, requestId: UUID, steer: Bool = false, interrupt: Bool = false) async throws -> SendResult {
        struct Body: Encodable { var agent, text, requestId: String; var steer, interrupt: Bool? }
        return try await post("v1/send", json: Body(agent: agent, text: text, requestId: requestId.uuidString,
                                                    steer: steer ? true : nil, interrupt: interrupt ? true : nil), timeout: 180)
    }

    /// Change a waiting message, or take it back.
    func queue(agent: String, id: String, text: String? = nil, remove: Bool = false, edit: Bool = false) async throws {
        struct Body: Encodable { var agent, id: String; var text: String?; var remove, edit: Bool? }
        struct Reply: Decodable {}
        let _: Reply = try await post("v1/queue", json: Body(agent: agent, id: id, text: text, remove: remove ? true : nil, edit: edit ? true : nil))
    }

    func ways(agent: String) async throws -> ChatWays {
        try await get("v1/chat/ways", query: [.init(name: "agent", value: agent)])
    }

    /// nil leaves a mark as it is; an empty name gives the tool's own title back.
    func mark(agent: String, name: String? = nil, archived: Bool? = nil) async throws {
        struct Body: Encodable { var agent: String; var name: String?; var archived: Bool? }
        struct Reply: Decodable {}
        let _: Reply = try await post("v1/chat/mark", json: Body(agent: agent, name: name, archived: archived))
    }

    /// A step's picture: small (240 px at most) for the thumbnail, else as it is.
    func picture(id: String, small: Bool) async throws -> Data {
        var query = [URLQueryItem(name: "id", value: id)]
        if small { query.append(.init(name: "size", value: "small")) }
        return try await get("v1/artifact", query: query, timeout: 90)
    }
}
