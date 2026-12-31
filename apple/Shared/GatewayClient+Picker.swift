// Harness, model and effort.
import Foundation

/// What the gateway says after a change. `agentId` is set when it moved to a new session.
struct SessionChange: Decodable, Sendable { var agentId: String?; var job: String? }

extension GatewayClient {
    /// The harnesses, models and efforts that can run at `place` (nil = where the agent already is).
    func harnesses(place: String? = nil) async throws -> [Harness] {
        let list: HarnessList = try await get("v1/harnesses", query: place.map { [.init(name: "place", value: $0)] } ?? [], timeout: 20)
        return list.harnesses
    }

    /// Applies from the next message. A different harness hands off to a new session.
    @discardableResult
    func setSession(agent: String, pick: Pick, scope: PickScope) async throws -> SessionChange {
        struct Body: Encodable { var agent, harness: String; var model, effort: String?; var scope: PickScope }
        return try await post("v1/session/config",
                              json: Body(agent: agent, harness: pick.harness, model: pick.model, effort: pick.effort, scope: scope),
                              timeout: 60)
    }
}
