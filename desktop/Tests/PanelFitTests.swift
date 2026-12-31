import XCTest
@testable import Crew

@MainActor final class PanelFitTests: XCTestCase {
  func testDaySquaresFitAtEveryZoomAndLastDayIsReachable() {
    for zoom in Look.zooms {
      let available = 800 - 264 * zoom - 1 - 2 * (40 * zoom - 18) - 28
      let width = min(available, 386 * zoom)
      let scale = HeatMap.scale(for: width)
      XCTAssertEqual((26 * 11 + 25 * 4) * scale, width, accuracy: 0.001)
      XCTAssertEqual(Int((width - 1) / (15 * scale)), 25)
      XCTAssertLessThanOrEqual(101 * scale, 101 * zoom + 0.001)
    }
    XCTAssertEqual(HeatMap.scale(for: 0), 0)
  }

  func testOnlyPanelsWithSomethingToFetchHaveActions() {
    XCTAssertEqual(Inspector.tabs.filter(\.canRefresh), [.changes, .tasks, .artifacts])
  }
}
