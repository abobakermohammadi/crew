import XCTest
@testable import Crew

final class MoveFromOrcaTests: XCTestCase {
  func testThePlanIsReadAndOnlyWhatIsStillInOrcaIsOffered() throws {
    let json = #"{"note":"n","orcaOpen":false,"freeBytes":1,"accounts":[{"id":"a","label":"One","files":2,"bytes":1000,"running":false,"moved":false,"can":true},{"id":"b","label":"Two","moved":false,"can":false,"why":"Quit Orca first."},{"id":"c","label":"Old","moved":true,"can":false}]}"#
    let plan = try JSONDecoder().decode(AdoptPlan.self, from: Data(json.utf8))
    XCTAssertEqual(plan.offered.map(\.id), ["a", "b"])
    XCTAssertEqual(plan.offered[1].why, "Quit Orca first.")
    XCTAssertNotNil(plan.offered[0].size)
    XCTAssertNil(plan.offered[1].size)
  }
}
