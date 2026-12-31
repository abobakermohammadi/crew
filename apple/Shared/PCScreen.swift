// The owner's Windows PC on the iPhone and the Mac: the client of docs/DESIGN.md "Windows screen".
// Everything shown or typed lives in memory only and is dropped when the session ends.
#if os(iOS) || os(macOS)
import CoreGraphics
import CryptoKit
import Foundation
import ImageIO
import LocalAuthentication
import Observation
import Security

/// This app's key for seeing the PC, and the PCs it has trusted. Signing asks for Face ID,
/// Touch ID or the password every time.
struct PCKeys: Sendable {
    var name: String
    var publicKey: @Sendable () throws -> Data
    var sign: @Sendable (Data) async throws -> Data
    var trusted: @Sendable (String) -> Data?
    var trust: @Sendable (String, Data) throws -> Void

    static func device(_ name: String) -> PCKeys {
        PCKeys(name: name, publicKey: {
            guard SecureEnclave.isAvailable else { throw CrewError(message: "This device has no Secure Enclave for the key.") }
            if let blob = read("key"), let key = try? SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob) {
                return key.publicKey.x963Representation
            }
            guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                                                               [.privateKeyUsage, .userPresence], nil) else {
                throw CrewError(message: "Set a passcode on this device first.")
            }
            let made = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access)
            try write("key", made.dataRepresentation)
            return made.publicKey.x963Representation
        }, sign: { data in
            try await Task.detached {
                let context = LAContext()
                context.localizedReason = "Open your PC's screen"
                guard let blob = read("key") else { throw CrewError(message: "Open the screen again.") }
                do {
                    return try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob, authenticationContext: context)
                        .signature(for: data).derRepresentation
                } catch { throw CrewError(message: "Not unlocked.") }
            }.value
        }, trusted: { read("pc:" + $0) }, trust: { try write("pc:" + $0, $1) })
    }

    private static func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "com.yourname.crew.pcscreen",
         kSecAttrAccount as String: account]
    }
    private static func read(_ account: String) -> Data? {
        var q = query(account)
        q[kSecReturnData as String] = true
        var out: CFTypeRef?
        return SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess ? out as? Data : nil
    }
    private static func write(_ account: String, _ data: Data) throws {
        SecItemDelete(query(account) as CFDictionary)
        var q = query(account)
        q[kSecValueData as String] = data
        q[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        guard SecItemAdd(q as CFDictionary, nil) == errSecSuccess else { throw CrewError(message: "Could not save to the Keychain.") }
    }
}

@MainActor @Observable final class PCScreen {
    enum Phase: Equatable { case idle, connecting, compare(String), live, ended(String) }

    private(set) var phase = Phase.idle
    /// The whole picture as last received. Nil whenever no session is live.
    private(set) var picture: CGImage?
    private(set) var displays: [ScreenMessage.Display] = []
    private(set) var displayID = 0
    /// The PC lets this device control. It is only switched on at the PC.
    private(set) var allowed = false
    /// This session was opened for control. Every session starts in View.
    private(set) var controlling = false
    /// Latched Ctrl, Alt, Shift, Win: they apply to the next click or key, then let go.
    var mods: Set<String> = []
    /// The new picture has been shown and acknowledged. Until then nothing is sent.
    private(set) var armed = false
    /// The person has clicked in this picture, so typing has a place to go.
    private(set) var focused = false
    var control: Bool { phase == .live && controlling && armed }
    var canType: Bool { control && focused }
    /// The code of this device's own key, worked out here. The PC shows the same one at setup.
    var ownCode: String? { (try? keys.publicKey()).map(Self.code) }

