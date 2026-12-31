import XCTest
@testable import Crew

final class AlfredOverlayTests: XCTestCase {
  func testCornerSnapSkipsBlockedControlsAndRequiresAFreeCorner() {
    let size = CGSize(width: 1000, height: 700)
    let blocked = [
      CGRect(x: 900, y: 600, width: 100, height: 100),
      CGRect(x: 900, y: 0, width: 100, height: 100),
    ]
    XCTAssertEqual(AlfredCorner.snap(CGPoint(x: 950, y: 650), size: size, blocked: blocked), .bl)
    XCTAssertNil(AlfredCorner.snap(CGPoint(x: 50, y: 50), size: size, blocked: [CGRect(x: 0, y: 0, width: 1000, height: 700)]))
  }

  @MainActor func testReactionsQueueInPriorityOrderAndWaitForTypingAndQuiet() {
    let queue = AlfredReactionQueue()
    let finished = AlfredReaction(chat: "a", kind: .finished, text: "A is done.")
    let needs = AlfredReaction(chat: "b", kind: .needs, text: "B needs a yes from you.")
    queue.add([finished, needs, needs])
    XCTAssertNil(queue.take(now: Date(timeIntervalSince1970: 100), typing: true, quiet: false, cardVisible: false))
    XCTAssertNil(queue.take(now: Date(timeIntervalSince1970: 100), typing: false, quiet: true, cardVisible: false))
    XCTAssertNil(queue.take(now: Date(timeIntervalSince1970: 100), typing: false, quiet: false, cardVisible: true))
    XCTAssertEqual(queue.take(now: Date(timeIntervalSince1970: 100), typing: false, quiet: false, cardVisible: false), needs)
    XCTAssertNil(queue.take(now: Date(timeIntervalSince1970: 120), typing: false, quiet: false, cardVisible: false))
    XCTAssertEqual(queue.take(now: Date(timeIntervalSince1970: 161), typing: false, quiet: false, cardVisible: false), finished)
  }

  func testStartCardsOnlyShowAvailableStateAndStepsLineIsPerAnswer() {
    XCTAssertEqual(AlfredStartCards.cards(needsOwner: false, hasLeads: false, hasLimits: false, hasProjects: false), [])
    XCTAssertEqual(AlfredStartCards.cards(needsOwner: true, hasLeads: false, hasLimits: true, hasProjects: true).map(\.title),
                   ["What needs me?", "Which account has room left?", "Start something new"])
    XCTAssertEqual(AlfredWorkedLine.summary(seconds: 3, steps: 2), "Worked for 3s, 2 steps")
    XCTAssertEqual(AlfredWorkedLine.summary(seconds: -1, steps: 1), "Worked for 0s, 1 step")
  }
}
