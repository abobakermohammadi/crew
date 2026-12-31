// The Projects screen: machines, projects, new sessions, moving a session, job journals.
import Foundation

struct CrewMachine: Codable, Identifiable, Hashable, Sendable {
    var name: String, platform: String?, connected: Bool
    /// Percentages.
    var battery: Double?, cpu: Double?, mem: Double?
    /// Gigabytes, or bytes.
    var diskFree: Double?
    var id: String { name }
}
struct Worktrees: Codable, Hashable, Sendable { var count: Int, bytes: Int? }
struct ProjectPlace: Codable, Hashable, Sendable {
    var machine: String, branch: String?, dirty: Int?, ahead: Int?, behind: Int?, sessions: [String]?
    /// The ones Crew made.
    var worktrees: Worktrees? = nil
}
struct CleanUp: Codable, Sendable {
    struct Kept: Codable, Sendable { var why: String; var branch: String? }
    struct Machine: Codable, Sendable { var machine: String, removed: Int, freed: Int?, kept: [Kept]? }
    var machines: [Machine]
}
struct CrewProject: Codable, Identifiable, Hashable, Sendable {
    var id: String, name: String, remote: String?, places: [ProjectPlace], at: Int?
}
struct ProjectList: Codable, Sendable { var machines: [CrewMachine], projects: [CrewProject] }
struct PlaceOption: Codable, Identifiable, Hashable, Sendable {
    var place: String, ok: Bool, why: String?, agents: [String]?
    /// Cloud: what to agree to first, and the field that says you did.
    var note: String? = nil, confirm: String? = nil
    var id: String { place }
}
/// What was picked last time for a project.
struct LastChoice: Codable, Hashable, Sendable { var place: String?, harness: String?, model: String?, effort: String? }
struct ProjectOptions: Codable, Sendable { var places: [PlaceOption], last: LastChoice? }
struct JobLine: Codable, Hashable, Sendable { var text: String, status: String? }
struct Job: Codable, Sendable {
    var id: String, state: String, lines: [JobLine], agentId: String?, error: String?
    var requestId: String? = nil
    /// When present, pass it as `since`.
    var rev: String? = nil
    /// A page to open and a text to paste, when the cloud can't be started from here.
    var open: String? = nil, copy: String? = nil
}

private struct JobStarted: Decodable { var job: String }

extension GatewayClient {
    func projects() async throws -> ProjectList { try await get("v1/projects", timeout: 30) }

    func projectOptions(id: String) async throws -> ProjectOptions {
        try await get("v1/projects/options", query: [.init(name: "id", value: id)], timeout: 30)
    }

    /// Returns the job id. The same `requestId` never starts twice.
    func startSession(project: String, place: String, pick: Pick, task: String, confirmCloud: Bool,
                      requestId: UUID) async throws -> String {
        struct Body: Encodable {
            var id, place, harness, task, requestId: String
            var model, effort: String?
            var confirmCloud: Bool?
        }
        let body = Body(id: project, place: place, harness: pick.harness, task: task, requestId: requestId.uuidString,
                        model: pick.model, effort: pick.effort, confirmCloud: confirmCloud ? true : nil)
        let reply: JobStarted = try await post("v1/projects/start", json: body, timeout: 60)
        return reply.job
    }

    /// Continue a session somewhere else. Returns the job id.
    func moveSession(agent: String, place: String, includeUnsaved: Bool, confirmCloud: Bool,
                     requestId: UUID) async throws -> String {
        struct Body: Encodable { var agent, place, requestId: String; var includeUnsaved: Bool; var confirmCloud: Bool? }
        let reply: JobStarted = try await post("v1/projects/move", json: Body(
            agent: agent, place: place, requestId: requestId.uuidString, includeUnsaved: includeUnsaved,
            confirmCloud: confirmCloud ? true : nil), timeout: 60)
        return reply.job
    }

    /// Removes Crew's own finished, pushed worktrees of a project.
    func cleanUp(project: String, machine: String?) async throws -> CleanUp {
        var body = ["id": project]
        body["machine"] = machine
        return try await post("v1/projects/cleanup", json: body, timeout: 120)
    }

    /// Long poll: `since` is the job's `rev`, else the number of journal lines already held.
    func job(id: String, since: String, wait: Int) async throws -> Job {
        try await get("v1/jobs", query: [.init(name: "id", value: id), .init(name: "since", value: since),
                                         .init(name: "wait", value: String(wait))], timeout: Double(wait) + 10)
    }
}
