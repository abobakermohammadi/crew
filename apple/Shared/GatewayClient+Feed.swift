// Feed, hands and voice warm-up.
import Foundation

private struct Confirmed: Decodable {}

extension GatewayClient {
    /// Newest first. Pass the previous page's `next` as `before` for older items.
    func feed(before: String? = nil, limit: Int = 20, saved: Bool = false) async throws -> FeedPage {
        var query = [URLQueryItem(name: "limit", value: String(limit))]
        if saved { query.append(.init(name: "saved", value: "1")) }
        if let before { query.append(.init(name: "before", value: before)) }
        return try await get("v1/feed", query: query)
    }

    /// A saved item stays on the Mac until it is unsaved.
    func saveFeed(id: String, on: Bool) async throws {
        struct Body: Encodable { var id: String; var on: Bool }
        let _: Confirmed = try await post("v1/feed/save", json: Body(id: id, on: on))
    }

    /// The image bytes of a feed item.
    func feedImage(id: String, full: Bool) async throws -> Data {
        try await get("v1/feed/image", query: [.init(name: "id", value: id), .init(name: "size", value: full ? "full" : "card")],
                      timeout: full ? 60 : 30)
    }

    /// "done" or "skipped" for an agent that asked for your hands.
    func hands(id: String, done: Bool) async throws {
        let _: Confirmed = try await post("v1/hands", json: ["id": id, "result": done ? "done" : "skipped"])
    }

    /// Call when the mic appears, so the Mac's speech model is ready by the time you stop talking.
    func warmVoice() async throws {
        let _: Confirmed = try await post("v1/voice/warm", json: [String: String]())
    }
}

extension GatewayClient {
    /// A web address for Chief to look at.
    func chiefLink(_ url: String, note: String) async throws {
        let _: Confirmed = try await post("v1/chief/media", json: ["url": url, "text": note], timeout: 60)
    }
}
