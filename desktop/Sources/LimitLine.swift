// One line when a turn stopped at an account's limit: go on with another account, or go on when it resets.
// Nothing happens without a click.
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
    struct Body: Encodable { var agent: String; var what: String; var account: String?
      enum CodingKeys: String, CodingKey { case agent, account, what = "do" } }
    struct Reply: Decodable {}
    let _: Reply = try await post("v1/chat/limit", json: Body(agent: agent, what: what, account: account), timeout: 180)
  }
}

struct LimitLine: View {
  @Environment(Desk.self) private var d
  let a: Agent
  let last: String?
  @State private var stop: LimitStop?
  @State private var round = 0

  static func time(_ ms: Int) -> String {
    Date(timeIntervalSince1970: Double(ms) / 1000).formatted(date: .omitted, time: .shortened)
  }

  var body: some View {
    Group {
      if let stop, stop.limited, a.state != .working {
        VStack(alignment: .leading, spacing: 8) {
          Text(stop.goingOnAt.map { "Stopped at the limit. Goes on at \(Self.time($0))." } ?? "Stopped at this account's limit.")
          HStack(spacing: 8) {
            if let other = stop.account {
              Button("Go on with \(other.label)") { choose("switch", other.id) }.chip().lineLimit(1).help("\(other.left) % left")
            }
            if stop.goingOnAt != nil { Button("Don't go on") { choose("cancel") }.chip() }
            else if let at = stop.resumeAt { Button("Go on at \(Self.time(at))") { choose("wait") }.chip() }
          }.disabled(d.busy)
        }.font(.ui(size: 13)).foregroundStyle(Theme.dim)
      } else {
        // Something must stand here or the question below is never asked; it takes no room.
        Color.clear.frame(height: 0).padding(.top, d.cli ? -12 : -32)
      }
    }.task(id: "\(a.id) \(last ?? "") \(a.state.rawValue) \(round)") {
      if d.snapshot == "limit-line" {
        stop = LimitStop(limited: true, resumeAt: Int(Date().timeIntervalSince1970 * 1000) + 3_600_000, account: .init(id: "3", label: "Team Berlin", left: 62))
      }
      guard !a.isChief, !d.demo else { return }
      stop = try? await d.client?.limit(agent: a.id)
    }
  }

  private func choose(_ what: String, _ account: String? = nil) {
    d.run { c in
      try await c?.limit(agent: a.id, do: what, account: account)
      round += 1
    }
  }
}
