// Shared palette, signs, service mark helper, and keyboard focus actions for the room plan canvas.
import SwiftUI

/// Neutral black from Dial/Theme/Look plus the single accent reserved for what is being built now.
enum RoomPlanStyle {
  static var bg: Color { Dial.charcoal }
  static var panel: Color { Dial.side }
  static var surface: Color { Theme.cardFill }
  static var raised: Color { Dial.raised }
  static var line: Color { Dial.hair }
  static var lineStrong: Color { Theme.paper.opacity(0.20) }
  static var edge: Color { Theme.paper.opacity(0.16) }
  static var edgeHi: Color { Theme.paper.opacity(0.58) }
  static var ink: Color { Theme.paper }
  static var quiet: Color { Theme.dim }
  static var dot: Color { Theme.paper.opacity(0.095) }
  /// The one accent colour, used strictly for what is being built now.
  static let building = Color(red: 0xD9 / 255, green: 0x77 / 255, blue: 0x57 / 255)
  static var buildingLine: Color { building.opacity(0.72) }
  static var buildingSoft: Color { building.opacity(0.14) }
  static var buildingFill: Color { building.opacity(0.08) }

  /// Finds a real service mark via ServiceIcon. Returns nil when none exists (no letter fallback).
  @MainActor static func serviceIconName(for node: RoomPlanNode) -> String? {
    guard node.kind == .service else { return nil }
    if ServiceIcon.image(node.title) != nil { return node.title }
    let tokens = node.title.split { !$0.isLetter && !$0.isNumber }.map(String.init)
    return tokens.first { ServiceIcon.image($0) != nil }
  }

  /// Displays the real mark from ServiceIcon when available, and nothing when absent.
  @MainActor @ViewBuilder static func serviceMark(for node: RoomPlanNode) -> some View {
    if let name = serviceIconName(for: node), let img = ServiceIcon.image(name) {
      Image(nsImage: img)
        .resizable()
        .renderingMode(.template)
        .scaledToFit()
        .frame(width: 13, height: 13)
        .foregroundStyle(ink.opacity(0.85))
        .accessibilityHidden(true)
    }
  }

  /// Format a millisecond timestamp as short HH:mm time, or empty if absent.
  static func timeText(_ ms: Double?) -> String {
    guard let ms, ms > 0 else { return "" }
    let d = Date(timeIntervalSince1970: ms / 1000)
    return d.formatted(date: .omitted, time: .shortened)
  }

  /// Kind line shown quietly at the top of a node box.
  static func kindLine(_ node: RoomPlanNode) -> String {
    var parts = [node.kind.label]
    if node.isNew { parts.append("new") }
    return parts.joined(separator: " · ")
  }
}

/// Small progress sign in the corner of each node box (never a coloured card).
struct RoomPlanStateSign: View {
  let state: RoomPlanNodeState
  @Environment(\.accessibilityReduceMotion) private var still
  @State private var pulse = false

  var body: some View {
    Group {
      switch state {
      case .planned:
        Circle()
          .strokeBorder(RoomPlanStyle.ink.opacity(0.44), lineWidth: 1.3)
          .frame(width: 8, height: 8)
      case .building:
        Circle()
          .fill(RoomPlanStyle.building)
          .frame(width: 8, height: 8)
          .opacity(still ? 1 : (pulse ? 0.5 : 1))
          .scaleEffect(still ? 1 : (pulse ? 0.84 : 1))
          .onAppear {
            guard !still else { return }
            withAnimation(.easeInOut(duration: 1.1).repeatForever(autoreverses: true)) {
              pulse = true
            }
          }
      case .works:
        Image(systemName: "checkmark")
          .font(.system(size: 8.5, weight: .bold))
          .foregroundStyle(RoomPlanStyle.ink)
      case .needsYou:
        Text("!")
          .font(.system(size: 9, weight: .bold))
          .foregroundStyle(RoomPlanStyle.ink)
          .frame(width: 13, height: 13)
          .overlay(RoundedRectangle(cornerRadius: 3).strokeBorder(RoomPlanStyle.ink, lineWidth: 1.3))
      case .dropped:
        Rectangle()
          .fill(RoomPlanStyle.quiet)
          .frame(width: 8, height: 1.5)
      }
    }
    .frame(width: 14, height: 14)
    .accessibilityHidden(true)
  }
}

/// A single log entry rendered in the bottom rounds log dock.
struct RoomPlanLogEntry: Identifiable, Hashable, Sendable {
  let id: String
  let round: String
  let time: String
  let nodeId: String?
  let nodeTitle: String
  let who: String
  let change: String
  let state: RoomPlanNodeState
}

/// Focused zoom/fit callbacks so Cmd+, Cmd-, Cmd 0 control the canvas while focused.
struct RoomPlanZoomActions {
  let zoomIn: () -> Void
  let zoomOut: () -> Void
  let fit: () -> Void
}

private struct RoomPlanZoomActionsKey: FocusedValueKey {
  typealias Value = RoomPlanZoomActions
}

extension FocusedValues {
  var roomPlanZoom: RoomPlanZoomActions? {
    get { self[RoomPlanZoomActionsKey.self] }
    set { self[RoomPlanZoomActionsKey.self] = newValue }
  }
}
