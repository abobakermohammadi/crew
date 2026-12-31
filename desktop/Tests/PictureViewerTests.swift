import XCTest
@testable import Crew

final class PictureViewerTests: XCTestCase {
  func testFitPreservesAspectAndLeavesTheChatVisible() {
    let room = CGSize(width: 1470, height: 900)
    let wide = PictureViewer.size(CGSize(width: 200, height: 100), in: room)
    XCTAssertEqual(wide.width, 980, accuracy: 0.001)
    XCTAssertEqual(wide.height, 490, accuracy: 0.001)
    XCTAssertEqual(PictureViewer.size(CGSize(width: 100, height: 200), in: room), CGSize(width: 300, height: 600))
    XCTAssertEqual(PictureViewer.size(.zero, in: room), .zero)
    XCTAssertEqual(PictureViewer.size(room, in: .zero), .zero)
  }

  func testControlsAlsoFitInsideTwoThirdsOnEveryPage() {
    for room in [CGSize(width: 800, height: 570), CGSize(width: 1280, height: 860)] {
      for width in [10, 1000, 8000] {
        let panel = PictureViewer.panel(CGSize(width: width, height: 1000), in: room)
        XCTAssertLessThanOrEqual(panel.width, room.width * 2 / 3)
        XCTAssertLessThanOrEqual(panel.height, room.height * 2 / 3)
        XCTAssertGreaterThanOrEqual(panel.width, 406)
        XCTAssertGreaterThanOrEqual(panel.height, 280)
      }
    }
  }
}