    @ObservationIgnored private let keys: PCKeys
    @ObservationIgnored private var run = 0
    @ObservationIgnored private var work: Task<Void, Never>?
    @ObservationIgnored private var beat: Task<Void, Never>?
    @ObservationIgnored private var session: URLSession?
    @ObservationIgnored private var socket: URLSessionWebSocketTask?
    @ObservationIgnored private var sealer: ScreenSealer?
    @ObservationIgnored private var opener: ScreenOpener?
    @ObservationIgnored private var offered: (id: String, key: Data, toSign: Data, control: Bool, sealer: ScreenSealer, opener: ScreenOpener)?
    @ObservationIgnored private var canvas: CGContext?
    @ObservationIgnored private var needFull = true
    @ObservationIgnored private var moved = Date.distantPast
    @ObservationIgnored private var scrolled = Date.distantPast
    @ObservationIgnored private var wheel = CGSize.zero
    @ObservationIgnored private var touchedAt = Date.distantPast
    @ObservationIgnored private var holding = false
    @ObservationIgnored private var wanted = "view"
    @ObservationIgnored private var target: (machine: String, pairing: Pairing, maxSide: Int)?

    init(keys: PCKeys) { self.keys = keys }

    /// The 12 digits shown on both sides.
    nonisolated static func code(_ key: Data) -> String {
        let hex = SHA256.hash(data: key).prefix(6).map { String(format: "%02X", $0) }.joined()
        return stride(from: 0, to: 12, by: 4).map { String(hex.dropFirst($0).prefix(4)) }.joined(separator: " ")
    }

    /// Tells the gateway this app exists, so the PC's setup can offer to trust it. Sends the public key only.
    static func register(_ client: GatewayClient, keys: PCKeys) async {
        struct Body: Encodable { var pub, name: String }
        struct Reply: Decodable { var ok: Bool }
        guard let key = try? keys.publicKey() else { return }
        let _: Reply? = try? await client.post("v1/screen/windows/viewer", json: Body(pub: key.base64EncodedString(), name: keys.name))
    }

    // MARK: - Session

    /// Opens in View.
    func start(machine: String, pairing: Pairing, maxSide: Int) {
        switch phase {
        case .idle, .ended: break
        default: return
        }
        target = (machine, pairing, maxSide)
        open(mode: "view", switching: false)
    }

    /// The PC's bar says watching or controlling, so changing it opens a new session.
    func setControl(_ on: Bool) {
        guard phase == .live, on != controlling, allowed || !on else { return }
        release()
        plain(ScreenMessage(t: "bye"))
        finish("")
        open(mode: on ? "control" : "view", switching: true)
    }

    private func open(mode: String, switching: Bool) {
        guard let (machine, pairing, maxSide) = target else { return }
        wanted = mode
        run += 1
        let mine = run
        phase = .connecting
        work = Task {
            do { try await connect(machine: machine, pairing: pairing, maxSide: maxSide, switching: switching, run: mine) }
            catch {
                guard mine == run else { return }
                finish((error as? CrewError)?.message ?? "Lost the connection to your PC.")
            }
        }
    }

    func end() {
        switch phase {
        case .idle, .ended: return
        default: break
        }
        if sealer != nil { plain(ScreenMessage(t: "bye")) }
        finish("Stopped.")
    }

    private func finish(_ why: String) {
        run += 1
        work?.cancel()
        work = nil
        beat?.cancel()
        beat = nil
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
        session?.finishTasksAndInvalidate()
        session = nil
        sealer = nil
        opener = nil
        offered = nil
        canvas = nil
        picture = nil
        displays = []
        allowed = false
        armed = false
        focused = false
        holding = false
        controlling = false
        mods = []
        phase = .ended(why)
    }

    private struct Ticket: Decodable { var ticket: String }
    private struct Registered: Decodable { var ok: Bool }
    private struct Refusal: Decodable { var error: String }

