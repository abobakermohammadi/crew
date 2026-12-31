// How the iPhone really sends for the shared `Outgoing` (docs/SIMPLE.md 20). Foundation only and everything it
// talks to is handed in, so it can be tested without the app: apple/Tests/PhoneRouteTests.swift.
import Foundation

/// What the route needs from the app.
struct PhoneWire {
    /// Sends to a chat. True when the transcript shows the words already.
    var send: @MainActor (OutgoingMessage) async throws -> Bool
    /// Says it in a room. True when the room shows it already.
    var room: @MainActor (_ room: String, OutgoingMessage) async throws -> Bool
    /// Starts a chat with its first message and answers with the job to follow.
    var start: @MainActor (NewChat, OutgoingMessage) async throws -> String
    var job: @MainActor (_ id: String, _ since: String) async throws -> Job
}

@MainActor final class PhoneRoute: OutgoingRoute {
    /// A room's messages are kept under this and its id.
    nonisolated static let room = "room:"
    /// Offered when the account of a start was out: another one with room.
    private(set) var better: [UUID: CrewError.Better] = [:]
    var pause: Duration = .seconds(1)
    var giveUp: TimeInterval = 900
    private let wire: PhoneWire

    init(_ wire: PhoneWire) { self.wire = wire }

    func deliver(_ message: OutgoingMessage) async throws -> Bool {
        do {
            if message.chat.hasPrefix(Self.room) { return try await wire.room(String(message.chat.dropFirst(Self.room.count)), message) }
            return try await wire.send(message)
        } catch let error as CrewError where error.message.contains("still answering") {
            // It can't take it just yet: the message waits its turn.
            throw OutgoingNotYet()
        }
    }

    func begin(_ new: NewChat, message: OutgoingMessage,
               report: @escaping @MainActor (_ line: String?, _ chat: String?) -> Void) async throws -> String? {
        better[message.id] = nil
        let job: String
        do {
            job = try await wire.start(new, message)
        } catch {
            better[message.id] = (error as? CrewError)?.better
            throw error
        }
        var since = "0", misses = 0, named: String?
        while true {
            try Task.checkCancellation()
            let began = Date()
            do {
                let now = try await wire.job(job, since)
                misses = 0
                since = now.rev ?? String(now.lines.count)
                named = now.agentId ?? named
                report(now.lines.last?.text, now.agentId)
                if now.state == "failed" { throw JobFailed(message: now.error ?? now.lines.last?.text ?? "It didn't start.") }
                if now.state == "done" {
                    // The cloud can't always be started from here: that is said, not hidden.
                    if now.agentId == nil && now.open != nil { throw JobFailed(message: now.lines.last?.text ?? "Open it yourself.") }
                    return now.agentId
                }
            } catch let error as JobFailed {
                throw CrewError(message: error.message)
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                misses += 1
                // Once the chat has its name the words are in it: never start them a second time.
                if misses > 20 { if let named { return named } else { throw error } }
            }
            if Date().timeIntervalSince(message.at) > giveUp {
                if let named { return named }
                throw CrewError(message: "It takes too long to start.")
            }
            if Date().timeIntervalSince(began) < 1 { try await Task.sleep(for: pause) }
        }
    }

    private struct JobFailed: Error { var message: String }
}
