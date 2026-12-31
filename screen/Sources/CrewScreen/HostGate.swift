// Every trust decision on the Mac side. The gateway is only a carrier: nothing is shown or typed
// until the enrolled phone has signed this session, and then only what this Mac's own record allows.
import CryptoKit
import Foundation

/// What the helper itself remembers, kept in the Keychain.
struct ScreenRecord: Codable, Equatable {
    var macKey: Data            // P256 signing key, raw
    var phoneKey: Data          // the one enrolled iPhone, x963
    var mode: String            // "off" | "view" | "control"
    var blockedUntil: Double = 0
}

protocol ScreenVault: AnyObject {
    func load() -> ScreenRecord?
    @discardableResult func save(_ record: ScreenRecord) -> Bool
    @discardableResult func delete() -> Bool
}

struct GateRefusal: Error, Equatable { var code: String; var message: String }

final class HostGate: @unchecked Sendable {
    enum Standing: Equatable { case keep, viewOnly, end }
    static let blockSeconds: Double = 600

    private let vault: ScreenVault
    private let now: () -> Date
    private let lock = NSLock()
    private var waiting: (toCheck: Data, control: Bool, phoneKey: Data, toMac: SymmetricKey, toPhone: SymmetricKey)?
    private var greeted = false
    private var sealer: ScreenSealer?
    private var opener: ScreenOpener?
    private var phoneKey = Data()
    private var control = false

    init(vault: ScreenVault, now: @escaping () -> Date = Date.init) {
        self.vault = vault
        self.now = now
    }

    var established: Bool { lock.withLock { sealer != nil } }
    var controlling: Bool { lock.withLock { control } }

    private func usable() throws -> ScreenRecord {
        guard let record = vault.load() else { throw GateRefusal(code: "enrol", message: "This Mac has no iPhone added. Open Crew Screen on the Mac.") }
        guard record.mode == "view" || record.mode == "control" else { throw GateRefusal(code: "off", message: "Screen is turned off in Crew Screen on the Mac.") }
        guard record.blockedUntil <= now().timeIntervalSince1970 else {
            throw GateRefusal(code: "blocked", message: "Someone pressed Stop on the Mac. Wait 10 minutes, or allow it again on the Mac.")
        }
        return record
    }

    /// e1 in, e2 out. One try per helper launch.
    func hello(_ e1: ScreenMessage) throws -> ScreenMessage {
        try lock.withLock {
            guard !greeted, e1.t == "e1", let mode = e1.mode, mode == "view" || mode == "control" else { throw ScreenSealError("unexpected") }
            greeted = true
            let record = try usable()
            let theirNonce = try ScreenE2E.data(e1.nonce, count: 32...32)
            let theirEph = try ScreenE2E.data(e1.eph, count: 65...65)
            let identity = try P256.Signing.PrivateKey(rawRepresentation: record.macKey)
            let eph = P256.KeyAgreement.PrivateKey()
            let nonce = ScreenE2E.random()
            let granted = mode == "control" && record.mode == "control" ? "control" : "view"
            let t = ScreenE2E.transcript(macKey: identity.publicKey.x963Representation, phoneKey: record.phoneKey,
                                         e1: (theirNonce, theirEph, mode), e2: (nonce, eph.publicKey.x963Representation, granted))
            let keys = try ScreenE2E.keys(eph, theirEph, transcript: t)
            waiting = (ScreenE2E.phoneSigned(t), granted == "control", record.phoneKey, keys.toMac, keys.toPhone)
            return ScreenMessage(t: "e2", mode: granted, nonce: nonce.base64EncodedString(),
                                 eph: eph.publicKey.x963Representation.base64EncodedString(),
                                 sig: try identity.signature(for: ScreenE2E.macSigned(t)).derRepresentation.base64EncodedString())
        }
    }

    /// e3 in. Only now may anything be captured or typed.
    func finish(_ e3: ScreenMessage) throws {
        try lock.withLock {
            guard let w = waiting, e3.t == "e3" else { throw ScreenSealError("unexpected") }
            waiting = nil
            guard ScreenE2E.verify(try ScreenE2E.data(e3.sig, count: 8...80), w.toCheck, key: w.phoneKey) else {
                throw GateRefusal(code: "phone", message: "That is not the iPhone added to this Mac.")
            }
            // Stop or a change may have happened while Face ID was showing.
            let record = try usable()
            guard record.phoneKey == w.phoneKey else { throw GateRefusal(code: "phone", message: "The added iPhone changed.") }
            phoneKey = w.phoneKey
            control = w.control && record.mode == "control"
            sealer = ScreenSealer(key: w.toPhone)
            opener = ScreenOpener(key: w.toMac, strict: true)
        }
    }

    /// Nil message means a heartbeat. Anything wrong throws, and the session must end.
    func open(_ data: Data) throws -> ScreenMessage? {
        try lock.withLock {
            guard opener != nil else { throw ScreenSealError("too early") }
            let (header, body) = try opener!.open(data, headerLength: ScreenEnvelope.inputHeader)
            switch header.first {
            case ScreenEnvelope.heartbeat: return nil
            case ScreenEnvelope.input: return try JSONDecoder().decode(ScreenMessage.self, from: ScreenEnvelope.unpad(body))
            default: throw ScreenSealError("unknown kind")
            }
        }
    }

    func seal(flags: UInt8, seq: UInt32 = 0, _ body: Data) -> Data? {
        lock.withLock { try? sealer?.seal(header: ScreenEnvelope.phoneHeaderBytes(flags: flags, seq: seq), body: body) }
    }

    /// The gateway may only ever take permission away.
    func dropControl() { lock.withLock { control = false; waiting?.control = false } }

    /// Re-reads the record during a session.
    func standing() -> Standing {
        lock.withLock {
            guard sealer != nil else { return .keep }
            guard let record = try? usable(), record.phoneKey == phoneKey else { return .end }
            if control, record.mode != "control" { control = false; return .viewOnly }
            return .keep
        }
    }

    /// The Stop button.
    func block() {
        guard var record = vault.load() else { return }
        record.blockedUntil = now().timeIntervalSince1970 + Self.blockSeconds
        vault.save(record)
    }
}

/// The Mac's side of adding an iPhone.
struct MacEnrolment {
    let key = P256.Signing.PrivateKey()
    private let nonce = ScreenE2E.random()
    private(set) var phoneKey: Data?
    private(set) var code: String?

    var macKey: Data { key.publicKey.x963Representation }
    /// Sent first: fixes the Mac's key without showing it.
    var commit: Data { ScreenE2E.commitment(macKey: macKey, macNonce: nonce) }

    /// The phone's key and nonce. Only the first counts. Returns what to reveal.
    mutating func receive(pub: String?, nonce theirs: String?) throws -> (pub: Data, nonce: Data) {
        guard phoneKey == nil else { throw ScreenSealError("already have a phone") }
        let pub = try ScreenE2E.data(pub, count: 65...65)
        _ = try P256.Signing.PublicKey(x963Representation: pub)
        let theirs = try ScreenE2E.data(theirs, count: 32...32)
        phoneKey = pub
        code = ScreenE2E.code(macKey: macKey, phoneKey: pub, macNonce: nonce, phoneNonce: theirs)
        return (macKey, nonce)
    }

    /// Only after the person compared the codes and authenticated.
    func record(mode: String) -> ScreenRecord? {
        phoneKey.map { ScreenRecord(macKey: key.rawRepresentation, phoneKey: $0, mode: mode) }
    }
}
