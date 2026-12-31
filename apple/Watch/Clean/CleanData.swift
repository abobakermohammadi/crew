import SwiftUI

/// Where the clean screens get machines, limits and models from: the Mac, or in a debug build, samples.
@MainActor enum CleanData {
    static func health() async throws -> Health {
        #if DEBUG
        if CleanDemo.on { return CleanDemo.health }
        #endif
        return try await client().health()
    }

    static func limits() async throws -> [ToolLimit] {
        #if DEBUG
        if CleanDemo.on { return CleanDemo.limits }
        #endif
        return try await client().limits().tools
    }

    static func logins() async throws -> [LoginAccount] {
        #if DEBUG
        if CleanDemo.on { return CleanDemo.accounts }
        #endif
        return try await client().logins().accounts
    }

    static func harnesses() async throws -> [Harness] {
        #if DEBUG
        if CleanDemo.on { return CleanDemo.harnesses }
        #endif
        return try await client().harnesses()
    }

    static func close(machine: String, id: String, force: Bool) async throws -> CloseResult {
        #if DEBUG
        if CleanDemo.on { return CloseResult(ok: true, closed: force) }
        #endif
        return try await client().close(machine: machine, id: id, force: force)
    }

    private static func client() throws -> GatewayClient {
        guard let client = CrewStore.shared.client else { throw CrewError(message: "Not paired.") }
        return client
    }
}
