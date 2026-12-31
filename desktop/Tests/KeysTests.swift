import XCTest
@testable import Crew

@MainActor final class DraftFileTests: XCTestCase {
  func testDraftsComeBackAndOnlyTheOwnerCanRead() throws {
    let url = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString + "/drafts.json")
    defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
    let file = DraftFile(url: url)
    file.keep(["a": "half a thought", "sent": "", "new:1": "starting"])
    file.flush()
    XCTAssertEqual(DraftFile(url: url).read(), ["a": "half a thought"])
    let mode = try FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions] as? Int
    XCTAssertEqual(mode, 0o600)
  }
}

final class KeyLogicTests: XCTestCase {
  func testCommandReturnPicksTheWay() {
    XCTAssertEqual(FieldWay.choose(running: false, canSteer: true, canStop: true, hasFiles: false), .send)
    XCTAssertEqual(FieldWay.choose(running: true, canSteer: true, canStop: true, hasFiles: false), .steer)
    XCTAssertEqual(FieldWay.choose(running: true, canSteer: false, canStop: true, hasFiles: false), .interrupt)
    XCTAssertEqual(FieldWay.choose(running: true, canSteer: false, canStop: false, hasFiles: false), .queue)
    XCTAssertEqual(FieldWay.choose(running: true, canSteer: true, canStop: true, hasFiles: true), .queue)
  }

  func testUpAndDownThroughWhatWasSaid() {
    let said = ["one", "two", "two", "three"]
    let first = Recall.step(said, at: nil, field: "", up: true)
    XCTAssertEqual(first?.text, "three")
    let second = Recall.step(said, at: first?.at, field: "three", up: true)
    XCTAssertEqual(second?.text, "two")
    XCTAssertEqual(Recall.step(said, at: second?.at, field: "two", up: false)?.text, "three")
    XCTAssertEqual(Recall.step(said, at: 0, field: "three", up: false)?.text, "")
    XCTAssertNil(Recall.step(said, at: 2, field: "one", up: true))
    // Own words in the field are never thrown away.
    XCTAssertNil(Recall.step(said, at: 0, field: "three and more", up: true))
    XCTAssertNil(Recall.step(said, at: nil, field: "", up: false))
  }

  func testOnlyLettersGoToTheField() {
    XCTAssertEqual(Recall.typed("a", command: false), "a")
    XCTAssertNil(Recall.typed("a", command: true))
    XCTAssertNil(Recall.typed(" ", command: false))
    XCTAssertNil(Recall.typed("\r", command: false))
    XCTAssertNil(Recall.typed("\u{F700}", command: false))
  }
}

@MainActor final class StopKeyTests: XCTestCase {
  func testEscapeTwiceStopsAndOnceDoesNot() {
    let d = Desk(demo: true)
    let id = d.state.agents[0].id
    d.open(id)
    let start = Date()
    d.escape(now: start)
    d.escape(now: start.addingTimeInterval(2))
    XCTAssertEqual(d.state.agents[0].state, .working)
    XCTAssertEqual(d.route.last, id)
    d.escape(now: start.addingTimeInterval(2.5))
    XCTAssertEqual(d.state.agents[0].state, .idle)
  }

  func testAClickRightAfterSendingDoesNotStop() {
    let d = Desk(demo: true)
    let a = d.state.agents[0]
    d.open(a.id)
    d.drafts[a.id] = "go"
    d.send(a)
    d.stopClicked(a)
    XCTAssertEqual(d.state.agents[0].state, .working)
    d.stopClicked(a, now: Date().addingTimeInterval(1))
    XCTAssertEqual(d.state.agents[0].state, .idle)
  }

  func testCommandReturnWhileWorkingSaysWhatHappened() {
    let d = Desk(demo: true)
    let a = d.state.agents[0]
    d.open(a.id)
    d.drafts[a.id] = "change course"
    d.commandReturn(a)
    XCTAssertEqual(d.drafts[a.id], "")
    XCTAssertNotNil(d.keys.notes[a.id])
  }
}
