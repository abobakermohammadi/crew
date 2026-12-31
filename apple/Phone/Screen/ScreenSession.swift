// One screen session from the phone: ticket, WebSocket, the handshake with Crew Screen on the Mac
// (Face ID signs it), then everything sealed end to end. Nothing typed or shown is kept.
import CryptoKit
import Security
import SwiftUI

@MainActor @Observable final class ScreenSession {
    enum Phase: Equatable { case idle, connecting, live, ended(String) }

    private(set) var phase: Phase = .idle
    private(set) var control = false
    private(set) var notice: String?
    private(set) var displays: [ScreenMessage.Display] = []
    private(set) var displayID = 0
    /// Latched ⌘ ⌥ ⌃ ⇧: they apply to the next click or key, then let go.
    var mods: Set<String> = []
    /// While adding this iPhone: the code to compare with the Mac's.
    private(set) var enrolCode: String?

    /// Set by the picture: video packets, and where the Mac's pointer or text cursor is.
    @ObservationIgnored var onPacket: (ScreenPacket) -> Void = { _ in }
    @ObservationIgnored var onPointer: (CGPoint) -> Void = { _ in }
    @ObservationIgnored var onCaret: (CGPoint) -> Void = { _ in }

    @ObservationIgnored private var socket: URLSessionWebSocketTask?
    @ObservationIgnored private var urlSession: URLSession?
    @ObservationIgnored private var loop: Task<Void, Never>?
    @ObservationIgnored private var lastTouch = Date.distantPast
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var sealer: ScreenSealer?
    @ObservationIgnored private var opener: ScreenOpener?
    @ObservationIgnored private var beat: Task<Void, Never>?
    @ObservationIgnored private var pendingMacKey: (key: Data, fingerprint: String)?

    var liveMods: [String] { ScreenKeys.modifiers.filter(mods.contains) }

    func start(machine: String) {
        run(machine: machine) { [self] generation, http in try await connect(http, machine: machine, run: generation) }
    }

    /// Adds this iPhone to the Mac. The person has to start it on the Mac too and compare codes.
    func enrol(machine: String) {
        run(machine: machine) { [self] generation, http in try await askToEnrol(http, run: generation) }
    }

    private func run(machine: String, _ work: @escaping @MainActor (Int, ScreenHTTP) async throws -> Void) {
        guard phase != .connecting, phase != .live else { return }
        generation += 1
        let run = generation
        phase = .connecting
        notice = nil
        enrolCode = nil
        loop = Task {
            do {
                let http = try await reach(machine: machine)
                guard run == generation else { return }
                try await work(run, http)
            } catch {
                guard run == generation else { return }
                finish((error as? LocalizedError)?.errorDescription ?? "The screen session ended.")
            }
        }
    }

    func end() {
        send(ScreenMessage(t: "bye"))
        finish("Closed.")
    }

    private func finish(_ why: String) {
        generation += 1
        loop?.cancel()
        loop = nil
        beat?.cancel()
        beat = nil
        sealer = nil
        opener = nil
        enrolCode = nil
        pendingMacKey = nil
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
        urlSession?.finishTasksAndInvalidate()
        urlSession = nil
        mods = []
        control = false
        phase = .ended(why)
    }

    private struct Status: Decodable { var machine: String; var installed, view, control, busy: Bool }
    private struct Ticket: Decodable { var ticket, mode: String }
    private struct Offer: Decodable { var commit: String; var pub, nonce: String? }
    private struct Done: Decodable { var ok: Bool }

    /// The first paired address that answers, and whether it is the machine asked for.
    private func reach(machine: String) async throws -> ScreenHTTP {
        guard let pairing = CrewStore.shared.client?.pairing else { throw CrewError(message: "Pair with your Mac first.") }
        let session = URLSession(configuration: .ephemeral, delegate: ScreenPinning(fingerprint: pairing.fp), delegateQueue: nil)
        urlSession = session
        // https only: anything else would skip the pin.
        for base in pairing.urls where base.scheme == "https" {
            let http = ScreenHTTP(session: session, base: base, pairing: pairing)
            do {
                let status: Status = try await http.call("v1/screen/status")
                guard machine.isEmpty || machine.caseInsensitiveCompare(status.machine) == .orderedSame else {
                    throw CrewError(message: "Screen is not on \(machine) yet.")
                }
                return http
            } catch is URLError {
                try Task.checkCancellation()
            }
        }
        throw CrewError(message: "Can't reach your Mac.")
    }

