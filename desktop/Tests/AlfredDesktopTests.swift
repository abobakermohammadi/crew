import XCTest
@testable import Crew

final class AlfredDesktopTests: XCTestCase {
  func testClampRespectsVisibleFrameAndNegativeScreenOrigin() {
    let visible = CGRect(x: -1200, y: 40, width: 1200, height: 760)
    XCTAssertEqual(AlfredDesktopPlace.clamp(CGPoint(x: -1400, y: 0), in: visible), CGPoint(x: -1200, y: 40))
    XCTAssertEqual(AlfredDesktopPlace.clamp(CGPoint(x: 200, y: 1000), in: visible), CGPoint(x: -72, y: 728))
  }
  func testSnapUsesNearestEdgeAndAvoidsDock() {
    let visible = CGRect(x: 0, y: 50, width: 1000, height: 750)
    XCTAssertEqual(AlfredDesktopPlace.snap(CGPoint(x: 450, y: 60), in: visible), CGPoint(x: 450, y: 50))
    XCTAssertEqual(AlfredDesktopPlace.snap(CGPoint(x: 900, y: 500), in: visible), CGPoint(x: 928, y: 500))
    XCTAssertEqual(AlfredDesktopPlace.snap(CGPoint(x: 10, y: 60), in: visible), CGPoint(x: 0, y: 50))
    XCTAssertEqual(AlfredDesktopPlace.snap(CGPoint(x: 18, y: 62), in: visible), CGPoint(x: 0, y: 50))
    XCTAssertEqual(AlfredDesktopPlace.snap(CGPoint(x: 980, y: 788), in: visible), CGPoint(x: 928, y: 728))
    let settled = AlfredDesktopPlace.snap(CGPoint(x: 420, y: 410), in: visible)
    XCTAssertTrue(visible.contains(CGRect(origin: settled, size: CGSize(width: 72, height: 72))))
  }
  func testTomorrowUsesCalendarMidnight() {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(secondsFromGMT: 0)!
    let now = Date(timeIntervalSince1970: 3600)
    XCTAssertEqual(AlfredDesktopPlace.tomorrow(from: now, calendar: calendar), Date(timeIntervalSince1970: 86400))
  }
  func testHideChoicesUseAnHourAndNextLocalMidnight() {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(secondsFromGMT: 0)!
    let now = Date(timeIntervalSince1970: 3600)
    let oneHour = now.addingTimeInterval(3600)
    let tomorrow = AlfredDesktopPlace.tomorrow(from: now, calendar: calendar)
    XCTAssertTrue(AlfredDesktopPlace.hidden(until: oneHour, now: now))
    XCTAssertTrue(AlfredDesktopPlace.hidden(until: tomorrow, now: now))
    XCTAssertFalse(AlfredDesktopPlace.hidden(until: oneHour, now: oneHour))
    XCTAssertFalse(AlfredDesktopPlace.hidden(until: tomorrow, now: tomorrow))
  }
  func testBubbleRulesPauseForQuietLowPowerFullscreenAndCapture() {
    XCTAssertTrue(AlfredDesktopPlace.canShowBubble(quiet: false, lowPower: false, fullScreen: false, captured: false))
    XCTAssertFalse(AlfredDesktopPlace.canShowBubble(quiet: true, lowPower: false, fullScreen: false, captured: false))
    XCTAssertFalse(AlfredDesktopPlace.canShowBubble(quiet: false, lowPower: true, fullScreen: false, captured: false))
    XCTAssertFalse(AlfredDesktopPlace.canShowBubble(quiet: false, lowPower: false, fullScreen: true, captured: false))
    XCTAssertFalse(AlfredDesktopPlace.canShowBubble(quiet: false, lowPower: false, fullScreen: false, captured: true))
    XCTAssertFalse(AlfredDesktopPlace.canShowBubble(quiet: false, lowPower: false, fullScreen: false, captured: false, presenting: true))
  }
  func testHideDeadlineExpiresExactlyAtItsDeadline() {
    let now = Date(timeIntervalSince1970: 100)
    XCTAssertTrue(AlfredDesktopPlace.hidden(until: now.addingTimeInterval(1), now: now))
    XCTAssertFalse(AlfredDesktopPlace.hidden(until: now, now: now))
  }
  func testTransparentHostKeepsThePetAnchorStable() {
    let pet = CGPoint(x: -820, y: 130)
    XCTAssertEqual(AlfredDesktopPlace.petOrigin(forHost: AlfredDesktopPlace.hostOrigin(forPet: pet)), pet)
  }
  func testOneSurfaceIsSelectedAndTimedHideExpires() {
    let now = Date(timeIntervalSince1970: 100)
    XCTAssertEqual(AlfredDesktopPlace.surface(home: .inside, hiddenUntil: .distantFuture, now: now), .inside)
    XCTAssertEqual(AlfredDesktopPlace.surface(home: .nowhere, hiddenUntil: .distantPast, now: now), .nowhere)
    XCTAssertEqual(AlfredDesktopPlace.surface(home: .desktop, hiddenUntil: now.addingTimeInterval(1), now: now), .nowhere)
    XCTAssertEqual(AlfredDesktopPlace.surface(home: .desktop, hiddenUntil: now, now: now), .desktop)
    XCTAssertEqual(AlfredDesktopPlace.surface(home: .inside, hiddenUntil: now.addingTimeInterval(1), now: now), .inside)
    XCTAssertEqual(AlfredDesktopPlace.surface(home: .nowhere, hiddenUntil: now.addingTimeInterval(1), now: now), .nowhere)
  }
  func testScreenSelectionUsesPetScreenAndFallsBackAfterUnplug() {
    let first = CGRect(x: 0, y: 0, width: 1200, height: 800)
    let second = CGRect(x: -1000, y: 100, width: 1000, height: 700)
    XCTAssertEqual(AlfredDesktopPlace.screenFrame(for: CGPoint(x: -20, y: 120), among: [first, second], fallback: first), second)
    XCTAssertEqual(AlfredDesktopPlace.screenFrame(for: CGPoint(x: -1400, y: 120), among: [first], fallback: first), first)
  }
  @MainActor func testReactionQueueEnforcesOneMinuteAndPausesForBlocks() {
    let queue = AlfredReactionQueue()
    let first = AlfredReaction(chat: "a", kind: .needs, text: "Needs you")
    let second = AlfredReaction(chat: "b", kind: .finished, text: "Done")
    let now = Date(timeIntervalSince1970: 100)
    queue.add([first, first, second])
    XCTAssertEqual(queue.take(now: now, typing: false, quiet: false, cardVisible: false), first)
    XCTAssertEqual(queue.nextEligibleDate(now: now.addingTimeInterval(59)), now.addingTimeInterval(60))
    XCTAssertNil(queue.take(now: now.addingTimeInterval(59), typing: false, quiet: false, cardVisible: false))
    XCTAssertNil(queue.take(now: now.addingTimeInterval(60), typing: true, quiet: false, cardVisible: false))
    XCTAssertEqual(queue.take(now: now.addingTimeInterval(60), typing: false, quiet: false, cardVisible: false), second)
    XCTAssertNil(queue.nextEligibleDate(now: now.addingTimeInterval(60)))
  }
}
