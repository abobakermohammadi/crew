import XCTest
@testable import Crew

@MainActor final class RoomRetryTests: XCTestCase {
  func testRetriesIdentifyTheRoomWordsAndRecipients() {
    let room = RoomSession(id: "first")
    let message = RoomSession.Say("yes", to: ["b", "a", "a"])
    XCTAssertEqual(message.to, ["a", "b"])
    let first = room.requestID(for: message)
    XCTAssertNotEqual(first, room.requestID(for: .init("yes", to: ["a"])))
    XCTAssertNotEqual(first, room.requestID(for: .init("yes", to: nil)))
    XCTAssertNotEqual(first, room.requestID(for: .init("no", to: message.to)))
    XCTAssertNotEqual(first, RoomSession(id: "second").requestID(for: message))
    XCTAssertEqual(first, room.requestID(for: .init("yes", to: ["a", "b"])))
  }

  func testFailureKeepsLastRoomsAndRetryClearsError() async {
    let rooms = RoomsModel()
    await rooms.loadList { throw CrewError(message: "Offline") }
    XCTAssertNil(rooms.list)
    XCTAssertEqual(rooms.roomsError, "Offline")
    await rooms.loadList { RoomDemo.rooms }
    XCTAssertNil(rooms.roomsError)
    await rooms.loadList { throw CrewError(message: "Offline again") }
    XCTAssertEqual(rooms.list?.map(\.id), RoomDemo.rooms.map(\.id))
    XCTAssertEqual(rooms.roomsError, "Offline again")
    await rooms.loadList {
      await rooms.loadList { [] }
      throw CrewError(message: "Stale poll")
    }
    XCTAssertNil(rooms.roomsError)
    XCTAssertEqual(rooms.list?.count, 0)
  }
}