    private func connect(_ http: ScreenHTTP, machine: String, run: Int) async throws {
        guard let macKey = ScreenIdentity.macKey(http.pairing.fp) else {
            throw CrewError(message: "This iPhone is not added to your Mac yet.")
        }
        var handshake = PhoneHandshake(macKey: macKey, phoneKey: try ScreenIdentity.publicKey(), mode: "control")

        let bounds = UIScreen.main.nativeBounds
        let ticket: Ticket = try await http.call("v1/screen/ticket", post: ScreenMessage(t: "ticket", maxSide: Int(max(bounds.width, bounds.height)), mode: handshake.mode))
        guard run == generation else { return }

        var upgrade = http.request("v1/screen")
        var parts = URLComponents(url: upgrade.url!, resolvingAgainstBaseURL: false)!
        parts.scheme = "wss"
        upgrade.url = parts.url
        upgrade.setValue(ticket.ticket, forHTTPHeaderField: "X-Crew-Ticket")
        guard let session = urlSession else { return }
        let task = session.webSocketTask(with: upgrade)
        task.maximumMessageSize = 4 * 1024 * 1024
        socket = task
        task.resume()
        clear(handshake.e1)
        try await receive(task, &handshake, run: run)
    }

    private func receive(_ task: URLSessionWebSocketTask, _ handshake: inout PhoneHandshake, run: Int) async throws {
        var last = "Lost the connection to your Mac."
        while run == generation {
            let message: URLSessionWebSocketTask.Message
            do { message = try await task.receive() }
            catch { break }
            guard run == generation else { return }
            switch message {
            case .data(let data):
                // Only what opens with this session's key counts; anything else ends it.
                guard opener != nil, let (header, body) = try? opener!.open(data, headerLength: ScreenEnvelope.phoneHeader) else {
                    throw CrewError(message: "Something between you and your Mac changed the data. Closed.")
                }
                let flags = header[header.startIndex + 1]
                if flags & ScreenEnvelope.messageFlag != 0 {
                    if let m = try? JSONDecoder().decode(ScreenMessage.self, from: body) { handle(m) }
                } else if let packet = ScreenPacket(body) {
                    if phase != .live { phase = .live }
                    onPacket(packet)
                    if case let .frame(seq, _, _) = packet { clear(ScreenMessage(t: "ack", seq: seq)) }
                }
            case .string(let text):
                // Unsealed words from the gateway: only the handshake and why something ended.
                guard let m = try? JSONDecoder().decode(ScreenMessage.self, from: Data(text.utf8)) else { continue }
                if m.t == "e2", sealer == nil {
                    let accepted: (toSign: Data, control: Bool, sealer: ScreenSealer, opener: ScreenOpener)
                    do { accepted = try handshake.accept(m) }
                    catch { throw CrewError(message: "That is not the Mac you added. Closed.") }
                    let signature = try await ScreenIdentity.sign(accepted.toSign) // Face ID
                    guard run == generation else { return }
                    clear(ScreenMessage(t: "e3", sig: signature.base64EncodedString()))
                    control = accepted.control
                    sealer = accepted.sealer
                    opener = accepted.opener
                    startHeartbeat()
                } else if m.t == "error", let words = m.message {
                    finish(words)
                    return
                } else if m.t == "bye", let words = m.message {
                    last = Self.farewell(words)
                } else if m.t == "notice" {
                    notice = m.message
                }
            @unknown default:
                break
            }
        }
        guard run == generation else { return }
        finish(last)
    }

    // MARK: - Adding this iPhone

    private func askToEnrol(_ http: ScreenHTTP, run: Int) async throws {
        let first: Offer = try await http.call("v1/screen/enrol")
        let phoneKey = try ScreenIdentity.publicKey()
        let nonce = ScreenE2E.random()
        let _: Done = try await http.call("v1/screen/enrol", post: ScreenMessage(t: "enrol", nonce: nonce.base64EncodedString(), pub: phoneKey.base64EncodedString()))
        for _ in 0..<60 {
            try await Task.sleep(for: .seconds(1))
            let offer: Offer = try await http.call("v1/screen/enrol")
            guard let pub = offer.pub else { continue }
            let macKey = try ScreenE2E.data(pub, count: 65...65)
            let macNonce = try ScreenE2E.data(offer.nonce, count: 32...32)
            // Against the promise made before the Mac had seen our key.
            guard ScreenE2E.commitment(macKey: macKey, macNonce: macNonce).base64EncodedString() == first.commit else {
                throw CrewError(message: "The Mac's answer does not fit. Cancel on both and try again.")
            }
            guard run == generation else { return }
            pendingMacKey = (macKey, http.pairing.fp)
            enrolCode = ScreenE2E.code(macKey: macKey, phoneKey: phoneKey, macNonce: macNonce, phoneNonce: nonce)
            return
        }
        throw CrewError(message: "The Mac did not answer. Try again.")
    }

    func confirmEnrol(_ matches: Bool) {
        guard let pending = pendingMacKey else { return }
        if !matches { return finish("Not added. Press Cancel on the Mac too.") }
        do {
            try ScreenIdentity.saveMacKey(pending.key, pending.fingerprint)
            finish("Added. Confirm on the Mac, then open the screen.")
        } catch {
            finish("Could not save to the Keychain.")
        }
    }

    private static func farewell(_ why: String) -> String {
        why == "idle" ? "Closed after 5 minutes without a touch." : "Ended: \(why)."
    }

