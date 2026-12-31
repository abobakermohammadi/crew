import CryptoKit
import Foundation
import os
import Security

struct CrewError: LocalizedError {
    /// Another account that still has room, offered with code "account_out".
    struct Better: Codable, Hashable, Sendable { var id: String; var label: String; var left: Int }
    var message: String
    var code: String? = nil
    var better: Better? = nil
    var status: Int? = nil
    var errorDescription: String? { message }
}

/// Talks to the Mac gateway. The gateway's certificate is self-signed, so `PinnedDelegate`
/// is the only thing that says we are talking to the right computer.
struct GatewayClient: Sendable {
    let pairing: Pairing
    private let transport: Transport

    init(pairing: Pairing) {
        self.pairing = pairing
        transport = Transport(pairing: pairing)
    }

    /// Call after the app was away or the network changed: the address that worked may be gone.
    /// It is still tried first, but with a short wait, before anything long or anything sent.
    func recheckAddress() { transport.recheck() }

    func state(since: String?, wait: Int) async throws -> CrewState {
        // Until one address has answered, don't long poll: a dead address should fail fast.
        // Through the iPhone the wait is kept short by the relay itself.
        let wait = transport.preferred == nil && !transport.relaying ? 0 : wait
        var query: [URLQueryItem] = []
        if let since, !since.isEmpty { query.append(.init(name: "since", value: since)) }
        if wait > 0 { query.append(.init(name: "wait", value: String(wait))) }
        return try await get("v1/state", query: query, timeout: wait > 0 ? Double(wait) + 10 : 6)
    }

    /// With `since` (a `Chat.rev`) and `wait`, holds until the chat changes, like `state`.
    func chat(agent: String, limit: Int, since: String? = nil, wait: Int = 0) async throws -> Chat {
        let wait = transport.preferred == nil && !transport.relaying ? 0 : wait
        var query: [URLQueryItem] = [.init(name: "agent", value: agent), .init(name: "limit", value: String(limit))]
        if let since, !since.isEmpty { query.append(.init(name: "since", value: since)) }
        if wait > 0 { query.append(.init(name: "wait", value: String(wait))) }
        return try await get("v1/chat", query: query, timeout: wait > 0 ? Double(wait) + 10 : 15)
    }

    func send(agent: String, text: String, requestId: UUID) async throws {
        let _: Ignored = try await post("v1/send", json: ["agent": agent, "text": text, "requestId": requestId.uuidString])
    }

    func answer(approval: String, allow: Bool, answers: [String: String]?) async throws {
        struct Body: Encodable { var approval, behavior: String; var answers: [String: String]? }
        let _: Ignored = try await post("v1/answer", json: Body(approval: approval, behavior: allow ? "allow" : "deny", answers: answers))
    }

    /// One of Chief's buttons.
    func chiefAction(id: String) async throws {
        let _: Ignored = try await post("v1/chief/action", json: ["id": id])
    }

    func stop(agent: String) async throws {
        let _: Ignored = try await post("v1/stop", json: ["agent": agent])
    }

    func setAway(_ on: Bool) async throws -> Bool {
        struct Away: Decodable { var away: Bool }
        let reply: Away = try await post("v1/away", json: ["on": on])
        return reply.away
    }

    /// Uploads the recording, then deletes the file whether or not the upload worked.
    func voice(file: URL, agent: String?) async throws -> VoiceDraft {
        defer { try? FileManager.default.removeItem(at: file) }
        let audio = try Data(contentsOf: file)
        return try await perform("POST", "v1/voice", query: agent.map { [.init(name: "agent", value: $0)] } ?? [],
                                 body: audio, type: "audio/mp4", timeout: 90)
    }

    func handoff(from: String, to: String, note: String?) async throws -> Draft {
        var body = ["from": from, "to": to]
        if let note { body["note"] = note }
        return try await post("v1/handoff", json: body, timeout: 90)
    }

    func brief() async throws -> Brief { try await get("v1/brief", timeout: 45) }

    func awayStatus() async throws -> AwayAnswer { try await get("v1/away", timeout: 6) }

    enum AwayProbeResult: Equatable, Sendable { case reachable, certMismatch, unreachable }

