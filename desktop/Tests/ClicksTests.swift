import XCTest
@testable import Crew

final class ClicksTests: XCTestCase {
  func testProgressWords() throws {
    let s = try JSONDecoder().decode(AndroidStatus.self, from: Data(#"{"state":"building","step":3,"of":9,"name":"crew-android"}"#.utf8))
    XCTAssertEqual(s.line, "Building, step 4 of 9")
    XCTAssertEqual(s.progress, 1.0 / 3, accuracy: 0.001)
    XCTAssertEqual(AndroidStatus(state: "building", step: 0, of: 0).line, "Building…")
    XCTAssertEqual(AndroidStatus(state: "done", step: 9, of: 9).line, "Done")
  }
}
