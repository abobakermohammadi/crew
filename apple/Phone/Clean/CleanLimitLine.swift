// One line when a turn stopped at an account's limit: go on with another account, or go on when it resets.
// Nothing happens without a tap. The route is the Mac's (desktop/Sources/LimitLine.swift).
import SwiftUI

struct LimitStop: Decodable, Sendable {
    struct Account: Decodable, Sendable { var id: String; var label: String; var left: Int }
    var limited: Bool
    var resumeAt: Int? = nil, goingOnAt: Int? = nil
    var account: Account? = nil
}

extension GatewayClient {
    func limit(agent: String) async throws -> LimitStop {
        try await get("v1/chat/limit", query: [.init(name: "agent", value: agent)], timeout: 20)
    }
    func limit(agent: String, do what: String, account: String? = nil) async throws {
        struct Body: Encodable {
            var agent: String; var what: String; var account: String?
            enum CodingKeys: String, CodingKey { case agent, account, what = "do" }
        }
        struct Reply: Decodable {}
        let _: Reply = try await post("v1/chat/limit", json: Body(agent: agent, what: what, account: account), timeout: 180)
    }
}

struct PhoneLimitLine: View {
    var agent: Agent
    /// Looked at again when a new message is last.
    var last: String?
    var model = AppModel.shared
    @State private var stop: LimitStop?
    @State private var round = 0
    @State private var working = false
    @State private var error: String?

    private static func time(_ ms: Int) -> String {
        Date(timeIntervalSince1970: Double(ms) / 1000).formatted(date: .omitted, time: .shortened)
    }

    var body: some View {
        VStack(spacing: 0) {
            if let stop, stop.limited, agent.state != .working || model.screen == "limit-line" {
                VStack(spacing: 8) {
                    Text(stop.goingOnAt.map { "Stopped at the limit. Goes on at \(Self.time($0))." } ?? "Stopped at this account's limit.")
                        .font(Dial.text(.footnote)).foregroundStyle(Clean.dim).multilineTextAlignment(.center)
                    ButtonRow {
                        if let other = stop.account {
                            Button("Go on with \(other.label)") { choose("switch", other.id) }
                                .buttonStyle(CleanButtonStyle(primary: true))
                                .accessibilityHint("\(other.left) percent left")
                        }
                        if stop.goingOnAt != nil {
                            Button("Don't go on") { choose("cancel") }.buttonStyle(CleanButtonStyle())
                        } else if let at = stop.resumeAt {
                            Button("Go on at \(Self.time(at))") { choose("wait") }.buttonStyle(CleanButtonStyle())
                        }
                    }
                    .disabled(working)
                    CleanError(text: error)
                }
                .padding(.horizontal, 16).padding(.bottom, 8)
                .frame(maxWidth: .infinity)
            }
        }
        .task(id: "\(agent.id) \(last ?? "") \(agent.state.rawValue) \(round)") {
            guard !agent.isChief else { return }
            #if DEBUG
            if model.screen == "limit-line" {
                stop = LimitStop(limited: true, resumeAt: Int(Date().timeIntervalSince1970 * 1000) + 3_600_000,
                                 account: .init(id: "own1", label: "Private", left: 93))
                return
            }
            #endif
            guard !model.demo else { return }
            stop = try? await CrewStore.shared.client?.limit(agent: agent.id)
        }
    }

    private func choose(_ what: String, _ account: String? = nil) {
        guard !working else { return }
        guard let client = CrewStore.shared.client, !model.demo else { error = "Not paired with your Mac."; return }
        working = true
        error = nil
        Task {
            defer { working = false }
            do {
                try await client.limit(agent: agent.id, do: what, account: account)
                round += 1
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
