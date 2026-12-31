import SwiftUI

/// "Make room": the tool shortens the chat so far and goes on with a summary. Only Claude can be asked from
/// outside (`/compact`); while an answer runs, or a chat that cannot be written to, the button is not there.
enum MakeRoom {
  static func can(_ a: Agent) -> Bool {
    a.kind == .claude && a.canSend && a.parentId == nil && a.state != .working && a.approvalId == nil && a.openOnMac != true
  }
}

extension Desk {
  func canMakeRoom(_ a: Agent) -> Bool {
    MakeRoom.can(a) && !locked.contains(a.id) && !outgoing.messages(a.id).contains { $0.text == "/compact" }
  }
  /// An ordinary message in the chat; what stands in the field stays there.
  func makeRoom(_ a: Agent) {
    guard canMakeRoom(a) else { return }
    outgoing.send("/compact", to: a.id, seen: userTexts(a.id))
  }
}
