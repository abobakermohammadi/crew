import XCTest
@testable import Crew

final class AskRuleTests: XCTestCase {
  func testLongRequestNeedsItsEndInSight() {
    XCTAssertFalse(Ask.endVisible(500, height: 280))
    XCTAssertFalse(Ask.endVisible(0, height: 0))
    XCTAssertFalse(Ask.endVisible(130, height: 112))
    XCTAssertTrue(Ask.endVisible(112, height: 112))
    XCTAssertTrue(Ask.endVisible(90, height: 280))
  }

  func testLongTextIsOpenedFirst() {
    XCTAssertFalse(Ask.isLong("rm build/out.txt"))
    XCTAssertTrue(Ask.isLong(String(repeating: "a", count: 401)))
    XCTAssertTrue(Ask.isLong("1\n2\n3\n4\n5\n6\n7"))
  }

  /// The owner: never an Allow for something that is not fully visible.
  func testWhatIsCutOffCannotBeAllowed() {
    XCTAssertFalse(Ask.mayAllow(truncated: true))
    XCTAssertTrue(Ask.mayAllow(truncated: false))
  }

  func testNothingIsSentUntilEveryQuestionHasAnAnswer() {
    let qs = [Question(question: "Where?", header: nil, multiSelect: false, options: [Choice(label: "Here"), Choice(label: "There")]),
              Question(question: "What?", header: nil, multiSelect: true, options: [Choice(label: "A"), Choice(label: "B")])]
    XCTAssertNil(Ask.answers(qs, picks: [0: ["Here"]], own: [:]))
    XCTAssertNil(Ask.answers(qs, picks: [0: ["Here"]], own: [1: "  "]))
    XCTAssertEqual(Ask.answers(qs, picks: [0: ["Here"], 1: ["B", "A"]], own: [1: "and C"]), ["Where?": "Here", "What?": "A, B, and C"])
  }

  func testBuildItNeverGoesWider() {
    XCTAssertEqual(Ask.modeAfterPlan(nil), "ask")
    XCTAssertEqual(Ask.modeAfterPlan("edits"), "edits")
    XCTAssertEqual(Ask.modeAfterPlan("full"), "edits")
    XCTAssertEqual(Ask.planTitle("Intro\n## Move the list\nmore"), "Move the list")
  }

  func testThePlanLosesOnlyItsFirstHeading() {
    XCTAssertEqual(Ask.planBody("# Title\n\n1. One\n# Two"), "1. One\n# Two")
    XCTAssertEqual(Ask.planBody("1. One\n# Two"), "1. One\n# Two")
    XCTAssertEqual(Ask.planBody("# Only"), "# Only")
  }
}
