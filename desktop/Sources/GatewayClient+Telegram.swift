import Foundation

struct TelegramPendingPhone: Decodable, Identifiable {
  var id: String
  var code: String
  var label: String
  var at: Double?
}

struct TelegramPairedPhone: Decodable, Identifiable {
  var id: String
  var label: String
  var addedAt: Double?
  var lastSeenAt: Double?
}

struct TelegramMiniApp: Decodable {
  var enabled: Bool
  var relayUrl: String
  var active: Bool?
  var connected: Bool
  var notice: String?
  var pending: [TelegramPendingPhone]
  var phones: [TelegramPairedPhone]
}

struct TelegramSetup: Decodable {
  var step: String
  var username: String?, link: String?, person: String?, look: String?, trouble: String?, message: String?
  var miniApp: TelegramMiniApp?
}

extension GatewayClient {
  func telegram() async throws -> TelegramSetup { try await get("v1/telegram") }
  func telegram(
    _ action: String,
    token: String? = nil,
    look: Bool? = nil,
    enabled: Bool? = nil,
    relayUrl: String? = nil,
    id: String? = nil
  ) async throws -> TelegramSetup {
    struct Body: Encodable {
      var `do`: String
      var token: String?
      var look: Bool?
      var enabled: Bool?
      var relayUrl: String?
      var id: String?
    }
    return try await post("v1/telegram", json: Body(do: action, token: token, look: look, enabled: enabled, relayUrl: relayUrl, id: id))
  }
}
