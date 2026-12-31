import Foundation

struct AccountList: Decodable, Sendable {
  struct Account: Decodable, Identifiable, Sendable {
    let id, label, state: String
    let active: Bool
    let windows: [LimitWindow]
  }
  let accounts: [Account]
  var why: String?
}

struct AccountOffer: Error, Decodable {
  struct Choice: Decodable {
    let id, label: String
    let left: Int
    var title: String { "Use \(label) (\(left)% left)" }
  }
  let error, code: String
  let better: Choice
}

extension GatewayClient {
  static func startResult(_ status: Int, _ data: Data) throws -> String {
    struct Reply: Decodable { let job, error: String? }
    if status == 409, let offer = try? JSONDecoder().decode(AccountOffer.self, from: data),
      offer.code == "account_out" { throw offer }
    let reply = try? JSONDecoder().decode(Reply.self, from: data)
    if (200..<300).contains(status), let job = reply?.job { return job }
    throw CrewError(message: reply?.error ?? "Check Projects before trying again.")
  }

  // Shared post currently discards the structured fields on a 409.
  func startOnMac(project: String, pick: Pick, task: String, request: UUID, account: String?)
    async throws -> String
  {
    var body = ["id": project, "place": "mac", "harness": pick.harness, "task": task,
                "requestId": request.uuidString]
    body["model"] = pick.model
    body["effort"] = pick.effort
    body["account"] = account
    let (status, data) = try await direct("POST", "v1/projects/start", query: [],
      body: JSONEncoder().encode(body), type: "application/json", timeout: 60)
    return try Self.startResult(status, data)
  }
}