    private func connect(machine: String, pairing: Pairing, maxSide: Int, switching: Bool, run mine: Int) async throws {
        let mineKey = try keys.publicKey()
        let session = URLSession(configuration: .ephemeral, delegate: PCPinning(fingerprint: pairing.fp), delegateQueue: nil)
        self.session = session

        func request(_ base: URL, _ path: String) -> URLRequest {
            var r = URLRequest(url: base.appending(path: path), timeoutInterval: 8)
            r.setValue(pairing.token, forHTTPHeaderField: "X-Crew-Token")
            return r
        }
        func post<T: Decodable>(_ base: URL, _ path: String, _ body: [String: String], maxSide: Int? = nil) async throws -> T {
            var r = request(base, path)
            r.httpMethod = "POST"
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            var json: [String: Any] = body
            if let maxSide { json["maxSide"] = maxSide }
            r.httpBody = try JSONSerialization.data(withJSONObject: json)
            let (data, response) = try await session.data(for: r)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard status == 200, let value = try? JSONDecoder().decode(T.self, from: data) else {
                throw CrewError(message: (try? JSONDecoder().decode(Refusal.self, from: data))?.error ?? "Update Crew on your Mac.")
            }
            return value
        }

        // Registering also finds the address that answers. Only https, anything else would skip the pin.
        var found: URL?
        for base in pairing.urls where base.scheme == "https" {
            do {
                let _: Registered = try await post(base, "v1/screen/windows/viewer", ["pub": mineKey.base64EncodedString(), "name": keys.name])
                found = base
                break
            } catch is URLError {
                try Task.checkCancellation()
            }
        }
        guard let base = found else { throw CrewError(message: "Can't reach your Mac.") }
        // Right after switching, the PC may still be closing the last session.
        var found2: Ticket?
        for attempt in 1...6 {
            if switching { try await Task.sleep(for: .milliseconds(500)) }
            guard mine == run else { return }
            do {
                found2 = try await post(base, "v1/screen/windows/ticket", ["machine": machine, "mode": wanted], maxSide: maxSide)
                break
            } catch { if !switching || attempt == 6 { throw error } }
        }
        guard mine == run, let ticket = found2 else { return }

        var upgrade = request(base, "v1/screen/windows")
        var parts = URLComponents(url: upgrade.url!, resolvingAgainstBaseURL: false)!
        parts.scheme = "wss"
        upgrade.url = parts.url
        upgrade.setValue(ticket.ticket, forHTTPHeaderField: "X-Crew-Ticket")
        let task = session.webSocketTask(with: upgrade)
        task.maximumMessageSize = 4 * 1024 * 1024
        socket = task
        task.resume()
        try await receive(task, pcID: pairing.fp + ":" + machine, key: mineKey, run: mine)
    }

    private func receive(_ task: URLSessionWebSocketTask, pcID: String, key: Data, run mine: Int) async throws {
        var handshake: PhoneHandshake?
        var answered = false
        while mine == run {
            let message = try await task.receive()
            guard mine == run else { return }
            switch message {
            case .data(let data):
                // Only what opens with this session's key counts.
                guard opener != nil, let (header, body) = try? opener!.open(data, headerLength: ScreenEnvelope.phoneHeader),
                      header[header.startIndex] == ScreenEnvelope.toPhone else {
                    throw CrewError(message: "Something between you and your PC changed the data. Closed.")
                }
                let head = Data(header)
                if head[1] == ScreenEnvelope.messageFlag {
                    guard let m = try? JSONDecoder().decode(ScreenMessage.self, from: body) else { continue }
                    if m.t == "ready" { try ready(m) }
                    else if m.t == "error" { return finish(m.message ?? "The PC closed the screen.") }
                } else {
                    try draw(Data(body), head: head)
                }
            case .string(let text):
                // Unsealed words from the gateway: the handshake and why something ended.
                guard let m = try? JSONDecoder().decode(ScreenMessage.self, from: Data(text.utf8)) else { continue }
                if m.t == "start", handshake == nil, let mode = m.mode {
                    let new = PhoneHandshake(macKey: Data(), phoneKey: key, mode: mode)
                    var hello = new.e1
                    hello.pub = key.base64EncodedString()
                    handshake = new
                    plain(hello)
                } else if m.t == "e2", !answered, handshake != nil {
                    answered = true
                    let theirs = try ScreenE2E.data(m.pub, count: 65...65)
                    let known = keys.trusted(pcID)
                    if let known, known != theirs { throw CrewError(message: "This is not the PC you trusted. Closed.") }
                    handshake!.macKey = theirs
                    let accepted: (toSign: Data, control: Bool, sealer: ScreenSealer, opener: ScreenOpener)
                    do { accepted = try handshake!.accept(m) }
                    catch { throw CrewError(message: "The PC's answer does not check out. Closed.") }
                    offered = (pcID, theirs, accepted.toSign, accepted.control, accepted.sealer, accepted.opener)
                    if known != nil { prove(run: mine) } else { phase = .compare(Self.code(theirs)) }
                } else if m.t == "bye" {
                    return finish(Self.farewell(m.code, beforePC: !answered))
                }
            @unknown default:
                break
            }
        }
    }

