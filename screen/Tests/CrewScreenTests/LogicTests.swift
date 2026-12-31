// Pure logic only: nothing here captures the screen or posts an event.
import CoreGraphics
import Foundation
import Testing
@testable import CrewScreen

@Suite struct PacketTests {
    @Test func roundTrip() {
        let config = ScreenPacket.config(width: 1600, height: 1000, sps: Data([1, 2, 3]), pps: Data([4]))
        #expect(ScreenPacket(config.encoded()) == config)
        let frame = ScreenPacket.frame(seq: 0x01020304, keyframe: true, data: Data([0, 0, 0, 1, 9]))
        #expect(ScreenPacket(frame.encoded()) == frame)
        #expect(Array(frame.encoded().prefix(8)) == [2, 1, 0, 0, 1, 2, 3, 4])
    }

    @Test func rejectsBroken() {
        let good = ScreenPacket.config(width: 10, height: 10, sps: Data([1]), pps: Data([2])).encoded()
        for n in 0..<good.count { #expect(ScreenPacket(good.prefix(n)) == nil) }
        #expect(ScreenPacket(good + Data([0])) == nil)
        #expect(ScreenPacket(Data([9, 0, 0, 0, 0, 0, 0, 0, 1])) == nil)
    }

    @Test func socketFramesSplitAnywhere() {
        let wire = HostFrame.pack(HostFrame.json, Data("{}".utf8)) + HostFrame.pack(HostFrame.video, Data([7]))
        var reader = HostFrame.Reader()
        var seen: [(type: UInt8, payload: Data)] = []
        for byte in wire { seen += reader.feed(Data([byte])) ?? [] }
        #expect(seen.map(\.type) == [1, 2])
        #expect(seen.last?.payload == Data([7]))
        var small = HostFrame.Reader(limit: 4)
        #expect(small.feed(HostFrame.pack(1, Data(count: 10))) == nil)
    }
}

@Suite struct KeyTests {
    @Test func names() {
        #expect(ScreenKeys.resolve("a")?.code == 0)
        #expect(ScreenKeys.resolve("v")?.code == 9)
        #expect(ScreenKeys.resolve("1")?.code == 18)
        #expect(ScreenKeys.resolve("return")?.code == 36)
        #expect(ScreenKeys.resolve("A")?.shift == true)
        #expect(ScreenKeys.resolve("?")?.code == 44)
        #expect(ScreenKeys.resolve("?")?.shift == true)
        #expect(ScreenKeys.resolve("é") == nil)
    }

    @Test func pasting() {
        #expect(ScreenPaste.shouldType("hunter2"))
        #expect(!ScreenPaste.shouldType("two\nlines"))
        #expect(ScreenPaste.shouldType(String(repeating: "a", count: 5_000)))
        #expect(!ScreenPaste.shouldType("a\tb"))
        let text = String(repeating: "a", count: 19) + "👍🏽b"
        let chunks = ScreenPaste.chunks(text)
        #expect(chunks.map { String(decoding: $0, as: UTF16.self) }.joined() == text)
        #expect(chunks.first?.count == 19) // the emoji is not cut in two
    }
}

@Suite struct GeometryTests {
    func viewport() -> ScreenViewport {
        var v = ScreenViewport()
        v.resize(view: CGSize(width: 400, height: 800), content: CGSize(width: 1600, height: 1000))
        return v
    }

    @Test func fitAndMap() {
        let v = viewport()
        #expect(v.rect == CGRect(x: 0, y: 275, width: 400, height: 250))
        #expect(v.normalized(CGPoint(x: 200, y: 400)) == CGPoint(x: 0.5, y: 0.5))
        #expect(v.normalized(CGPoint(x: 10, y: 10)) == nil)
        #expect(v.normalized(CGPoint(x: -5, y: 900), clamp: true) == CGPoint(x: 0, y: 1))
    }

    @Test func zoomKeepsThePointUnderTheFingers() {
        var v = viewport()
        let p = CGPoint(x: 100, y: 400)
        let before = v.normalized(p)!
        v.zoom(by: 4, around: p)
        let after = v.normalized(p)!
        #expect(abs(before.x - after.x) < 0.001 && abs(before.y - after.y) < 0.001)
        v.pan(by: CGSize(width: 10_000, height: 0))
        #expect(v.rect.minX == 0) // never past the edge
        v.zoom(by: 0.001, around: p)
        #expect(v.zoom == 1 && v.offset == .zero)
    }

