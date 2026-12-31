import XCTest
@testable import Crew

final class ProjectBrowserTests: XCTestCase {
  func testTimeLines() {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "UTC")!
    let now = Date(timeIntervalSince1970: 10 * 86400 + 13 * 3600)
    func ms(_ day: Double, _ hour: Double) -> Int { Int((day * 86400 + hour * 3600) * 1000) }
    XCTAssertNil(ChatTime.line(after: nil, at: nil, now: now, calendar: cal))
    XCTAssertNil(ChatTime.line(after: nil, at: ms(10, 9), now: now, calendar: cal))
    XCTAssertEqual(ChatTime.line(after: nil, at: ms(9, 19.5), now: now, calendar: cal), "Yesterday 19:30")
    XCTAssertNil(ChatTime.line(after: ms(10, 9), at: ms(10, 9.5), now: now, calendar: cal))
    XCTAssertEqual(ChatTime.line(after: ms(10, 9), at: ms(10, 11), now: now, calendar: cal), "Today 11:00")
    XCTAssertEqual(ChatTime.line(after: ms(9, 23.9), at: ms(10, 0.1), now: now, calendar: cal), "Today 00:06")
  }
}
