// The watch reaching the Mac through the iPhone: the decisions, in plain Foundation so they can be tested on a Mac.
import Foundation

struct RelayRequest: Codable, Sendable, Equatable {
    var method: String
    var path: String
    var query: [[String]] = []
    var body: Data?
    var timeout: Double = 15
    /// The watch's certificate fingerprint (public). The phone only relays to the same Mac. No token ever travels.
    var fp: String
}

struct RelayMessage: Codable, Sendable {
    enum Kind: String, Codable, Sendable { case pairing, upload, request, more }
    var kind: Kind
    var id: String = ""
    var request: RelayRequest?
    var index: Int?
    var total: Int?
    var chunk: Data?
}

struct RelayReply: Codable, Sendable {
    /// The gateway's HTTP status; 0 for an acknowledgement or when `error` is set.
    var status = 0
    var error: String?
    var chunk: Data?
    var total = 1
    var compressed = false
    var pairing: Data?
}

enum Relay {
    /// WCSession refuses messages over 64 KB; this leaves room for the envelope.
    static let chunk = 56_000
    /// The most one upload may add up to (a minute of speech is far below it).
    static let maxUpload = 2_000_000

    private static let allowed: Set<String> = [
        "GET v1/state", "GET v1/chat", "GET v1/brief", "GET v1/harnesses", "GET v1/limits", "GET v1/health", "POST v1/health/close",
        "POST v1/send", "POST v1/answer", "POST v1/stop", "POST v1/away", "POST v1/voice", "POST v1/voice/warm",
        "POST v1/handoff", "POST v1/device", "POST v1/chief/action", "POST v1/hands", "POST v1/session/config",
        "GET v1/rooms",
    ]

    /// Exact matches, and for one room only what the watch does in it: read it, answer an idea, add a card, finish.
    /// Nothing else on the gateway can be reached through the phone.
    static func allows(_ method: String, _ path: String) -> Bool {
        if allowed.contains("\(method) \(path)") { return true }
        let part = path.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard part.count == 3 || part.count == 4, part[0] == "v1", part[1] == "rooms",
              part[2].range(of: "^[A-Za-z0-9_-]{1,64}\\z", options: .regularExpression) != nil else { return false }
        return part.count == 3 ? method == "GET" && part[2] != "rules" : method == "POST" && ["idea", "card", "control"].contains(part[3])
    }

    /// After a direct attempt failed. Something that changes things goes through the phone only when
    /// it surely never arrived; a send is also safe otherwise, because its requestId never sends twice.
    static func shouldRelay(method: String, path: String, neverArrived: Bool, wrongCertificate: Bool) -> Bool {
        guard !wrongCertificate, allows(method, path) else { return false }
        return method == "GET" || neverArrived || path == "v1/send"
    }

    /// Short long polls and short chats: the phone only has seconds in the background.
    static func fitted(_ r: RelayRequest) -> RelayRequest {
        var out = r
        out.query = r.query.map { pair in
            guard pair.count == 2, let n = Int(pair[1]) else { return pair }
            if pair[0] == "wait" { return ["wait", String(min(n, 8))] }
            if pair[0] == "limit", r.path == "v1/chat" { return ["limit", String(min(n, 15))] }
            return pair
        }
        if r.method == "GET" { out.timeout = min(r.timeout, 20) }
        return out
    }

    static func split(_ data: Data, size: Int = chunk) -> [Data] {
        guard !data.isEmpty else { return [Data()] }
        return stride(from: 0, to: data.count, by: size).map { data.subdata(in: $0..<min($0 + size, data.count)) }
    }

    static func pack(_ data: Data) -> (data: Data, compressed: Bool) {
        if data.count > 2_000, let small = try? (data as NSData).compressed(using: .zlib) as Data, small.count < data.count {
            return (small, true)
        }
        return (data, false)
    }

    static func unpack(_ data: Data, compressed: Bool) throws -> Data {
        compressed ? try (data as NSData).decompressed(using: .zlib) as Data : data
    }

    static func encode(_ value: some Encodable) throws -> Data {
        let encoder = PropertyListEncoder()
        encoder.outputFormat = .binary // keeps bytes as bytes
        return try encoder.encode(value)
    }

    static func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        try PropertyListDecoder().decode(type, from: data)
    }
}

