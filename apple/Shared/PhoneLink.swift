import CryptoKit
import Foundation
import Observation
import WatchConnectivity

/// Hands the pairing from the iPhone to the watch.
/// Both apps call `activate()` at launch; the phone calls `send(_:)` after pairing and `sendUnpair()` after unpairing.
/// What the watch's pair screen says while it has no pairing.
@MainActor @Observable final class PhoneStatus {
    enum Phase: Equatable { case waiting, asking, unreachable, phoneNotPaired, failed(String) }
    fileprivate(set) var phase = Phase.waiting
}

@MainActor final class PhoneLink: NSObject {
    let status = PhoneStatus()
    static let shared = PhoneLink()
    private static let key = "pairing"
    private static let unpairedKey = "unpaired"
    /// Watch: digest of the last pairing taken from the phone.
    private static let appliedKey = "phonePairingDigest"
    private static let styleKey = "style"
    /// Watch: the style last sent by the phone. iPhone: the one last sent to the watch.
    private static let phoneStyleKey = "phoneStyle"
    #if os(iOS)
    private var client: GatewayClient?
    private lazy var server = RelayServer { [weak self] request in
        guard let self else { throw RelayError(message: "Open Crew on your iPhone.") }
        return try await self.run(request)
    }
    #endif

    func activate() {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        if session.delegate == nil {
            session.delegate = self
            session.activate()
            #if os(iOS)
            // The watch follows a change of style at once.
            NotificationCenter.default.addObserver(forName: UserDefaults.didChangeNotification, object: nil, queue: .main) { _ in
                Task { @MainActor in
                    let style = UserDefaults.standard.string(forKey: Self.styleKey) ?? "clean"
                    if style != UserDefaults.standard.string(forKey: Self.phoneStyleKey) { self.sync() }
                }
            }
            #endif
        } else {
            sync()
        }
    }

    /// iPhone only. Safe to call before activation finishes: it is sent again then.
    func send(_ p: Pairing) {
        #if os(iOS)
        UserDefaults.standard.removeObject(forKey: Self.unpairedKey)
        guard let data = try? JSONEncoder().encode(p) else { return }
        push([Self.key: data])
        #endif
    }

    /// iPhone only. Call after unpairing; the watch forgets the Mac if it got it from this phone.
    func sendUnpair() {
        #if os(iOS)
        let now = Date().timeIntervalSince1970
        UserDefaults.standard.set(now, forKey: Self.unpairedKey)
        push([Self.unpairedKey: now])
        #endif
    }

    #if os(iOS)
    private func push(_ context: [String: Any]) {
        guard WCSession.isSupported(), WCSession.default.activationState == .activated else { return }
        var context = context
        let style = UserDefaults.standard.string(forKey: Self.styleKey) ?? "clean"
        context[Self.styleKey] = style
        if (try? WCSession.default.updateApplicationContext(context)) != nil {
            UserDefaults.standard.set(style, forKey: Self.phoneStyleKey)
        }
    }
    #endif

    private func sync() {
        #if os(iOS)
        if let p = PairingStore.load() {
            send(p)
        } else if let at = UserDefaults.standard.object(forKey: Self.unpairedKey) as? Double {
            push([Self.unpairedKey: at])
        }
        #else
        let context = WCSession.default.receivedApplicationContext
        follow(context[Self.styleKey] as? String)
        receive(context[Self.key] as? Data, unpaired: context[Self.unpairedKey] != nil)
        askForPairing()
        #endif
    }

    private func receive(_ data: Data?, unpaired: Bool) {
        #if os(watchOS)
        let applied = UserDefaults.standard.string(forKey: Self.appliedKey)
        if unpaired {
            // A link typed on the watch is not the phone's to remove.
            guard let current = PairingStore.load(), Self.digest(current) == applied else { return }
            CrewStore.shared.unpair()
            // So that pairing again with the same code is taken.
            UserDefaults.standard.removeObject(forKey: Self.appliedKey)
            return
        }
        guard let data, let p = try? JSONDecoder().decode(Pairing.self, from: data) else { return }
        // Apply each pairing from the phone once, so it never overrides a newer link typed on the watch.
        // With nothing saved, take it whatever was applied before.
        let digest = Self.digest(p)
        guard digest != applied || PairingStore.load() == nil else { return }
        do {
            try CrewStore.shared.adoptPairing(p)
            UserDefaults.standard.set(digest, forKey: Self.appliedKey)
        } catch {
            status.phase = .failed(error.localizedDescription)
        }
        #endif
    }

    #if os(watchOS)
    /// Takes the phone's style when the phone changes it, so the watch's own switch holds in between.
    fileprivate func follow(_ style: String?) {
        guard let style, style != UserDefaults.standard.string(forKey: Self.phoneStyleKey) else { return }
        UserDefaults.standard.set(style, forKey: Self.phoneStyleKey)
        UserDefaults.standard.set(style, forKey: Self.styleKey)
    }

    var reachable: Bool {
        WCSession.isSupported() && WCSession.default.activationState == .activated && WCSession.default.isReachable
    }

