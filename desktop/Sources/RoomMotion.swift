import SwiftUI

/// One dot along each path, once, when somebody spoke. Core Animation moves it; nothing loops and nothing is timed here.
final class RoomDotView: NSView {
  var serial: Int
  init(serial: Int) {
    self.serial = serial
    super.init(frame: .zero)
    wantsLayer = true
  }
  required init?(coder: NSCoder) { nil }
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  func travel(_ paths: [Path]) {
    guard window != nil, let layer else { return }
    for path in paths {
      let dot = CALayer()
      dot.bounds = .init(x: 0, y: 0, width: 4, height: 4)
      dot.cornerRadius = 2
      dot.backgroundColor = NSColor(Theme.orange).cgColor
      dot.opacity = 0
      layer.addSublayer(dot)
      let move = CAKeyframeAnimation(keyPath: "position")
      move.path = path.cgPath
      move.calculationMode = .paced
      move.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
      let fade = CAKeyframeAnimation(keyPath: "opacity")
      fade.values = [0, 1, 1, 0]
      fade.keyTimes = [0, 0.12, 0.85, 1]
      let group = CAAnimationGroup()
      group.animations = [move, fade]
      group.duration = 0.28
      CATransaction.begin()
      CATransaction.setCompletionBlock { dot.removeFromSuperlayer() }
      dot.add(group, forKey: "travel")
      CATransaction.commit()
    }
  }
}

struct RoomDots: NSViewRepresentable {
  let paths: [Path]
  let serial: Int
  @Environment(\.accessibilityReduceMotion) private var still
  // What was said before this view appeared does not travel again.
  func makeNSView(context: Context) -> RoomDotView { RoomDotView(serial: serial) }
  func updateNSView(_ view: RoomDotView, context: Context) {
    guard view.serial != serial else { return }
    view.serial = serial
    if !still { view.travel(paths) }
  }
}

/// "Continues in 2 h 36 min". Seconds only in the last minute, so it moves once a minute until then.
struct RoomWait: View {
  let until: Date
  var prefix = "Continues in "
  var body: some View {
    TimelineView(.explicit(Self.ticks(until, from: .now))) { time in
      let words = Self.words(until, time.date)
      Text(words.map { prefix + $0 } ?? "Continues any moment").monospacedDigit()
    }
  }
  static func words(_ until: Date, _ now: Date) -> String? {
    let s = Int(until.timeIntervalSince(now).rounded(.up))
    if s <= 0 { return nil }
    if s < 60 { return "\(s) s" }
    let m = s / 60
    if m < 60 { return "\(m) min" }
    if m < 24 * 60 { return "\(m / 60) h \(m % 60) min" }
    return "\(m / 1440) d \(m % 1440 / 60) h"
  }
  /// Now, then each moment the words change.
  static func ticks(_ until: Date, from now: Date) -> [Date] {
    let left = max(0, until.timeIntervalSince(now))
    let minutes = stride(from: Int(left / 60), through: 1, by: -1).map { until.addingTimeInterval(-Double($0) * 60 + 0.5) }
    let seconds = stride(from: 59, through: 0, by: -1).map { until.addingTimeInterval(-Double($0)) }
    return [now] + (minutes + seconds).filter { $0 > now }
  }
}
