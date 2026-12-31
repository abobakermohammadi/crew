import XCTest
@testable import Crew

@MainActor final class CardLayoutTests: XCTestCase {
  func testSizesStepAndStop() {
    XCTAssertEqual(CardSize.line.next, .normal)
    XCTAssertEqual(CardSize.big.next, .line)
    XCTAssertEqual(CardSize.big.bigger, .big)
    XCTAssertEqual(CardSize.line.smaller, .line)
  }

  func testOrderWidthAndSizeAreRemembered() {
    let store = UserDefaults(suiteName: "cards-test")!
    store.removePersistentDomain(forName: "cards-test")
    let layout = CardLayout()
    layout.start(store)
    layout.set(.limits, .big)
    layout.move(.todo, onto: .space)
    layout.pull(to: 900)
    let again = CardLayout()
    again.start(store)
    XCTAssertEqual(again.size(.limits), .big)
    XCTAssertEqual(again.sorted(ChatCard.allCases).first, .todo)
    XCTAssertEqual(again.width, 460)
    XCTAssertEqual(CardLayout.full(["nope", "mac"]).first, .mac)
    XCTAssertEqual(CardLayout.full(["mac"]).count, ChatCard.allCases.count)
    store.removePersistentDomain(forName: "cards-test")
  }

  func testTheColumnGivesWayBeforeTheChat() {
    XCTAssertEqual(CardLayout.shown(wanted: 400, room: 300), 300)
    XCTAssertEqual(CardLayout.shown(wanted: 260, room: 600), 260)
    XCTAssertNil(CardLayout.shown(wanted: 300, room: 200))
  }
}
