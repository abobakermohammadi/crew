import XCTest
@testable import Crew

final class AwayFromHomeTests: XCTestCase {
  private func status(state: String, installed: Bool = true, canLearn: Bool = false, works: Bool = false, message: String = "") -> AwayStatus {
    AwayStatus(
      state: state,
      installed: installed,
      signedIn: state == "on" || state == "off" || state == "starting",
      running: state == "on",
      computer: state,
      address: nil,
      awayUrl: nil,
      dnsName: nil,
      fp: nil,
      port: 3300,
      urls: [],
      canLearn: canLearn,
      reason: nil,
      works: works,
      phoneSeen: .init(homeSeen: false, anyAway: works, recentAway: works, homeLast: nil, awayLast: nil),
      message: message,
      disclaimer: AwayCopy.disclaimer,
      computerLink: AwayCopy.downloadURL.absoluteString,
      phoneLinks: .init(ios: AwayCopy.appStoreURL.absoluteString, android: AwayCopy.playStoreURL.absoluteString)
    )
  }

  func testStatesAndButtonTitles() {
    XCTAssertEqual(AwayCopy.computerButtonTitle(installed: false), "Get Tailscale")
    XCTAssertEqual(AwayCopy.computerButtonTitle(installed: true), "Open Tailscale")
    XCTAssertFalse(AwayCopy.computerDone(status(state: "missing", installed: false)))
    XCTAssertFalse(AwayCopy.computerDone(status(state: "signed_out")))
    XCTAssertFalse(AwayCopy.computerDone(status(state: "off")))
    XCTAssertFalse(AwayCopy.computerDone(status(state: "starting")))
    XCTAssertFalse(AwayCopy.computerDone(status(state: "on", canLearn: false)))
    XCTAssertTrue(AwayCopy.needsNewCode(status(state: "on", canLearn: false)))
    XCTAssertTrue(AwayCopy.computerDone(status(state: "on", canLearn: true)))
    XCTAssertEqual(AwayCopy.summary(status(state: "on", canLearn: true, works: true)), "Works away from home")
  }

  func testPlainWordsOnly() {
    let all = [
      AwayCopy.title,
      AwayCopy.offer,
      AwayCopy.disclaimer,
      AwayCopy.phoneInstruction,
      AwayCopy.works,
      AwayCopy.computerDetail(status(state: "missing", installed: false)),
      AwayCopy.computerDetail(status(state: "signed_out")),
      AwayCopy.computerDetail(status(state: "off")),
      AwayCopy.computerDetail(status(state: "starting")),
      AwayCopy.computerDetail(status(state: "on", canLearn: true)),
      AwayCopy.computerDetail(status(state: "on", canLearn: false)),
    ]
    for line in all {
      XCTAssertNil(line.range(of: "\\b(VPN|tailnet|IP)\\b", options: [.regularExpression, .caseInsensitive]), line)
    }
  }
}
