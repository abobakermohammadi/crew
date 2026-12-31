import XCTest
@testable import Crew

@MainActor final class ConnectorsTests: XCTestCase {
  func testWordsNameTheAppAndTheTool() {
    let words = Connectors.words("  Stripe ")
    XCTAssertTrue(words.hasPrefix("Make a connector for Stripe so that"))
    XCTAssertTrue(words.hasSuffix("Propose it with plugin_propose."))
  }
  func testEveryMarkDraws() {
    for name in ServiceIcon.paths.keys { XCTAssertNotNil(ServiceIcon.image(name), name) }
    XCTAssertNotNil(ServiceIcon.image("Google Drive"))
    XCTAssertNil(ServiceIcon.image("Acme"))
  }
}
