import XCTest
@testable import Crew

@MainActor final class ConnectPhoneTests: XCTestCase {
  func testThePageFollowsThePhone() {
    let old = SeenDevices(now: 5000, devices: [.init(kind: "iphone", first: 1, last: 900)])
    XCTAssertFalse(PairStep.arrived(old, since: 1000, already: []))
    let talked = SeenDevices(now: 5000, devices: [.init(kind: "iphone", first: 1, last: 2000)])
    XCTAssertTrue(PairStep.arrived(talked, since: 1000, already: []))
    XCTAssertFalse(PairStep.arrived(talked, since: 1000, already: ["iphone"]))
    XCTAssertFalse(PairStep.arrived(SeenDevices(now: 1, devices: [.init(kind: "watch", first: 1, last: 2000)]), since: 1000, already: []))
    XCTAssertEqual(PairStep.of(waited: 3, foundFor: nil), .waiting)
    XCTAssertEqual(PairStep.of(waited: 61, foundFor: nil), .help)
    XCTAssertEqual(PairStep.of(waited: 61, foundFor: 0.5), .found)
    XCTAssertEqual(PairStep.of(waited: 5, foundFor: 3), .done)
  }
}
