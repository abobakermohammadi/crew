import XCTest
@testable import Crew

final class BrowserDotTests: XCTestCase {
  func testTheDotFollowsTheLatestAsk() {
    let you = ChatMessage(id: "1", role: .you, text: "look")
    let used = ChatMessage(id: "2", role: .tool, text: "crew-browser open https://example.com")
    XCTAssertTrue(Desk.usedBrowser(in: [you, used]))
    XCTAssertFalse(Desk.usedBrowser(in: [used, you]))
    XCTAssertFalse(Desk.usedBrowser(in: [ChatMessage(id: "3", role: .agent, text: "crew-browser")]))
  }
}
