import XCTest
@testable import Crew

final class RoomStageTests: XCTestCase {
  func testLinesShowOnlyRecordedWork() {
    let members = [RoomMember(id: "a", role: "worker", name: "A", harness: "claude"), RoomMember(id: "me", role: "owner", name: "You", harness: "")]
    let tasks = [RoomTask(id: "t1", member: "a"), RoomTask(id: "t2", member: "a"), RoomTask(id: "t3", member: "gone"), RoomTask(id: "t4", member: "me")]
    let cards = [RoomCard(id: "now", column: "now", taskIds: ["t1", "t2", "t3", "t4"]), RoomCard(id: "check", column: "check", taskIds: ["t2"]),
                 RoomCard(id: "next", column: "next", taskIds: ["t1"]), RoomCard(id: "done", column: "done", taskIds: ["t1"])]
    XCTAssertEqual(RoomLink.of(cards: cards, tasks: tasks, members: members),
                   [RoomLink(member: "a", card: "now", building: true), RoomLink(member: "a", card: "check", building: false)])
  }
}