    private func handle(_ m: ScreenMessage) {
        switch m.t {
        case "ready":
            displays = m.displays ?? []
            displayID = m.id ?? 0
            control = m.control == true
        case "notice":
            notice = m.code == "unlocked" ? nil : m.message
            if m.code == "view-only" || m.code == "accessibility" { control = false; mods = [] }
        case "pointer": if let x = m.x, let y = m.y { onPointer(CGPoint(x: x, y: y)) }
        case "caret": if let x = m.x, let y = m.y { onCaret(CGPoint(x: x, y: y)) }
        default: break
        }
    }

    /// Unsealed, for the gateway: the handshake, flow control, closing.
    private func clear(_ message: ScreenMessage) {
        guard let socket, let data = try? JSONEncoder().encode(message) else { return }
        socket.send(.string(String(decoding: data, as: UTF8.self))) { _ in }
    }

    /// Everything the Mac acts on goes sealed.
    func send(_ message: ScreenMessage) {
        if ["keyframe", "bye", "touch"].contains(message.t) { clear(message) }
        sealed(message, kind: ScreenEnvelope.input)
    }

    private func sealed(_ message: ScreenMessage, kind: UInt8) {
        guard let socket, sealer != nil, let body = try? JSONEncoder().encode(message),
              let data = try? sealer!.seal(header: Data([kind]), body: ScreenEnvelope.pad(body)) else { return }
        socket.send(.data(data)) { _ in }
    }

    /// The Mac lets go of anything held if these stop for 2 seconds.
    private func startHeartbeat() {
        beat = Task { [weak self] in
            while !Task.isCancelled {
                self?.sealed(ScreenMessage(t: "hb"), kind: ScreenEnvelope.heartbeat)
                try? await Task.sleep(for: .milliseconds(600))
            }
        }
    }

    /// Keeps the session from idling out while the person is only looking around.
    func touched() {
        guard Date().timeIntervalSince(lastTouch) > 5 else { return }
        lastTouch = Date()
        send(ScreenMessage(t: "touch"))
    }

    func nextDisplay() {
        guard let i = displays.firstIndex(where: { $0.id == displayID }), displays.count > 1 else { return }
        send(ScreenMessage(t: "display", id: displays[(i + 1) % displays.count].id))
    }

    // MARK: - Keys

    func key(_ name: String, extra: [String] = []) {
        guard control else { return }
        send(ScreenMessage(t: "key", key: name, mods: ScreenKeys.modifiers.filter { mods.contains($0) || extra.contains($0) }))
        mods = []
    }

    func type(_ text: String) {
        guard control, !text.isEmpty else { return }
        if text == "\n" { return key("return") }
        if text == "\t" { return key("tab") }
        if !mods.isEmpty, text.count == 1 {
            return key(text == " " ? "space" : text.lowercased())
        }
        send(ScreenMessage(t: "text", text: text))
    }

    func paste() {
        guard control, let text = UIPasteboard.general.string, !text.isEmpty else { return }
        guard text.utf16.count <= 20_000 else { notice = "That is too long to paste."; return }
        send(ScreenMessage(t: "paste", text: text))
    }
}

private struct ScreenHTTP {
    let session: URLSession
    let base: URL
    let pairing: Pairing
    private struct Refusal: Decodable { var error: String }

    func request(_ path: String) -> URLRequest {
        var r = URLRequest(url: base.appending(path: path), timeoutInterval: 6)
        r.setValue(pairing.token, forHTTPHeaderField: "X-Crew-Token")
        return r
    }

    func call<T: Decodable>(_ path: String, post: ScreenMessage? = nil) async throws -> T {
        var r = request(path)
        if let post {
            r.httpMethod = "POST"
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.httpBody = try JSONEncoder().encode(post)
        }
        let (data, response) = try await session.data(for: r)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(code) else {
            throw CrewError(message: (try? JSONDecoder().decode(Refusal.self, from: data))?.error ?? "Your Mac answered with error \(code).")
        }
        guard let value = try? JSONDecoder().decode(T.self, from: data) else { throw CrewError(message: "Update Crew on your Mac.") }
        return value
    }
}

/// The same pin as GatewayClient: exactly the certificate that came with the pairing.
private final class ScreenPinning: NSObject, URLSessionTaskDelegate, URLSessionWebSocketDelegate, Sendable {
    private let fingerprint: String
    init(fingerprint: String) { self.fingerprint = fingerprint.lowercased() }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        check(challenge, completionHandler)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        check(challenge, completionHandler)
    }

    private func check(_ challenge: URLAuthenticationChallenge,
                       _ done: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust,
              let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first
        else { return done(.cancelAuthenticationChallenge, nil) }
        let digest = SHA256.hash(data: SecCertificateCopyData(leaf) as Data)
        guard digest.map({ String(format: "%02x", $0) }).joined() == fingerprint else {
            return done(.cancelAuthenticationChallenge, nil)
        }
        done(.useCredential, URLCredential(trust: trust))
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
