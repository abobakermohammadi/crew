// Names of a project's files and folders for "@" in a field: what GET /v1/chat/files returns.
import Foundation

struct MentionFile: Decodable, Hashable, Identifiable, Sendable {
    var path: String, kind: String
    var id: String { path }
    var isFolder: Bool { kind == "folder" }
    /// The last part of the path: what the row shows first.
    var name: String { path.split(separator: "/").last.map(String.init) ?? path }
    /// The folder it lies in, empty at the top.
    var parent: String {
        let parts = path.split(separator: "/")
        return parts.dropLast().joined(separator: "/")
    }
    var label: String { (isFolder ? name + ", folder" : name) + (parent.isEmpty ? "" : ", in " + parent) }
}

struct MentionFiles: Decodable, Sendable {
    var names: [MentionFile]
    var truncated: Bool? = nil
}

extension GatewayClient {
    /// Files and folders of a chat's project (`agent`), or of a new chat's project. Names only.
    func mentionFiles(agent: String? = nil, project: String? = nil) async throws -> MentionFiles {
        let query = [("agent", agent), ("project", project)].compactMap { k, v in v.map { URLQueryItem(name: k, value: $0) } }
        return try await get("v1/chat/files", query: query, timeout: 30)
    }
}
