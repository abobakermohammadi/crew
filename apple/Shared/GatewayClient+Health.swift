// How the machines are doing, and closing what eats them.
//   GET /v1/health          sizes in bytes, cpu and battery in percent, heat in °C
//   POST /v1/health/close   asks first (force: false); force only after that
// Everything is optional: a value the machine could not read is left out, never guessed.
import Foundation

struct HealthApp: Codable, Identifiable, Hashable, Sendable {
    var id: String, name: String
    var cpu: Double? = nil, mem: Double? = nil
    /// A coding agent or a terminal: closing it loses more.
    var agent: Bool? = nil
}
struct StuckProcess: Codable, Identifiable, Hashable, Sendable {
    var id: String, name: String
    var minutes: Double? = nil, cpu: Double? = nil
}
struct MachineHealth: Codable, Identifiable, Hashable, Sendable {
    var name: String
    var platform: String? = nil, at: Double? = nil
    var heat: Double? = nil, thermal: String? = nil
    var cpu: Double? = nil, memUsed: Double? = nil, memTotal: Double? = nil, swapUsed: Double? = nil
    var diskFree: Double? = nil, diskTotal: Double? = nil
    var battery: Double? = nil, charging: Bool? = nil
    var apps: [HealthApp]? = nil, stuck: [StuckProcess]? = nil
    var id: String { name }
}
struct Health: Codable, Hashable, Sendable { var machines: [MachineHealth] }
struct CloseResult: Codable, Sendable { var ok: Bool? = nil; var closed: Bool? = nil }

extension GatewayClient {
    func health() async throws -> Health { try await get("v1/health", timeout: 20) }

    func close(machine: String, id: String, force: Bool) async throws -> CloseResult {
        struct Body: Encodable { var machine, id: String; var force: Bool? }
        return try await post("v1/health/close", json: Body(machine: machine, id: id, force: force ? true : nil), timeout: 25)
    }
}
