import XCTest
@testable import Crew

final class ThreadsTests: XCTestCase {
  private func agent(_ id: String, _ state: AgentState, at: Int = 0) -> Agent {
    Agent(id: id, kind: .claude, tool: "Claude Code", title: id, doing: "", project: "P", machine: "M",
          state: state, at: at, canSend: true, canStop: true, approvalId: nil)
  }

  func testGroupsAndOrder() {
    let start = Date(timeIntervalSince1970: 1000)
    let rows = ThreadRows.layout(
      [agent("new", .working), agent("old", .working), agent("before", .working), agent("done", .done),
       agent("a", .idle, at: 1), agent("b", .idle, at: 2), agent("ask", .waiting), agent("bad", .failed, at: 5)],
      since: ["new": start.addingTimeInterval(60), "old": start])
    XCTAssertEqual(rows.map(\.group), [.needs, .working, .done, .earlier])
    XCTAssertEqual(rows.map(\.ids), [["bad", "ask"], ["before", "old", "new"], ["done"], ["b", "a"]])
  }

  func testRowsHoldUnderThePointer() {
    let held = ThreadRows.layout([agent("1", .working), agent("2", .working), agent("gone", .idle)], since: [:])
    let fresh = ThreadRows.layout([agent("1", .done), agent("2", .working), agent("3", .working)], since: [:])
    XCTAssertEqual(ThreadRows.holding(held, fresh), held)
    XCTAssertEqual(ThreadRows.holding(nil, fresh), fresh)
    XCTAssertEqual(ThreadRows.holding(held, []), held)
  }

  func testClockNeverGuesses() {
    var clock = WorkClock()
    let now = Date(timeIntervalSince1970: 5)
    clock.update(from: [], to: [agent("1", .working)], now: now)
    XCTAssertNil(clock.since["1"])
    XCTAssertEqual(WorkClock.length(now, now.addingTimeInterval(59)), "under 1 min")
    XCTAssertEqual(WorkClock.length(now, now.addingTimeInterval(540)), "9 min")
    XCTAssertEqual(WorkClock.length(now, now.addingTimeInterval(3900)), "1 h 5 min")
    clock.update(from: [agent("1", .working), agent("2", .idle)], to: [agent("1", .working), agent("2", .working), agent("3", .working)], now: now)
    XCTAssertEqual(clock.since, ["2": now, "3": now])
    clock.update(from: [agent("2", .working)], to: [agent("2", .done)], now: now)
    XCTAssertTrue(clock.since.isEmpty)
  }

  func testLineCount() {
    XCTAssertNil(LineCount(Changes(files: [])))
    XCTAssertNil(LineCount(Changes(files: [.init(path: "a", status: "modified", added: 5)], truncated: true)))
    XCTAssertNil(LineCount(Changes(files: [.init(path: "a", status: "added")])))
    let n = LineCount(Changes(files: [.init(path: "a", status: "modified", added: 12, removed: 1), .init(path: "b", status: "modified", removed: 2)]))
    XCTAssertEqual(n?.added, 12)
    XCTAssertEqual(n?.removed, 3)
  }

  @MainActor func testProjectIdentityAndStaleStop() async {
    let d = Desk(demo: true)
    var duplicate = d.projects[0]
    duplicate.id = "other"
    d.projects.append(duplicate)
    d.openThreads(duplicate.id)
    XCTAssertEqual(d.projectPage(d.page!)?.id, duplicate.id)
    d.stopWork(d.state.agents[0])
    d.state.agents[0].state = .done
    d.confirm?()
    XCTAssertFalse(d.busy)
    XCTAssertEqual(d.state.agents[0].state, .done)
  }

