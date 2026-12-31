import XCTest
@testable import Crew

final class DialTests: XCTestCase {
  func testFilesAppearOnce() {
    let a = ChangedFile(path: "A/Photos.swift", status: "modified", added: 12, removed: 3)
    let b = ChangedFile(path: "Cover.png", status: "added")
    let files = SideFile.merge([("1", [a]), ("2", [a, b])])
    XCTAssertEqual(files.map(\.name), ["Photos.swift", "Cover.png"])
    XCTAssertEqual(files.map(\.agent), ["1", "2"])
    XCTAssertEqual(files.map(\.counts), ["15 lines", "new"])
    XCTAssertEqual(files.map(\.picture), [false, true])
  }

  @MainActor func testRoundShare() {
    XCTAssertNil(RoomSession.share([], round: 1))
    XCTAssertEqual(RoomSession.share([RoomTask(id: "1", round: 1, state: "done"), RoomTask(id: "2", round: 1), RoomTask(id: "3", round: 0, state: "done")], round: 1), 0.5)
  }
}
