import XCTest
@testable import Crew

@MainActor final class NoticeTests: XCTestCase {
  func testOnlyNewsIsToldOncePerChat() {
    let d = Desk(demo: true)
    var old = d.state.agents
    old[0].state = .working
    var new = old
    new[0].state = .done
    XCTAssertTrue(Notice.between([], [], new, []).isEmpty)
    XCTAssertEqual(Notice.between(old, [], new, []).filter { $0.chat == new[0].id }.map(\.kind), [.finished])
    XCTAssertTrue(Notice.between(new, [], new, []).isEmpty)
    let ask = Approval(id: "a", agentId: new[0].id, project: "p", title: "t", detail: "d", note: nil, truncated: false, at: 0, questions: nil)
    XCTAssertEqual(Notice.between(old, [], new, [ask]).filter { $0.chat == new[0].id }.map(\.kind), [.needs])
    XCTAssertTrue(Notice.between(new, [ask], new, [ask]).isEmpty)
    XCTAssertTrue(Notice.waiting([], [ask]).contains(new[0].id))
  }
}
