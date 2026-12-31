import XCTest
@testable import Crew

final class MacPolishTests: XCTestCase {
  func testStatusAndCorrectionsDoNotSignalNewText() {
    var reading = ReadingPosition()
    var m = ChatMessage(id: "turn", role: .agent, text: "Start")
    _ = reading.update(last: m, distance: 0)
    _ = reading.update(last: m, distance: 100)
    m.status = "done"
    _ = reading.update(last: m, distance: 100)
    m.text = "End"
    _ = reading.update(last: m, distance: 100)
    XCTAssertFalse(reading.unread)
    m.output = "new"
    _ = reading.update(last: m, distance: 100)
    XCTAssertTrue(reading.unread)
  }

  @MainActor func testIncrementalBlocksMatchFinal() async {
    let cache = Markdown.Cache()
    var text = ""
    for character in "Hello 👋\n\n```swift\n1\n\n2\n```\n\n| a | b |\n|---|---|\n\n- done" {
      text.append(character)
      XCTAssertEqual(cache.render(text), Markdown.parse(text))
    }
    XCTAssertEqual(cache.render("Updated\n\nDone"), [.text("Updated"), .text("Done")])
  }

  func testFollowUsesDistanceBeforeArrival() {
    var reading = ReadingPosition()
    let a = ChatMessage(id: "1", role: .agent, text: "First")
    let b = ChatMessage(id: "2", role: .agent, text: "Next")
    XCTAssertTrue(reading.update(last: a, distance: 900))
    XCTAssertFalse(reading.update(last: a, distance: 60))
    XCTAssertTrue(reading.update(last: b, distance: 800))
    XCTAssertFalse(reading.unread)
    XCTAssertFalse(reading.update(last: b, distance: 60.5))
    XCTAssertFalse(reading.unread)
    XCTAssertFalse(reading.update(last: a, distance: 100))
    XCTAssertTrue(reading.unread)
    XCTAssertFalse(reading.update(last: a, distance: 50))
    XCTAssertFalse(reading.unread)
  }

  func testStreamingAndJumpToLatest() {
    var reading = ReadingPosition()
    var message = ChatMessage(id: "1", role: .agent, text: "Start")
    XCTAssertTrue(reading.update(last: message, distance: 0))
    XCTAssertFalse(reading.update(last: message, distance: 90))
    message.text += " more"
    XCTAssertFalse(reading.update(last: message, distance: 110))
    XCTAssertTrue(reading.unread)
    reading.resume()
    XCTAssertFalse(reading.unread)
    message.text += " done"
    XCTAssertTrue(reading.update(last: message, distance: 150))
  }

  func testDeferralByIDAndScopedRestore() {
    var shelf = RequestShelf()
    let a = Approval(id: "a", agentId: nil, project: "One", title: "Run?", detail: "", note: nil, truncated: false, at: 0, questions: nil)
    var b = a
    b.id = "b"
    shelf.putAside(a.id)
    XCTAssertTrue(shelf.visible([a]).isEmpty)
    XCTAssertEqual(shelf.visible([b, a]), [b])
    shelf.putAside(b.id)
    shelf.show([a])
    XCTAssertEqual(shelf.visible([a, b]), [a])
    shelf.retain([a])
    XCTAssertEqual(shelf.visible([a, b]), [a, b])
  }

  @MainActor func testNotNowDoesNotAnswer() async {
    let desk = Desk(demo: true)
    let before = desk.state
    let request = before.approvals[0]
    desk.shelf.putAside(request.id)
    XCTAssertEqual(before, desk.state)
    XCTAssertFalse(desk.busy)
    XCTAssertNil(desk.confirm)
    XCTAssertTrue(desk.shelf.visible(desk.state.approvals).isEmpty)
  }

  private func tool(_ name: String, _ text: String, _ status: String? = "ok") -> ChatMessage {
    .init(id: UUID().uuidString, role: .tool, text: text, status: status, name: name)
  }

  func testActivityCountsDistinctFilesAndCommands() {
    XCTAssertEqual(Activity.summary([tool("Update", "a.swift, b.swift"), tool("Write", "b.swift")]), "Edited 2 files")
    XCTAssertEqual(Activity.summary([tool("Read", "a"), tool("Read", "a")]), "Read 1 file")
    XCTAssertEqual(Activity.summary(["a", "b", "c", "d"].map { tool("Read", $0) }), "Read 4 files")
    XCTAssertEqual(Activity.summary(["ls", "ls", "pwd"].map { tool("Bash", $0) }), "Ran 3 commands")
    XCTAssertEqual(Activity.summary([tool("Bash", "ls")]), "Ran 1 command")
  }

  func testUnknownActivityDoesNotGuess() {
    let valid = tool("Read", "a")
    for steps in [[], [tool("Read", "")], [tool("Search", "Read 4 files")],
                  [tool("Update", "a", "error")], [tool("Bash", "pwd", "running")],
                  [tool("Write", "b", nil)], [valid, tool("Unknown", "b")]] {
      XCTAssertEqual(Activity.summary(steps), "View activity")
    }
  }

  @MainActor func testAskAboutLineOnlySendsOnSubmit() async {
    let d = Desk(demo: true)
    let before = d.chats["0"]?.messages
    let line = DraftLine(path: "src/main.swift", line: .init(sign: "-", text: "  run()"))
    d.drafts["0"] = "Why?"
    d.draftLines["0"] = line
    XCTAssertEqual(d.chats["0"]?.messages, before)
    XCTAssertEqual(d.draftText("1"), "")
    d.draftLines["0"] = nil
    XCTAssertEqual(d.draftText("0"), "Why?")
    d.draftLines["0"] = line
    d.send(d.state.agents[0])
    await d.outgoing.settle()
    XCTAssertNil(d.draftLines["0"])
    XCTAssertEqual(d.chats["0"]?.messages.last?.text, "Why?\n\nsrc/main.swift\n-   run()")
  }
}
