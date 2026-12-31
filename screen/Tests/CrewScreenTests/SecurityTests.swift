// The handshake and the sealed channel, against an impostor, a replayer and a gateway that lies.
// Software keys and a vault in memory: no Keychain, no Secure Enclave, nothing captured or typed.
import AppKit
import CryptoKit
import Foundation
import Testing
@testable import CrewScreen

final class MemoryVault: ScreenVault {
    var record: ScreenRecord?
    func load() -> ScreenRecord? { record }
    func save(_ r: ScreenRecord) -> Bool { record = r; return true }
    func delete() -> Bool { record = nil; return true }
}

/// An enrolled Mac and iPhone.
struct Pair {
    let mac = P256.Signing.PrivateKey()
    let phone = P256.Signing.PrivateKey()
    let vault = MemoryVault()
    init(mode: String = "control") {
        vault.record = ScreenRecord(macKey: mac.rawRepresentation, phoneKey: phone.publicKey.x963Representation, mode: mode)
    }
    func handshake(_ mode: String = "control") -> PhoneHandshake {
        PhoneHandshake(macKey: mac.publicKey.x963Representation, phoneKey: phone.publicKey.x963Representation, mode: mode)
    }
    func sign(_ data: Data, with key: P256.Signing.PrivateKey? = nil) throws -> ScreenMessage {
        ScreenMessage(t: "e3", sig: try (key ?? phone).signature(for: data).derRepresentation.base64EncodedString())
    }

    struct Live { var gate: HostGate; var sealer: ScreenSealer; var opener: ScreenOpener; var control: Bool }
    func connect(_ mode: String = "control") throws -> Live {
        let gate = HostGate(vault: vault)
        var h = handshake(mode)
        let accepted = try h.accept(gate.hello(h.e1))
        try gate.finish(sign(accepted.toSign))
        return Live(gate: gate, sealer: accepted.sealer, opener: accepted.opener, control: accepted.control)
    }
}

extension ScreenSealer {
    mutating func input(_ m: ScreenMessage, kind: UInt8 = ScreenEnvelope.input) throws -> Data {
        try seal(header: Data([kind]), body: ScreenEnvelope.pad(JSONEncoder().encode(m)))
    }
}

@Suite struct HandshakeTests {
    @Test func theRealPairTalksBothWays() throws {
        var live = try Pair().connect()
        #expect(live.control && live.gate.controlling)
        #expect(try live.gate.open(live.sealer.input(ScreenMessage(t: "text", text: "hunter2")))?.text == "hunter2")
        #expect(try live.gate.open(live.sealer.input(ScreenMessage(t: "hb"), kind: ScreenEnvelope.heartbeat)) == nil)
        let out = try #require(live.gate.seal(flags: 0, seq: 7, Data("frame".utf8)))
        #expect(out.range(of: Data("frame".utf8)) == nil)
        #expect(try live.opener.open(out, headerLength: ScreenEnvelope.phoneHeader).body == Data("frame".utf8))
        let small = try live.sealer.input(ScreenMessage(t: "text", text: "a"))
        let long = try live.sealer.input(ScreenMessage(t: "text", text: String(repeating: "a", count: 100)))
        #expect(small.count == long.count) // padded
    }

    @Test func wrongPhoneKey() throws {
        let pair = Pair()
        let gate = HostGate(vault: pair.vault)
        var h = pair.handshake()
        let accepted = try h.accept(gate.hello(h.e1))
        #expect(throws: GateRefusal.self) { try gate.finish(pair.sign(accepted.toSign, with: P256.Signing.PrivateKey())) }
        #expect(!gate.established && !gate.controlling)
        #expect(gate.seal(flags: 0, Data()) == nil) // nothing can leave
        #expect(throws: ScreenSealError.self) { try gate.finish(pair.sign(accepted.toSign)) } // no second try
    }

    @Test func wrongMacKey() throws {
        let pair = Pair()
        let impostor = Pair()
        impostor.vault.record!.phoneKey = pair.phone.publicKey.x963Representation
        var h = pair.handshake()
        let e2 = try HostGate(vault: impostor.vault).hello(h.e1)
        #expect(throws: ScreenSealError("not your Mac")) { _ = try h.accept(e2) }
    }

    @Test func replayedHandshake() throws {
        let pair = Pair()
        let first = HostGate(vault: pair.vault)
        var h = pair.handshake()
        let e1 = h.e1
        let e2 = try first.hello(e1)
        let e3 = try pair.sign(h.accept(e2).toSign)
        try first.finish(e3)
        // The gateway plays the phone's messages to a fresh helper.
        let second = HostGate(vault: pair.vault)
        _ = try second.hello(e1)
        #expect(throws: GateRefusal.self) { try second.finish(e3) }
        #expect(!second.established)
        // And the Mac's old answer to a fresh phone session.
        var later = pair.handshake()
        #expect(throws: ScreenSealError("not your Mac")) { _ = try later.accept(e2) }
    }

