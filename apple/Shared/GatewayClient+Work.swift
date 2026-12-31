// What a session changed and made, its tasks, permission modes, attachments and account choice.
// Every one of these is optional: an older gateway answers 404 and the app hides it.
import Foundation

struct ChangedFile: Codable, Identifiable, Hashable, Sendable {
    var path: String, status: String
    var added: Int? = nil, removed: Int? = nil
    var diff: [DiffLine]? = nil
    var why: String? = nil, truncated: Bool? = nil
    var id: String { path }
}
struct Changes: Codable, Hashable, Sendable, Identifiable { var id: String { files.map(\.path).joined() }; var files: [ChangedFile]; var truncated: Bool? = nil; var why: String? = nil }
struct WorkTask: Codable, Identifiable, Hashable, Sendable {
    var id: String, title: String, kind: String, state: AgentState
    var doing: String? = nil, at: Int? = nil, agentId: String? = nil
}
struct TaskList: Codable, Sendable { var tasks: [WorkTask] }
struct Artifact: Codable, Identifiable, Hashable, Sendable {
    /// kind: image, page, text or file.
    var id: String, name: String, kind: String
    var type: String? = nil, size: Int? = nil, at: Int? = nil
}
struct ArtifactList: Codable, Sendable { var artifacts: [Artifact] }
struct Attachment: Identifiable, Hashable, Sendable {
    let id = UUID()
    var name: String, data: Data
    static let maxCount = 4, maxBytes = 20 * 1024 * 1024
}

struct SendResult: Decodable, Sendable { var ok: Bool; var queued: Bool? = nil, steered: Bool? = nil, interrupted: Bool? = nil }

extension GatewayClient {
    func changes(agent: String) async throws -> Changes {
        try await get("v1/changes", query: [.init(name: "agent", value: agent)], timeout: 30)
    }
    func tasks(agent: String) async throws -> TaskList {
        try await get("v1/tasks", query: [.init(name: "agent", value: agent)], timeout: 20)
    }
    func artifacts(agent: String) async throws -> ArtifactList {
        try await get("v1/artifacts", query: [.init(name: "agent", value: agent)], timeout: 30)
    }
    func artifact(id: String) async throws -> Data {
        try await get("v1/artifact", query: [.init(name: "id", value: id)], timeout: 90)
    }

    @discardableResult
    func send(agent: String, text: String, requestId: UUID, attachments: [Attachment]) async throws -> SendResult {
        struct File: Encodable { var name, data: String }
        struct Body: Encodable { var agent, text, requestId: String; var attachments: [File] }
        return try await post("v1/send", json: Body(
            agent: agent, text: text, requestId: requestId.uuidString,
            attachments: attachments.map { File(name: $0.name, data: $0.data.base64EncodedString()) }), timeout: 180)
    }

    /// `confirmFull` must be true for "full": the person said yes to it.
    func setMode(agent: String, mode: String, confirmFull: Bool) async throws {
        struct Body: Encodable { var agent, mode, scope: String; var confirmFull: Bool? }
        struct Reply: Decodable {}
        let _: Reply = try await post("v1/session/config", json: Body(
            agent: agent, mode: mode, scope: "chat", confirmFull: confirmFull ? true : nil), timeout: 60)
    }

    /// `startSession` with a permission mode and, for Codex, an account chosen by the person.
    func startSession(project: String, place: String, pick: Pick, task: String, confirmCloud: Bool,
                      requestId: UUID, mode: String?, account: String?, folder: String? = nil) async throws -> String {
        struct Body: Encodable {
            var id, place, harness, task, requestId: String
            var model, effort, mode, account, folder: String?
            var confirmCloud, confirmFull: Bool?
        }
        struct Started: Decodable { var job: String }
        let reply: Started = try await post("v1/projects/start", json: Body(
            id: project, place: place, harness: pick.harness, task: task, requestId: requestId.uuidString,
            model: pick.model, effort: pick.effort, mode: mode, account: account, folder: folder,
            confirmCloud: confirmCloud ? true : nil, confirmFull: mode == "full" ? true : nil), timeout: 60)
        return reply.job
    }
}
