// End to end between the iPhone and Crew Screen on the Mac. The gateway only carries these bytes.
// Shared with the helper through a link, like ScreenWire.swift.
//
// Enrolment (once): the Mac commits to its key, the phone sends its own, the Mac reveals. Both show a
// 6 digit code of all four values, so nobody in the middle can steer the codes into matching.
// Session: e1 phone -> Mac (nonce, one-time key, view or control), e2 Mac -> phone (the same, signed by
// the Mac), e3 phone -> Mac (signed by the phone's Secure Enclave key). Then ChaChaPoly both ways.
import CryptoKit
import Foundation

struct ScreenSealError: Error, Equatable { var reason: String; init(_ reason: String) { self.reason = reason } }

enum ScreenE2E {
    /// Length-prefixed, so two different lists can never hash the same.
    static func digest(_ parts: [Data]) -> Data {
        var h = SHA256()
        for p in parts {
            var n = UInt32(p.count).bigEndian
            withUnsafeBytes(of: &n) { h.update(bufferPointer: $0) }
            h.update(data: p)
        }
        return Data(h.finalize())
    }

    static func random(_ count: Int = 32) -> Data { SymmetricKey(size: .init(bitCount: count * 8)).withUnsafeBytes { Data($0) } }

    static func commitment(macKey: Data, macNonce: Data) -> Data { digest([Data("crew commit 1".utf8), macKey, macNonce]) }

    static func code(macKey: Data, phoneKey: Data, macNonce: Data, phoneNonce: Data) -> String {
        let d = digest([Data("crew code 1".utf8), macKey, phoneKey, macNonce, phoneNonce])
        let n = d.prefix(8).reduce(UInt64(0)) { $0 << 8 | UInt64($1) } % 1_000_000
        return String(format: "%06d", Int(n))
    }

    static func transcript(macKey: Data, phoneKey: Data, e1: (nonce: Data, eph: Data, mode: String), e2: (nonce: Data, eph: Data, mode: String)) -> Data {
        digest([Data("crew screen 1".utf8), macKey, phoneKey, e1.nonce, e1.eph, Data(e1.mode.utf8), e2.nonce, e2.eph, Data(e2.mode.utf8)])
    }

    static func macSigned(_ t: Data) -> Data { Data("mac".utf8) + t }
    static func phoneSigned(_ t: Data) -> Data { Data("phone".utf8) + t }

    static func keys(_ mine: P256.KeyAgreement.PrivateKey, _ theirs: Data, transcript: Data) throws -> (toMac: SymmetricKey, toPhone: SymmetricKey) {
        let shared = try mine.sharedSecretFromKeyAgreement(with: P256.KeyAgreement.PublicKey(x963Representation: theirs))
        func derive(_ label: String) -> SymmetricKey {
            shared.hkdfDerivedSymmetricKey(using: SHA256.self, salt: transcript, sharedInfo: Data(label.utf8), outputByteCount: 32)
        }
        return (derive("to mac"), derive("to phone"))
    }

    static func verify(_ signature: Data, _ message: Data, key: Data) -> Bool {
        guard let key = try? P256.Signing.PublicKey(x963Representation: key),
              let signature = try? P256.Signing.ECDSASignature(derRepresentation: signature) else { return false }
        return key.isValidSignature(signature, for: message)
    }

    static func data(_ s: String?, count: ClosedRange<Int>) throws -> Data {
        guard let s, let d = Data(base64Encoded: s), count.contains(d.count) else { throw ScreenSealError("malformed") }
        return d
    }
}

/// Envelope kinds, the first byte of every sealed message.
enum ScreenEnvelope {
    static let input: UInt8 = 3      // phone -> Mac
    static let heartbeat: UInt8 = 4  // phone -> Mac, says only "still here"
    static let toPhone: UInt8 = 5    // Mac -> phone: [5, flags, 0, 0, seq u32]
    static let keyframeFlag: UInt8 = 1, configFlag: UInt8 = 2, messageFlag: UInt8 = 4
    static let inputHeader = 1, phoneHeader = 8

    static func phoneHeaderBytes(flags: UInt8, seq: UInt32) -> Data {
        Data([toPhone, flags, 0, 0, UInt8(seq >> 24), UInt8(seq >> 16 & 0xff), UInt8(seq >> 8 & 0xff), UInt8(seq & 0xff)])
    }

    /// Input is padded so its size says little about what was typed.
    static func pad(_ body: Data, block: Int = 256) -> Data {
        var n = UInt32(body.count).bigEndian
        var out = withUnsafeBytes(of: &n) { Data($0) } + body
        out.append(Data(count: (block - out.count % block) % block))
        return out
    }