    /// The watch has nothing saved: ask the iPhone, which wakes it if needed.
    func askForPairing() {
        guard PairingStore.load() == nil, status.phase != .asking else { return }
        guard reachable else { return status.phase = .unreachable }
        status.phase = .asking
        Task {
            do {
                let reply = try await exchange(RelayMessage(kind: .pairing))
                if let data = reply.pairing {
                    status.phase = .waiting
                    receive(data, unpaired: false)
                } else {
                    status.phase = .phoneNotPaired
                }
            } catch {
                status.phase = .failed(error.localizedDescription)
            }
        }
    }

    /// One message to the iPhone and its reply.
    func exchange(_ message: RelayMessage) async throws -> RelayReply {
        guard reachable else { throw RelayError(message: "Your iPhone isn't reachable.") }
        let data = try Relay.encode(message)
        let answer: Data = try await withCheckedThrowingContinuation { done in
            // WCSession calls exactly one of the two, on its own queue.
            WCSession.default.sendMessageData(data, replyHandler: { @Sendable in done.resume(returning: $0) },
                                              errorHandler: { @Sendable _ in done.resume(throwing: RelayError(message: "Your iPhone didn't answer.")) })
        }
        return try Relay.decode(RelayReply.self, from: answer)
    }
    #endif

    #if os(iOS)
    /// One relayed request, to this phone's own Mac with this phone's token.
    private func run(_ request: RelayRequest) async throws -> (status: Int, body: Data) {
        guard let pairing = PairingStore.load() else { throw RelayError(message: "Pair your iPhone with the Mac first.") }
        guard pairing.fp.lowercased() == request.fp.lowercased() else {
            throw RelayError(message: "Your iPhone is paired to a different Mac.")
        }
        if client?.pairing != pairing { client = GatewayClient(pairing: pairing) }
        guard let client else { throw RelayError(message: "Not paired.") }
        let query = request.query.compactMap { $0.count == 2 ? URLQueryItem(name: $0[0], value: $0[1]) : nil }
        let type = request.body == nil ? nil : request.path == "v1/voice" ? "audio/mp4" : "application/json"
        // Find a live address first, so something that must not be repeated goes there.
        if request.method != "GET" { _ = try await client.state(since: nil, wait: 0) }
        let (status, body) = try await client.direct(request.method, request.path, query: query, body: request.body,
                                                     type: type, timeout: request.timeout, kind: "watch")
        return (status, body)
    }

    private func answer(_ data: Data) async -> RelayReply {
        guard let message = try? Relay.decode(RelayMessage.self, from: data) else { return RelayReply(error: "Update Crew on both.") }
        if message.kind == .pairing {
            return RelayReply(pairing: PairingStore.load().flatMap { try? JSONEncoder().encode($0) })
        }
        return await server.handle(message)
    }

    /// Keeps the app running long enough to answer when the watch woke it in the background.
    private nonisolated func keepAwake() -> DispatchSemaphore {
        let finished = DispatchSemaphore(value: 0)
        ProcessInfo.processInfo.performExpiringActivity(withReason: "Answering your watch") { expired in
            if !expired { _ = finished.wait(timeout: .now() + 25) } else { finished.signal() }
        }
        return finished
    }
    #endif

    private static func digest(_ p: Pairing) -> String {
        SHA256.hash(data: Data("\(p.token)|\(p.fp)|\(p.urls)".utf8)).map { String(format: "%02x", $0) }.joined()
    }
}

extension PhoneLink: WCSessionDelegate {
    nonisolated func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
        Task { @MainActor in self.sync() }
    }

    nonisolated func session(_ session: WCSession, didReceiveApplicationContext context: [String: Any]) {
        let data = context["pairing"] as? Data, unpaired = context["unpaired"] != nil
        let style = context["style"] as? String
        Task { @MainActor in
            #if os(watchOS)
            self.follow(style)
            #endif
            self.receive(data, unpaired: unpaired)
        }
    }

    nonisolated func session(_ session: WCSession, didReceiveUserInfo info: [String: Any]) {
        let data = info["pairing"] as? Data
        Task { @MainActor in self.receive(data, unpaired: false) }
    }

    #if os(iOS)
    nonisolated func session(_ session: WCSession, didReceiveMessageData data: Data, replyHandler: @escaping (Data) -> Void) {
        let reply = ReplyBox(send: replyHandler), finished = keepAwake()
        Task { @MainActor in
            let answer = await self.answer(data)
            reply.send((try? Relay.encode(answer)) ?? Data())
            finished.signal()
        }
    }
    #else
    nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
        Task { @MainActor in self.askForPairing() }
    }
    #endif

    #if os(iOS)
    nonisolated func sessionDidBecomeInactive(_ session: WCSession) {}
    nonisolated func sessionDidDeactivate(_ session: WCSession) { session.activate() }
    nonisolated func sessionWatchStateDidChange(_ session: WCSession) {
        Task { @MainActor in self.sync() }
    }
    #endif
}

#if os(iOS)
/// WatchConnectivity's reply handler may be called from any thread but isn't marked so.
private struct ReplyBox: @unchecked Sendable { let send: (Data) -> Void }
#endif