/// The phone's end. Runs each request once, however often its message arrives.
actor RelayServer {
    typealias Run = @Sendable (RelayRequest) async throws -> (status: Int, body: Data)
    private let run: Run
    private var uploads: [String: [Int: Data]] = [:]
    private var jobs: [String: Task<[RelayReply], Never>] = [:]
    private var order: [String] = []

    init(run: @escaping Run) { self.run = run }

    func handle(_ m: RelayMessage) async -> RelayReply {
        switch m.kind {
        case .pairing:
            return RelayReply(error: "Not here.") // answered by PhoneLink, which owns the Keychain
        case .upload:
            guard let index = m.index, let total = m.total, let chunk = m.chunk, index >= 0, index < total,
                  total * Relay.chunk <= Relay.maxUpload + Relay.chunk, chunk.count <= Relay.chunk
            else { return RelayReply(error: "That upload is too large.") }
            if uploads.count > 2 { uploads.removeAll() } // abandoned ones
            uploads[m.id, default: [:]][index] = chunk
            return RelayReply()
        case .request:
            if let job = jobs[m.id] { return await job.value[0] }
            guard var request = m.request else { return RelayReply(error: "Empty request.") }
            guard Relay.allows(request.method, request.path) else { return RelayReply(error: "Your iPhone doesn't relay that.") }
            if let total = m.total, total > 0 {
                let parts = uploads.removeValue(forKey: m.id) ?? [:]
                guard parts.count == total else { return RelayReply(error: "Part of the recording got lost. Try again.") }
                request.body = (0..<total).reduce(into: Data()) { $0.append(parts[$1] ?? Data()) }
            }
            // How much a chat may do on its own is chosen on the Mac or the phone, never on the watch.
            if request.path == "v1/session/config", let body = request.body,
               (try? JSONSerialization.jsonObject(with: body) as? [String: Any])?["mode"] != nil {
                return RelayReply(error: "Choose that on your iPhone or Mac.")
            }
            let run = run, fitted = Relay.fitted(request)
            let job = Task<[RelayReply], Never> {
                do {
                    let result = try await run(fitted)
                    let packed = Relay.pack(result.body)
                    let chunks = Relay.split(packed.data)
                    return chunks.map { RelayReply(status: result.status, chunk: $0, total: chunks.count, compressed: packed.compressed) }
                } catch {
                    return [RelayReply(error: error.localizedDescription)]
                }
            }
            jobs[m.id] = job
            order.append(m.id)
            if order.count > 8 { jobs[order.removeFirst()] = nil }
            return await job.value[0]
        case .more:
            guard let job = jobs[m.id], let index = m.index else { return RelayReply(error: "Ask again.") }
            let parts = await job.value
            return parts.indices.contains(index) ? parts[index] : RelayReply(error: "Ask again.")
        }
    }
}

/// The watch's end: cuts a request into messages and puts the answer back together.
enum RelayClient {
    typealias Send = @Sendable (RelayMessage) async throws -> RelayReply

    static func perform(_ request: RelayRequest, id: String = UUID().uuidString, send: Send) async throws -> (status: Int, body: Data) {
        var request = request
        var message = RelayMessage(kind: .request, id: id)
        if let body = request.body, body.count > Relay.chunk {
            guard body.count <= Relay.maxUpload else { throw RelayError(message: "Too long to send through your iPhone.") }
            let parts = Relay.split(body)
            for (index, part) in parts.enumerated() {
                let ack = try await send(RelayMessage(kind: .upload, id: id, index: index, total: parts.count, chunk: part))
                if let error = ack.error { throw RelayError(message: error) }
            }
            request.body = nil
            message.total = parts.count
        }
        message.request = request
        let first = try await send(message)
        if let error = first.error { throw RelayError(message: error) }
        var data = first.chunk ?? Data()
        for index in 1..<max(1, first.total) {
            let next = try await send(RelayMessage(kind: .more, id: id, index: index))
            if let error = next.error { throw RelayError(message: error) }
            data.append(next.chunk ?? Data())
        }
        return (first.status, try Relay.unpack(data, compressed: first.compressed))
    }
}

struct RelayError: LocalizedError {
    var message: String
    var errorDescription: String? { message }
}