    static func unpad(_ data: Data) throws -> Data {
        let d = Data(data)
        guard d.count >= 4 else { throw ScreenSealError("short") }
        let n = d.prefix(4).reduce(0) { $0 << 8 | Int($1) }
        guard n <= d.count - 4 else { throw ScreenSealError("short") }
        return d.subdata(in: 4..<4 + n)
    }
}

/// header | counter (8 bytes) | ciphertext | tag. Header and counter are authenticated.
struct ScreenSealer {
    let key: SymmetricKey
    private(set) var counter: UInt64 = 0

    init(key: SymmetricKey) { self.key = key }

    mutating func seal(header: Data, body: Data) throws -> Data {
        counter += 1
        var c = counter.bigEndian
        let clear = header + withUnsafeBytes(of: &c) { Data($0) }
        let box = try ChaChaPoly.seal(body, using: key, nonce: ScreenOpener.nonce(counter), authenticating: clear)
        return clear + box.ciphertext + box.tag
    }
}

struct ScreenOpener {
    let key: SymmetricKey
    /// True: nothing may be missing. False: gaps are allowed (old video is dropped), going back never is.
    let strict: Bool
    private(set) var last: UInt64 = 0

    init(key: SymmetricKey, strict: Bool) { self.key = key; self.strict = strict }

    static func nonce(_ counter: UInt64) throws -> ChaChaPoly.Nonce {
        var c = counter.bigEndian
        return try ChaChaPoly.Nonce(data: Data(count: 4) + withUnsafeBytes(of: &c) { Data($0) })
    }

    mutating func open(_ data: Data, headerLength: Int) throws -> (header: Data, body: Data) {
        let d = Data(data)
        let at = headerLength + 8
        guard d.count >= at + 16 else { throw ScreenSealError("short") }
        let counter = d.subdata(in: headerLength..<at).reduce(UInt64(0)) { $0 << 8 | UInt64($1) }
        guard strict ? counter == last + 1 : counter > last else { throw ScreenSealError("replayed or out of order") }
        let box = try ChaChaPoly.SealedBox(nonce: Self.nonce(counter), ciphertext: d.subdata(in: at..<d.count - 16), tag: d.suffix(16))
        let body: Data
        do { body = try ChaChaPoly.open(box, using: key, authenticating: d.prefix(at)) }
        catch { throw ScreenSealError("tampered") }
        last = counter
        return (d.prefix(headerLength), body)
    }
}

/// The phone's side of one session. `accept` checks the Mac before anything is signed.
struct PhoneHandshake {
    /// The other side's long-term key. The PC screen learns it from e2 on first use.
    var macKey: Data
    let phoneKey: Data
    let mode: String
    private let nonce = ScreenE2E.random()
    private let eph = P256.KeyAgreement.PrivateKey()
    private var used = false

    init(macKey: Data, phoneKey: Data, mode: String) {
        self.macKey = macKey
        self.phoneKey = phoneKey
        self.mode = mode
    }

    var e1: ScreenMessage {
        ScreenMessage(t: "e1", mode: mode, nonce: nonce.base64EncodedString(), eph: eph.publicKey.x963Representation.base64EncodedString())
    }

    /// Returns what the phone must sign, the granted mode and the session keys.
    mutating func accept(_ e2: ScreenMessage) throws -> (toSign: Data, control: Bool, sealer: ScreenSealer, opener: ScreenOpener) {
        guard !used, e2.t == "e2", let granted = e2.mode, granted == "view" || (granted == "control" && mode == "control") else {
            throw ScreenSealError("unexpected")
        }
        used = true
        let theirNonce = try ScreenE2E.data(e2.nonce, count: 32...32)
        let theirEph = try ScreenE2E.data(e2.eph, count: 65...65)
        let t = ScreenE2E.transcript(macKey: macKey, phoneKey: phoneKey,
                                     e1: (nonce, eph.publicKey.x963Representation, mode), e2: (theirNonce, theirEph, granted))
        guard ScreenE2E.verify(try ScreenE2E.data(e2.sig, count: 8...80), ScreenE2E.macSigned(t), key: macKey) else {
            throw ScreenSealError("not your Mac")
        }
        let keys = try ScreenE2E.keys(eph, theirEph, transcript: t)
        return (ScreenE2E.phoneSigned(t), granted == "control", ScreenSealer(key: keys.toMac), ScreenOpener(key: keys.toPhone, strict: false))
    }
}