    @Test func downgradeAndUpgradeAreNoticed() throws {
        for (asked, altered) in [("control", "view"), ("view", "control")] {
            let pair = Pair()
            let gate = HostGate(vault: pair.vault)
            var h = pair.handshake(asked)
            var e1 = h.e1
            e1.mode = altered
            var e2 = try gate.hello(e1)
            #expect(throws: ScreenSealError.self) { _ = try h.accept(e2) }
            // Even if the answer is rewritten to look right, the signature covers both modes.
            var again = pair.handshake(asked)
            var sent = again.e1
            sent.mode = altered
            e2 = try HostGate(vault: pair.vault).hello(sent)
            e2.mode = asked
            #expect(throws: ScreenSealError.self) { _ = try again.accept(e2) }
        }
    }

    @Test func theMacsOwnSettingLimitsIt() throws {
        let viewer = try Pair(mode: "view").connect("control")
        #expect(!viewer.control && !viewer.gate.controlling)
        #expect(throws: GateRefusal.self) { _ = try Pair(mode: "off").connect() }
        let none = Pair()
        none.vault.record = nil
        #expect(throws: GateRefusal.self) { _ = try none.connect() }
    }

    @Test func changesDuringASessionOnlyTakeAway() throws {
        let pair = Pair()
        let live = try pair.connect()
        pair.vault.record!.mode = "view"
        #expect(live.gate.standing() == .viewOnly && !live.gate.controlling)
        pair.vault.record!.mode = "control"
        #expect(live.gate.standing() == .keep && !live.gate.controlling)
        pair.vault.record!.phoneKey = P256.Signing.PrivateKey().publicKey.x963Representation
        #expect(live.gate.standing() == .end)
    }

    @Test func stopBlocksTenMinutes() throws {
        let pair = Pair()
        var time = Date()
        let gate = HostGate(vault: pair.vault, now: { time })
        gate.block()
        let h = pair.handshake()
        #expect(throws: GateRefusal.self) { _ = try HostGate(vault: pair.vault, now: { time }).hello(h.e1) }
        time += 599
        #expect(throws: GateRefusal.self) { _ = try HostGate(vault: pair.vault, now: { time }).hello(h.e1) }
        time += 2
        _ = try HostGate(vault: pair.vault, now: { time }).hello(h.e1)
    }
}

@Suite struct GatewayLiesTests {
    @Test func replayAndReorderOfInput() throws {
        var live = try Pair().connect()
        let one = try live.sealer.input(ScreenMessage(t: "key", key: "a"))
        let two = try live.sealer.input(ScreenMessage(t: "key", key: "b"))
        let three = try live.sealer.input(ScreenMessage(t: "key", key: "c"))
        #expect(throws: ScreenSealError.self) { _ = try live.gate.open(two) }   // one is missing
        #expect(try live.gate.open(one)?.key == "a")
        #expect(throws: ScreenSealError.self) { _ = try live.gate.open(one) }   // again
        #expect(throws: ScreenSealError.self) { _ = try live.gate.open(three) } // skipped ahead
        #expect(try live.gate.open(two)?.key == "b")
    }

    @Test func tamperingForgingAndReflecting() throws {
        var live = try Pair().connect()
        let good = try live.sealer.input(ScreenMessage(t: "key", key: "a"))
        for i in [0, 8, 9, good.count - 1] {
            var bad = good
            bad[i] ^= 1
            #expect(throws: ScreenSealError.self) { _ = try live.gate.open(bad) }
        }
        var forger = ScreenSealer(key: SymmetricKey(size: .bits256))
        let forged = try forger.input(ScreenMessage(t: "text", text: "rm -rf"))
        #expect(throws: ScreenSealError.self) { _ = try live.gate.open(forged) }
        // The Mac's own output sent back to it as input.
        let echo = try #require(live.gate.seal(flags: 0, Data(count: 40)))
        #expect(throws: ScreenSealError.self) { _ = try live.gate.open(echo) }
    }

    @Test func videoMayBeDroppedButNeverReplayedOrRelabelled() throws {
        var live = try Pair().connect()
        let a = try #require(live.gate.seal(flags: 0, seq: 1, Data("a".utf8)))
        _ = try #require(live.gate.seal(flags: 0, seq: 2, Data("b".utf8)))
        let c = try #require(live.gate.seal(flags: 0, seq: 3, Data("c".utf8)))
        var relabelled = c
        relabelled[1] = ScreenEnvelope.keyframeFlag
        #expect(throws: ScreenSealError.self) { _ = try live.opener.open(relabelled, headerLength: 8) }
        #expect(try live.opener.open(c, headerLength: 8).body == Data("c".utf8))
        #expect(throws: ScreenSealError.self) { _ = try live.opener.open(a, headerLength: 8) }
        #expect(throws: ScreenSealError.self) { _ = try live.opener.open(c, headerLength: 8) }
    }