    /// Probes one validated Tailscale address over the exact same pinned certificate.
    func probeAway(url: URL, timeout: Double = 5) async -> AwayProbeResult {
        guard let safe = AwayAddressRule.validatedAwayURL(url.absoluteString) else { return .unreachable }
        var request = URLRequest(url: safe.appending(path: "v1/away"), timeoutInterval: timeout)
        request.httpMethod = "GET"
        request.setValue(pairing.token, forHTTPHeaderField: "X-Crew-Token")
        if let device = Self.device(nil) { request.setValue(device, forHTTPHeaderField: "x-crew-device") }
        do {
            let (_, response) = try await transport.session.data(for: request)
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            return (200..<300).contains(code) ? .reachable : .unreachable
        } catch let error as URLError {
            if error.code == .cancelled || error.code == .serverCertificateUntrusted { return .certMismatch }
            return .unreachable
        } catch {
            return .unreachable
        }
    }

    func register(pushToken: Data, kind: String) async throws {
        #if DEBUG
        let environment = "development"
        #else
        let environment = "production"
        #endif
        let token = pushToken.map { String(format: "%02x", $0) }.joined()
        let _: Ignored = try await post("v1/device", json: ["pushToken": token, "kind": kind, "environment": environment])
    }

    // MARK: - Plumbing

    private struct Ignored: Decodable {}
    private struct Failure: Decodable { var error: String; var code: String?; var better: CrewError.Better? }

    func get<T: Decodable>(_ path: String, query: [URLQueryItem] = [], timeout: Double = 15) async throws -> T {
        try await perform("GET", path, query: query, body: nil, type: nil, timeout: timeout)
    }

    func post<T: Decodable>(_ path: String, json: some Encodable, timeout: Double = 20) async throws -> T {
        try await perform("POST", path, query: [], body: try JSONEncoder().encode(json), type: "application/json", timeout: timeout)
    }

    private func perform<T: Decodable>(_ method: String, _ path: String, query: [URLQueryItem], body: Data?,
                                       type: String?, timeout: Double) async throws -> T {
        let (code, data) = try await exchange(method, path, query: query, body: body, type: type, timeout: timeout)
        guard (200..<300).contains(code) else {
            let failure = try? JSONDecoder().decode(Failure.self, from: data)
            throw CrewError(message: failure?.error ?? "Your Mac answered with error \(code).",
                            code: failure?.code, better: failure?.better, status: code)
        }
        if T.self == Ignored.self, let ignored = Ignored() as? T { return ignored }
        if T.self == Data.self, let raw = data as? T { return raw } // bytes as sent, not JSON
        do { return try JSONDecoder().decode(T.self, from: data) }
        catch { throw CrewError(message: "Your Mac sent something Crew can't read. Update both.") }
    }

    /// Directly when that works; on the watch, through the iPhone when it doesn't.
    private func exchange(_ method: String, _ path: String, query: [URLQueryItem], body: Data?,
                          type: String?, timeout: Double) async throws -> (Int, Data) {
        // Find a working way before sending something that must not be sent twice.
        if method != "GET", transport.preferred == nil, !transport.relaying { _ = try await state(since: nil, wait: 0) }

        #if os(watchOS)
        let request = RelayRequest(method: method, path: path, query: query.map { [$0.name, $0.value ?? ""] },
                                   body: body, timeout: timeout, fp: pairing.fp)
        if transport.relaying, Relay.allows(method, path) {
            if await PhoneLink.shared.reachable { return try await relay(request) }
            transport.relay(false)
        }
        #endif

        do {
            return try await direct(method, path, query: query, body: body, type: type, timeout: timeout)
        } catch let failure as DirectFailure {
            #if os(watchOS)
            if Relay.shouldRelay(method: method, path: path, neverArrived: failure.neverArrived,
                                 wrongCertificate: failure.wrongCertificate), await PhoneLink.shared.reachable {
                return try await relay(request)
            }
            #endif
            throw failure.error
        }
    }

    #if os(watchOS)
    private func relay(_ request: RelayRequest) async throws -> (Int, Data) {
        do {
            let reply = try await RelayClient.perform(request) { try await PhoneLink.shared.exchange($0) }
            transport.relay(true)
            return reply
        } catch {
            try Task.checkCancellation()
            transport.relay(false)
            let why = request.path == "v1/voice" ? "Voice didn't get through your iPhone. Type instead." : error.localizedDescription
            throw CrewError(message: why)
        }
    }
    #endif

    /// The kind of app and its build, so the Mac can say "iPhone connected". The Mac app sends nothing.
    static func device(_ kind: String?) -> String? {
        #if os(iOS)
        let own: String? = "iphone"
        #elseif os(watchOS)
        let own: String? = "watch"
        #else
        let own: String? = nil
        #endif
        guard let kind = kind ?? own else { return nil }
        let build = (Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "").filter(\.isNumber)
        return kind + "/" + (build.isEmpty ? "0" : build)
    }

