import SwiftUI

/// Rooms in the side panel and on the route. A room is a step on the route ("room:<id>"), so Back and
/// picking a chat work as they always do.
extension Desk {
  nonisolated static let roomRoutePrefix = "room:"
  var roomRoute: String? {
    route.last.flatMap { $0.hasPrefix(Self.roomRoutePrefix) ? String($0.dropFirst(Self.roomRoutePrefix.count)) : nil }
  }
  /// "Round 4", and the state when it isn't simply running: the quiet words after the title.
  var roomRound: String? {
    guard let id = roomRoute, id != "new", let room = RoomsModel.shared.session(id).room else { return nil }
    return "Round \(room.round)" + (room.state == .running ? "" : "  " + room.stateWords)
  }
  var roomTitle: String? {
    roomRoute.map { id in
      if id == "new" { return "New room" }
      guard let room = RoomsModel.shared.session(id).room else { return "Room" }
      return room.title
    }
  }
  /// Gives the shared room model this window's connection.
  func roomsReady() {
    RoomsHost.demo = demo
    RoomsHost.client = { [weak self] in self?.client }
  }
  /// An id, or "new".
  func openRoom(_ id: String) {
    roomsReady()
    if demo {
      // A fresh sample for every picture.
      if !snapshot.isEmpty { RoomsModel.shared.reset() }
      RoomsModel.shared.seed()
    }
    roomClosing = false
    open(Self.roomRoutePrefix + id)
  }
}