    @Test func nothingBeforeTheSignature() throws {
        let pair = Pair()
        let gate = HostGate(vault: pair.vault)
        var h = pair.handshake()
        var accepted = try h.accept(gate.hello(h.e1))
        let early = try accepted.sealer.input(ScreenMessage(t: "key", key: "a"))
        #expect(throws: ScreenSealError.self) { _ = try gate.open(early) }
        #expect(gate.seal(flags: 0, Data()) == nil)
        #expect(throws: ScreenSealError.self) { _ = try gate.hello(h.e1) }
    }
}

@Suite struct EnrolmentTests {
    func phone() -> (key: Data, nonce: Data) {
        (P256.Signing.PrivateKey().publicKey.x963Representation, ScreenE2E.random())
    }

    @Test func bothSidesShowTheSameCode() throws {
        var mac = MacEnrolment()
        let commit = mac.commit
        let p = phone()
        let reveal = try mac.receive(pub: p.key.base64EncodedString(), nonce: p.nonce.base64EncodedString())
        #expect(ScreenE2E.commitment(macKey: reveal.pub, macNonce: reveal.nonce) == commit)
        #expect(mac.code == ScreenE2E.code(macKey: reveal.pub, phoneKey: p.key, macNonce: reveal.nonce, phoneNonce: p.nonce))
        #expect(mac.code?.count == 6)
        #expect(mac.record(mode: "view")?.phoneKey == p.key)
    }

    @Test func aSwappedKeyShowsAsAMismatch() throws {
        var mac = MacEnrolment()
        let real = phone(), attacker = phone()
        let reveal = try mac.receive(pub: attacker.key.base64EncodedString(), nonce: attacker.nonce.base64EncodedString())
        let onPhone = ScreenE2E.code(macKey: reveal.pub, phoneKey: real.key, macNonce: reveal.nonce, phoneNonce: real.nonce)
        #expect(onPhone != mac.code)
        // The real phone arriving second is refused, not silently swapped in.
        #expect(throws: ScreenSealError.self) { _ = try mac.receive(pub: real.key.base64EncodedString(), nonce: real.nonce.base64EncodedString()) }
        // A Mac key swapped on the way to the phone does not fit the commitment.
        #expect(ScreenE2E.commitment(macKey: phone().key, macNonce: reveal.nonce) != mac.commit)
    }

    @Test func nothingStoredWithoutAPhoneAndJunkIsRefused() {
        var mac = MacEnrolment()
        #expect(mac.record(mode: "control") == nil)
        #expect(throws: ScreenSealError.self) { _ = try mac.receive(pub: Data(count: 10).base64EncodedString(), nonce: nil) }
        #expect(throws: (any Error).self) { _ = try mac.receive(pub: Data(count: 65).base64EncodedString(), nonce: Data(count: 32).base64EncodedString()) }
    }
}

@Suite struct CleanupTests {
    @Test func leftoversAreOnlyReleased() throws {
        let path = NSTemporaryDirectory() + "crew-held-\(UUID().uuidString).json"
        Injector.mark(["cmd", "shift"], ["left"], at: path)
        let sink = RecordingSink()
        Injector.releaseLeftovers(marker: path, sink: sink, trusted: true)
        #expect(sink.events.count == 3)
        #expect(sink.events.allSatisfy { $0.type == .leftMouseUp || $0.type == .flagsChanged })
        #expect(!FileManager.default.fileExists(atPath: path))
        Injector.releaseLeftovers(marker: path, sink: sink, trusted: true)
        #expect(sink.events.count == 3)
    }

    @Test func pasteGivesTheClipboardBack() {
        // A private pasteboard, never the person's clipboard.
        let board = NSPasteboard(name: .init("crew-test-\(UUID().uuidString)"))
        defer { board.releaseGlobally() }
        let custom = NSPasteboard.PasteboardType("com.yourname.crew.test")
        let item = NSPasteboardItem()
        item.setString("before", forType: .string)
        item.setData(Data([1, 2]), forType: custom)
        board.clearContents()
        board.writeObjects([item])
        var during: [String] = []
        let restore = pasteThroughClipboard("secret\nlines", board: board) { during = board.types?.map(\.rawValue) ?? [] }
        #expect(during.contains("org.nspasteboard.ConcealedType") && during.contains("org.nspasteboard.TransientType"))
        restore()
        #expect(board.string(forType: .string) == "before")
        #expect(board.data(forType: custom) == Data([1, 2]))
    }
}
