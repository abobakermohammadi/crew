import XCTest
@testable import Crew

final class MakeRoomTests: XCTestCase {
  private func chat(_ kind: String, _ state: String, canSend: Bool = true) throws -> Agent {
    let json = #"{"id":"a","kind":"\#(kind)","tool":"t","title":"t","doing":"","project":"p","machine":"m","state":"\#(state)","at":1,"canSend":\#(canSend),"canStop":false}"#
    return try JSONDecoder().decode(Agent.self, from: Data(json.utf8))
  }

  func testOnlyAnIdleClaudeChat() throws {
    XCTAssertTrue(MakeRoom.can(try chat("claude", "idle")))
    XCTAssertFalse(MakeRoom.can(try chat("claude", "working")))
    XCTAssertFalse(MakeRoom.can(try chat("codex", "idle")))
    XCTAssertFalse(MakeRoom.can(try chat("claude", "idle", canSend: false)))
  }
}