    private struct DirectFailure: Error { var error: CrewError; var neverArrived: Bool; var wrongCertificate: Bool }

    /// Straight to the Mac, pinned. The iPhone also uses this to answer the watch.
    func direct(_ method: String, _ path: String, query: [URLQueryItem], body: Data?,
                type: String?, timeout: Double, kind: String? = nil) async throws -> (Int, Data) {
        // Only https: a plain http address would skip the certificate check and leak the token.
        var urls = pairing.urls.filter { $0.scheme == "https" }
        if let good = transport.lastGood { urls = [good] + urls.filter { $0 != good } }
        var last = DirectFailure(error: CrewError(message: "The pairing has no usable address. Pair again."),
                                 neverArrived: true, wrongCertificate: false)

        for base in urls {
            var url = base.appending(path: path)
            if !query.isEmpty { url.append(queryItems: query) }
            var request = URLRequest(url: url, timeoutInterval: timeout)
            request.httpMethod = method
            request.httpBody = body
            request.setValue(pairing.token, forHTTPHeaderField: "X-Crew-Token")
            if let device = Self.device(kind) { request.setValue(device, forHTTPHeaderField: "x-crew-device") }
            if let type { request.setValue(type, forHTTPHeaderField: "Content-Type") }

            do {
                let (data, response) = try await transport.session.data(for: request)
                transport.preferred = base
                transport.relay(false)
                return ((response as? HTTPURLResponse)?.statusCode ?? 0, data)
            } catch let error as URLError {
                try Task.checkCancellation()
                if transport.preferred == base { transport.preferred = nil }
                // A POST moves to the next address only when it surely never arrived.
                let neverArrived: Set<URLError.Code> = [.cannotConnectToHost, .cannotFindHost, .dnsLookupFailed,
                                                        .secureConnectionFailed, .cancelled, .notConnectedToInternet]
                let unsent = neverArrived.contains(error.code)
                last = DirectFailure(error: Self.human(error), neverArrived: unsent,
                                     wrongCertificate: error.code == .cancelled || error.code == .serverCertificateUntrusted)
                if method != "GET", !unsent { break }
            }
        }
        throw last
    }

    private static func human(_ error: URLError) -> CrewError {
        switch error.code {
        // We cancel the challenge ourselves when the certificate is not the paired one.
        case .cancelled, .serverCertificateUntrusted:
            CrewError(message: "That computer's certificate doesn't match. Pair again.")
        case .timedOut: CrewError(message: "Your Mac didn't answer in time.", code: "unreachable")
        case .notConnectedToInternet: CrewError(message: "No network.", code: "unreachable")
        default: CrewError(message: "Can't reach your Mac.", code: "unreachable")
        }
    }
}

private final class Transport: Sendable {
    let session: URLSession
    private struct Address { var preferred: URL?, lastGood: URL?; var relayUntil = Date.distantPast }
    private let address = OSAllocatedUnfairLock(initialState: Address())
    /// The address that works right now, or nil when that has to be checked first.
    var preferred: URL? {
        get { address.withLock { $0.preferred } }
        set { address.withLock { $0.preferred = newValue; $0.lastGood = newValue } }
    }
    /// Where to look first.
    var lastGood: URL? { address.withLock { $0.lastGood } }
    func recheck() { address.withLock { $0.preferred = nil } }
    /// Going through the iPhone. Direct is tried again after two minutes.
    var relaying: Bool { address.withLock { $0.relayUntil > .now } }
    func relay(_ on: Bool) { address.withLock { $0.relayUntil = on ? .now + 120 : .distantPast } }

    init(pairing: Pairing) {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        // Two long polls (state and chat) must never make an answer or a send wait for a connection.
        config.httpMaximumConnectionsPerHost = 8
        session = URLSession(configuration: config, delegate: PinnedDelegate(fingerprint: pairing.fp), delegateQueue: nil)
    }

    deinit { session.finishTasksAndInvalidate() }
}

/// Accepts exactly one leaf certificate: the one whose DER SHA-256 came with the pairing.
private final class PinnedDelegate: NSObject, URLSessionTaskDelegate, Sendable {
    private let fingerprint: String
    init(fingerprint: String) { self.fingerprint = fingerprint.lowercased() }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust,
              let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first
        else { return completionHandler(.cancelAuthenticationChallenge, nil) }
        let digest = SHA256.hash(data: SecCertificateCopyData(leaf) as Data)
        guard digest.map({ String(format: "%02x", $0) }).joined() == fingerprint else {
            return completionHandler(.cancelAuthenticationChallenge, nil)
        }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