    /// First use of this PC: the person says whether both codes are the same.
    func confirm(_ same: Bool) {
        guard case .compare = phase, let offered else { return }
        guard same else { return finish("Not trusted. The code must be the one Install Crew showed on your PC.") }
        do { try keys.trust(offered.id, offered.key) } catch { return finish("Could not save to the Keychain.") }
        phase = .connecting
        prove(run: run)
    }

    private func prove(run mine: Int) {
        guard let offered else { return }
        Task {
            do {
                let signature = try await keys.sign(offered.toSign)
                guard mine == run else { return }
                sealer = offered.sealer
                opener = offered.opener
                plain(ScreenMessage(t: "e3", sig: signature.base64EncodedString()))
                startBeat()
            } catch {
                guard mine == run else { return }
                finish((error as? CrewError)?.message ?? "Not unlocked.")
            }
        }
    }

    private func startBeat() {
        beat = Task { [weak self] in
            while !Task.isCancelled {
                self?.sealed(ScreenMessage(t: "hb"), kind: ScreenEnvelope.heartbeat)
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    private static func farewell(_ code: String?, beforePC: Bool) -> String {
        switch code {
        case "pairing": "Your PC does not know this device yet. Run Install Crew on the PC again."
        case "connection" where beforePC: "Your PC does not know this device yet. Run Install Crew on the PC again."
        case "unavailable": "Your PC did not answer."
        case "timeout": "It took too long. Try again."
        case "closed": "The screen was closed."
        default: "Lost the connection to your PC."
        }
    }

    // MARK: - Picture

    private func ready(_ m: ScreenMessage) throws {
        guard let w = m.w, let h = m.h, (1...1920).contains(w), (1...1920).contains(h),
              let context = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
        else { throw CrewError(message: "The PC sent an odd screen size.") }
        canvas = context
        needFull = true
        picture = nil
        displays = m.displays ?? []
        displayID = m.id ?? 0
        controlling = m.control == true
        allowed = m.may == true
        armed = false
        focused = false
        mods = []
    }

    /// `[2, flags, 0, 0, seq, count]` then rectangles of JPEG. All are checked, then shown together.
    private func draw(_ d: Data, head: Data) throws {
        let bad = CrewError(message: "The PC sent a broken picture. Closed.")
        var at = 0
        func number(_ bytes: Int) throws -> Int {
            guard at + bytes <= d.count else { throw bad }
            defer { at += bytes }
            return d[at..<at + bytes].reduce(0) { $0 << 8 | Int($1) }
        }
        guard let canvas, try number(1) == 2, try number(1) == Int(head[1]), try number(2) == 0 else { throw bad }
        let seq = try number(4)
        guard seq == head[4..<8].reduce(0, { $0 << 8 | Int($1) }) else { throw bad }
        let full = head[1] == ScreenEnvelope.keyframeFlag
        let ack = ScreenMessage(t: "ack", seq: UInt32(truncatingIfNeeded: seq))
        if needFull && !full {
            sealed(ScreenMessage(t: "keyframe"), kind: ScreenEnvelope.input)
            return plain(ack)
        }
        for _ in 0..<(try number(2)) {
            let x = try number(2), y = try number(2), w = try number(2), h = try number(2), length = try number(4)
            guard w > 0, h > 0, x + w <= canvas.width, y + h <= canvas.height, length > 0, at + length <= d.count,
                  let source = CGImageSourceCreateWithData(d.subdata(in: at..<at + length) as CFData, nil),
                  let part = CGImageSourceCreateImageAtIndex(source, 0, nil), part.width == w, part.height == h else { throw bad }
            at += length
            canvas.draw(part, in: CGRect(x: x, y: canvas.height - y - h, width: w, height: h))
        }
        guard at == d.count else { throw bad }
        needFull = false
        picture = canvas.makeImage()
        if phase != .live { phase = .live }
        plain(ack)
        if full { armed = true }
    }

    // MARK: - Input

    private func plain(_ message: ScreenMessage) {
        guard let socket, let data = try? JSONEncoder().encode(message) else { return }
        socket.send(.string(String(decoding: data, as: UTF8.self))) { _ in }
    }

    private func sealed(_ message: ScreenMessage, kind: UInt8) {
        guard let socket, sealer != nil, let body = try? JSONEncoder().encode(message),
              let data = try? sealer!.seal(header: Data([kind]), body: ScreenEnvelope.pad(body)) else { return }
        socket.send(.data(data)) { _ in }
    }

    private func input(_ message: ScreenMessage) {
        guard control else { return }
        sealed(message, kind: ScreenEnvelope.input)
    }

    /// Keeps the PC's 10 quiet minutes from running while the person is only looking around.
    func touched() {
        guard phase == .live, Date().timeIntervalSince(touchedAt) > 5 else { return }
        touchedAt = Date()
        sealed(ScreenMessage(t: "touch"), kind: ScreenEnvelope.input)
    }

    func show(display id: Int) {
        guard phase == .live, id != displayID else { return }
        release()
        armed = false
        focused = false
        sealed(ScreenMessage(t: "display", id: id), kind: ScreenEnvelope.input)
    }

    private var latched: [String] { ["ctrl", "alt", "shift", "win"].filter(mods.contains) }

    /// `t` is click, down or up. Positions are 0...1 across the chosen monitor.
    func pointer(_ t: String, at p: CGPoint, right: Bool = false, count: Int = 1) {
        guard control else { return }
        holding = t == "down"
        if t != "up" { focused = true }
        input(ScreenMessage(t: t, x: p.x, y: p.y, b: right ? "right" : "left", n: count, mods: latched))
        if t != "down" { mods = [] }
    }

    func move(to p: CGPoint) {
        guard Date().timeIntervalSince(moved) > 0.03 else { return }
        moved = Date()
        input(ScreenMessage(t: "move", x: p.x, y: p.y))
    }

    /// Parts of the screen's size; positive moves the content with the finger.
    func scroll(at p: CGPoint, by d: CGSize) {
        wheel.width += d.width
        wheel.height += d.height
        guard Date().timeIntervalSince(scrolled) > 0.05 else { return }
        scrolled = Date()
        let dx = min(1, max(-1, wheel.width)), dy = min(1, max(-1, wheel.height))
        wheel = .zero
        input(ScreenMessage(t: "scroll", x: p.x, y: p.y, dx: dx, dy: dy, mods: latched))
    }

    func release() {
        guard holding else { return }
        holding = false
        // Sent even when leaving Control, so no button stays down on the PC.
        sealed(ScreenMessage(t: "release"), kind: ScreenEnvelope.input)
    }

    /// Key names of docs/DESIGN.md. Command from an Apple keyboard means Ctrl there.
    func key(_ name: String, extra: [String] = []) {
        guard canType else { return }
        let all = Set(latched + extra.map { $0 == "cmd" ? "ctrl" : $0 })
        input(ScreenMessage(t: "key", key: name, mods: ["ctrl", "alt", "shift", "win"].filter(all.contains)))
        mods = []
    }

    func type(_ text: String) {
        guard canType, !text.isEmpty else { return }
        if text == "\n" || text == "\r" { return key("return") }
        if text == "\t" { return key("tab") }
        if !mods.isEmpty, text.count == 1 { return key(text == " " ? "space" : text.lowercased()) }
        input(ScreenMessage(t: "text", text: text))
    }

    /// The text is typed on the PC, never put on its clipboard. False when it is too long.
    @discardableResult func paste(_ text: String) -> Bool {
        guard text.utf16.count <= 20_000 else { return false }
        guard canType else { return true }
        for piece in ScreenPaste.chunks(text.replacingOccurrences(of: "\r\n", with: "\n"), size: 4000) {
            input(ScreenMessage(t: "paste", text: String(decoding: piece, as: UTF16.self)))
        }
        return true
    }
}

/// The same pin as GatewayClient: exactly the certificate that came with the pairing.
private final class PCPinning: NSObject, URLSessionTaskDelegate, Sendable {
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
#endif