  @MainActor func testWorkingCountAndStop() async {
    let d = Desk(demo: true)
    XCTAssertEqual(d.workingNow.map(\.id), ["0", "1"])
    d.openThreads("Fieldnotes")
    XCTAssertEqual(d.page, "Fieldnotes")
    XCTAssertNil(d.selected)
    d.back()
    XCTAssertNil(d.page)
    XCTAssertTrue(d.canStop(d.state.agents[0]))
    d.state.agents[0].openOnMac = true
    XCTAssertFalse(d.canStop(d.state.agents[0]))
    d.stopWork(d.state.agents[1])
    XCTAssertNotNil(d.pending)
    XCTAssertEqual(d.state.agents[1].state, .working)
  }
}

final class CoolTests: XCTestCase {
  func testNearbySelection() {
    let rows = ["a", "b", "c", "d"]
    XCTAssertTrue(SidebarOrder.near(rows, "a", "c"))
    XCTAssertFalse(SidebarOrder.near(rows, "a", "d"))
    XCTAssertFalse(SidebarOrder.near(rows, "a", "a"))
    XCTAssertFalse(SidebarOrder.near(rows, nil, "b"))
  }

  @MainActor func testTranscriptCacheIsBounded() async {
    let d = Desk(demo: true)
    d.drafts["chat1"] = "Keep"
    for i in [0, 1, 2, 3, 0, 4] {
      let id = "chat" + String(i)
      d.cache(Chat(agent: id, messages: []), for: id)
    }
    XCTAssertNil(d.chats["chat1"])
    XCTAssertNotNil(d.chats["chat0"])
    XCTAssertEqual(d.drafts["chat1"], "Keep")
  }

  @MainActor func testHelpersKeepTheirPlaces() {
    let workers = (0..<8).map { i in
      Agent(id: "\(i)", kind: .claude, tool: "", title: "", doing: "", project: "", machine: "",
            state: i == 7 ? .working : .done, at: 0, canSend: false, canStop: false, approvalId: nil)
    }
    XCTAssertEqual(Branches.preview(workers).map(\.id), ["0", "1", "2", "3", "4", "7"])
  }
}

final class RoomLookTests: XCTestCase {
  @MainActor func testWaitingInWords() {
    let now = Date(timeIntervalSince1970: 1000)
    func words(_ s: Double) -> String? { RoomWait.words(now.addingTimeInterval(s), now) }
    XCTAssertEqual(words(2 * 3600 + 36 * 60 + 16), "2 h 36 min")
    XCTAssertEqual(words(125), "2 min")
    XCTAssertEqual(words(45), "45 s")
    XCTAssertEqual(words(90_000), "1 d 1 h")
    XCTAssertNil(words(0))
    let ticks = RoomWait.ticks(now.addingTimeInterval(150), from: now)
    XCTAssertEqual(ticks.first, now)
    XCTAssertEqual(ticks, ticks.sorted())
    XCTAssertEqual(ticks.count, 1 + 2 + 60)
  }

  @MainActor func testModelNames() {
    XCTAssertEqual(RoomSetupPage.pretty("claude-opus-5-6"), "Opus 5.6")
    XCTAssertEqual(RoomSetupPage.pretty("gpt-6.3-astra"), "GPT-6.3 Astra")
    XCTAssertEqual(RoomSetupPage.pretty("neon"), "Neon")
  }
}

final class RoomQuestionTests: XCTestCase {
  @MainActor func testTestQuestionPills() {
    let ask = RoomMessage(id: "q", at: 10, from: "lead", kind: "question", text: "Tests changed. Say \"accept tests\" or \"keep my tests\".")
    let owner = { (id: String) in id == "you" }
    XCTAssertTrue(RoomChatPane.openTestQuestion(ask, in: [ask], ended: false, isOwner: owner))
    XCTAssertFalse(RoomChatPane.openTestQuestion(ask, in: [ask], ended: true, isOwner: owner))
    let answer = RoomMessage(id: "a", at: 11, from: "you", text: "Keep my tests.")
    XCTAssertFalse(RoomChatPane.openTestQuestion(ask, in: [ask, answer], ended: false, isOwner: owner))
  }
}
