// A project's files on the Mac, read only (GET /v1/files and /v1/file). Not relayed to the watch.
import Foundation

struct ProjectFile: Decodable, Identifiable, Hashable, Sendable {
    var name: String, path: String, kind: String, size: Int, at: Int
    var changed: Bool? = nil
    var id: String { path }
    var isFolder: Bool { kind == "folder" }
}

struct ProjectFiles: Decodable, Sendable {
    var path: String, entries: [ProjectFile]
    var truncated: Bool? = nil
}

extension GatewayClient {
    func files(project: String, path: String = "", hidden: Bool = false) async throws -> ProjectFiles {
        var query = [URLQueryItem(name: "project", value: project), URLQueryItem(name: "path", value: path)]
        if hidden { query.append(.init(name: "hidden", value: "1")) }
        return try await get("v1/files", query: query, timeout: 30)
    }
    /// Text, an image or a PDF. A refusal (secrets, too big, another kind) is the thrown message.
    func file(project: String, path: String) async throws -> Data {
        try await get("v1/file", query: [.init(name: "project", value: project), .init(name: "path", value: path)], timeout: 30)
    }
}
