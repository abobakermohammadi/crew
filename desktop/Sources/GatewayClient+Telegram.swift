import Foundation

struct TelegramSetup: Decodable {
  var step: String
  var username: String?, link: String?, person: String?, look: String?, trouble: String?, message: String?
}

extension GatewayClient {
  func telegram() async throws -> TelegramSetup { try await get("v1/telegram") }
  func telegram(_ action: String, token: String? = nil, look: Bool? = nil) async throws -> TelegramSetup {
    struct Body: Encodable { var `do`: String; var token: String?; var look: Bool? }
    return try await post("v1/telegram", json: Body(do: action, token: token, look: look))
  }
}
