import XCTest
@testable import Crew

final class TodayTests: XCTestCase {
  private var cal: Calendar { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }
  private let now = Date(timeIntervalSince1970: 13 * 3600 + 30 * 60)
  private func agent(_ id: String, _ state: AgentState, at hour: Double) -> Agent {
    Agent(id: id, kind: .claude, tool: "Claude Code", title: id, doing: "", project: "P", machine: "M",
          state: state, at: Int(hour * 3_600_000), canSend: true, canStop: true, approvalId: nil)
  }

  func testTodayRoutesByProjectID() {
    let lines = Day.lines(rooms: [], projects: [.init(name: "P", leads: [agent("a", .working, at: 13)], workers: [], id: "worktree")],
                          started: [:], feed: [], now: now, calendar: cal)
    XCTAssertEqual(lines.first?.id, "worktree")
  }

  func testNoTimeIsMadeUp() {
    let lines = Day.lines(rooms: [], projects: [.init(name: "P", leads: [agent("a", .working, at: 13)], workers: [])],
                          started: [:], feed: [], now: now, calendar: cal)
    XCTAssertEqual(lines.count, 1)
    XCTAssertNil(lines[0].start)
    XCTAssertNil(lines[0].end)
    XCTAssertTrue(lines[0].marks.isEmpty)
  }

  func testQuietProjectsStayAway() {
    let lines = Day.lines(rooms: [], projects: [.init(name: "P", leads: [agent("a", .idle, at: -5)], workers: [])],
                          started: [:], feed: [], now: now, calendar: cal)
    XCTAssertTrue(lines.isEmpty)
  }

  func testAFinishedChatIsACircleAndHelpersBranch() {
    let started = ["a": Date(timeIntervalSince1970: 9 * 3600), "w": Date(timeIntervalSince1970: 10 * 3600)]
    let lines = Day.lines(rooms: [], projects: [.init(name: "P", leads: [agent("a", .done, at: 12)], workers: [agent("w", .done, at: 11)])],
                          started: started, feed: [], now: now, calendar: cal)
    XCTAssertEqual(lines[0].start, started["a"])
    XCTAssertEqual(lines[0].end, Date(timeIntervalSince1970: 12 * 3600))
    XCTAssertEqual(lines[0].marks.map(\.id), ["a"])
    XCTAssertEqual(lines[0].branches, [DayBranch(id: "w", from: started["w"]!, to: Date(timeIntervalSince1970: 11 * 3600))])
    XCTAssertEqual(Day.first(lines, now: now, calendar: cal), Date(timeIntervalSince1970: 9 * 3600))
  }

  func testLanes() {
    let t = { (h: Double) in Date(timeIntervalSince1970: h * 3600) }
    let lanes = DayLine.lanes([DayBranch(id: "1", from: t(1), to: t(3)), DayBranch(id: "2", from: t(2), to: nil), DayBranch(id: "3", from: t(4), to: nil)])
    XCTAssertEqual(lanes.map(\.lane), [0, 1, 0])
  }

  func testSentence() {
    XCTAssertNil(Day.sentence(finished: 0, waiting: [], working: 0))
    XCTAssertEqual(Day.sentence(finished: 2, waiting: ["Neon"], working: 3), "Two things are finished, Neon needs you.")
    XCTAssertEqual(Day.sentence(finished: 0, waiting: ["a", "b"], working: 0), "Two are waiting for you.")
    XCTAssertEqual(Day.sentence(finished: 0, waiting: [], working: 1), "One is at it.")
  }
}
