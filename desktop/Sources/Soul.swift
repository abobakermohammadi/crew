import SwiftUI

/// A creature that reacts to what really happens: it taps its feet while it works and hops once
/// when its count goes up. Core Animation does the moving, so a waiting window costs nothing.
final class CreatureLayerView: NSView {
  private var kind: AgentKind
  private var working = false
  private var still = false
  private var hops = 0
  private let body = CALayer()
  private var feet = [CAShapeLayer]()

  init(kind: AgentKind) {
    self.kind = kind
    super.init(frame: .zero)
    wantsLayer = true
  }
  required init?(coder: NSCoder) { nil }
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
  override func layout() { super.layout(); draw() }
  // A window that was hidden or moved drops its animations.
  override func viewDidMoveToWindow() { super.viewDidMoveToWindow(); tap() }

  func update(kind: AgentKind, working: Bool, hops: Int, still: Bool) {
    let redraw = kind != self.kind
    let hop = hops > self.hops && !still
    (self.kind, self.working, self.hops, self.still) = (kind, working, hops, still)
    if redraw { draw() } else { tap() }
    if hop { jump() }
  }

  private func draw() {
    guard let layer, bounds.width > 0 else { return }
    if body.superlayer == nil { layer.addSublayer(body) }
    body.sublayers?.forEach { $0.removeFromSuperlayer() }
    body.frame = bounds
    let rows = Sprites.rows(kind), w = rows[0].count, h = rows.count
    let px = min(bounds.width / CGFloat(w), bounds.height / CGFloat(h + 1))
    let ox = (bounds.width - px * CGFloat(w)) / 2, oy = bounds.height - px * CGFloat(h)
    // The last two rows are the legs: left and right, so they can take turns.
    let paths = [CGMutablePath(), CGMutablePath(), CGMutablePath()]
    for (y, row) in rows.enumerated() {
      for (x, c) in row.enumerated() where c == "#" {
        let part = y < h - 2 ? 0 : x < w / 2 ? 1 : 2
        paths[part].addRect(CGRect(x: ox + CGFloat(x) * px, y: oy + CGFloat(y) * px, width: px, height: px))
      }
    }
    let color = NSColor(kind.color).cgColor
    let shapes = paths.map { path in
      let shape = CAShapeLayer()
      shape.frame = bounds
      shape.path = path
      shape.fillColor = color
      body.addSublayer(shape)
      return shape
    }
    feet = Array(shapes.dropFirst())
    tap()
  }

  private func tap() {
    feet.forEach { $0.removeAnimation(forKey: "tap") }
    guard working, !still, window != nil, !ProcessInfo.processInfo.isLowPowerModeEnabled else { return }
    for (i, foot) in feet.enumerated() {
      let step = CAKeyframeAnimation(keyPath: "transform.translation.y")
      step.values = i == 0 ? [-1.5, 0] : [0, -1.5]
      step.keyTimes = [0, 0.5, 1]
      step.calculationMode = .discrete
      step.duration = 0.44
      step.repeatCount = .infinity
      step.isRemovedOnCompletion = false
      foot.add(step, forKey: "tap")
    }
  }

  private func jump() {
    let up = CAKeyframeAnimation(keyPath: "transform.translation.y")
    up.values = [0, 1.5, -8, 0, 1, 0]
    up.keyTimes = [0, 0.18, 0.5, 0.8, 0.9, 1]
    up.duration = 0.55
    up.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
    body.add(up, forKey: "hop")
  }
}

struct LivingCreature: NSViewRepresentable {
  let kind: AgentKind
  var working = false
  /// Goes up when something happens to it; it hops once.
  var hops = 0
  @Environment(\.accessibilityReduceMotion) private var still
  func makeNSView(context: Context) -> CreatureLayerView { CreatureLayerView(kind: kind) }
  func updateNSView(_ view: CreatureLayerView, context: Context) { view.update(kind: kind, working: working, hops: hops, still: still) }
}