    @Test func followsACaretAndSurvivesRotation() {
        var v = viewport()
        v.zoom(by: 6, around: CGPoint(x: 0, y: 275))
        v.show(CGPoint(x: 0.9, y: 0.5))
        let p = v.point(CGPoint(x: 0.9, y: 0.5))
        #expect(p.x > 0 && p.x < 400 && p.y > 0 && p.y < 800)
        let middle = v.normalized(CGPoint(x: 200, y: 400), clamp: true)!
        v.resize(view: CGSize(width: 800, height: 400), content: v.content)
        let now = v.normalized(CGPoint(x: 400, y: 200), clamp: true)!
        #expect(abs(middle.x - now.x) < 0.05 && abs(middle.y - now.y) < 0.05)
    }

    @Test func captureAndScreenPoints() {
        #expect(captureSize(pixels: CGSize(width: 2560, height: 1600), maxSide: 1920) == (1920, 1200))
        #expect(captureSize(pixels: CGSize(width: 2880, height: 1800), maxSide: 9999).width == 1920)
        #expect(captureSize(pixels: CGSize(width: 1280, height: 801), maxSide: 1600) == (1280, 800))
        let second = CGRect(x: 1440, y: 0, width: 1920, height: 1080)
        #expect(globalPoint(x: 0, y: 0, in: second) == CGPoint(x: 1440, y: 0))
        #expect(globalPoint(x: 2, y: 1, in: second) == CGPoint(x: 3359, y: 1079))
    }

    @Test func bitrate() {
        var b = BitrateController()
        let now = Date()
        #expect(b.slow(now: now) == 1_200_000)
        #expect(b.slow(now: now.addingTimeInterval(0.1)) == 1_200_000)
        #expect(b.tick(now: now.addingTimeInterval(2)) == nil)
        #expect(b.tick(now: now.addingTimeInterval(9)) == 1_380_000)
        for i in 1...20 { _ = b.slow(now: now.addingTimeInterval(9 + Double(i))) }
        #expect(b.bitrate == BitrateController.floor)
    }
}

/// Records events instead of posting them.
final class RecordingSink: EventSink {
    var events: [CGEvent] = []
    func post(_ event: CGEvent) { events.append(event) }
}

@Suite struct HeldTests {
    func make() -> (Injector, RecordingSink) {
        let sink = RecordingSink()
        return (Injector(bounds: CGRect(x: 0, y: 0, width: 100, height: 100), sink: sink), sink)
    }

    @Test func viewOnlyDoesNothing() {
        let (injector, sink) = make()
        injector.handle(ScreenMessage(t: "click", x: 0.5, y: 0.5, b: "left"))
        injector.handle(ScreenMessage(t: "text", text: "no"))
        injector.handle(ScreenMessage(t: "key", key: "a", mods: ["cmd"]))
        #expect(sink.events.isEmpty)
    }

    @Test func releasesEverything() {
        let (injector, sink) = make()
        injector.allowed = true
        injector.handle(ScreenMessage(t: "down", x: 0.5, y: 0.5, b: "left", mods: ["cmd", "shift"]))
        #expect(injector.heldButtons == ["left"] && injector.heldMods.count == 2)
        injector.releaseAll()
        #expect(injector.heldButtons.isEmpty && injector.heldMods.isEmpty)
        #expect(sink.events.last?.type == .flagsChanged)
        #expect(sink.events.last?.flags.intersection([.maskCommand, .maskShift]).isEmpty == true)
        #expect(sink.events.contains { $0.type == .leftMouseUp })
    }

    @Test func aKeyWithModifiersLeavesNothingHeld() {
        let (injector, sink) = make()
        injector.allowed = true
        injector.handle(ScreenMessage(t: "key", key: "tab", mods: ["cmd"]))
        #expect(injector.heldMods.isEmpty)
        #expect(sink.events.count == 4) // cmd down, tab down, tab up, cmd up
    }
}
