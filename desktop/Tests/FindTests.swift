import XCTest
@testable import Crew

final class FindTests: XCTestCase {
  func testHitsNewestFirstAndWrapAround() {
    let messages = [ChatMessage(id: "1", role: .you, text: "Apple build"), ChatMessage(id: "2", role: .agent, text: "no"), ChatMessage(id: "3", role: .agent, text: "the APPLE pie")]
    let hits = ChatFind.hits("apple", in: messages)
    XCTAssertEqual(hits, ["1", "3"])
    XCTAssertEqual(ChatFind.shown(hits, 0), "3")
    XCTAssertEqual(ChatFind.shown(hits, 1), "1")
    XCTAssertEqual(ChatFind.shown(hits, -1), "1")
    XCTAssertEqual(ChatFind.hits("a", in: messages), [])
    XCTAssertNil(ChatFind.shown([], 3))
  }
}
