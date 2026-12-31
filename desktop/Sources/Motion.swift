import SwiftUI

/// Small endless motion that the Mac's own graphics keep going, so a waiting window costs no work.
final class MotionLayerView: NSView {
  enum Kind { case ring, dots }
  private let kind: Kind
  var still: Bool { didSet { if oldValue != still { Self.choose() } } }
  private static let views = NSHashTable<MotionLayerView>.weakObjects()
  private var running = false
  private static var queued = false

  /// Everything that can be seen moves: a ring that stands still reads as broken. The Mac's graphics do the
  /// turning, so it costs the app nothing; what is hidden, scrolled away or minimised stops.
  private static func choose() {
    guard !queued else { return }
    queued = true
    DispatchQueue.main.async {
      queued = false
      let allowed = !ProcessInfo.processInfo.isLowPowerModeEnabled
      for view in views.allObjects {
        let go = allowed && view.eligible
        guard go != view.running else { continue }
        if go { view.run() } else { view.stop() }
      }
    }
  }

  private var eligible: Bool {
    !still && window?.occlusionState.contains(.visible) == true && window?.isMiniaturized == false
      && !isHiddenOrHasHiddenAncestor && !visibleRect.isEmpty
  }
  private func stop() {
    running = false
    layer?.sublayers?.forEach { $0.removeAnimation(forKey: "motion") }
  }
  /// For tests.
  var moves: Bool { running && layer?.sublayers?.allSatisfy { $0.animation(forKey: "motion") != nil } == true }
  @objc private func changed() { Self.choose() }
  override func viewDidHide() { super.viewDidHide(); Self.choose() }
  override func viewDidUnhide() { super.viewDidUnhide(); Self.choose() }
  override func layout() { super.layout(); Self.choose() }

  init(_ kind: Kind, still: Bool) {
    self.kind = kind
    self.still = still
    super.init(frame: .zero)
    wantsLayer = true
    build()
  }
  required init?(coder: NSCoder) { nil }
  override var intrinsicContentSize: NSSize { kind == .ring ? .init(width: 13, height: 13) : .init(width: 26, height: 4) }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    let center = NotificationCenter.default
    center.removeObserver(self)
    Self.views.remove(self)
    if let window {
      Self.views.add(self)
      for name in [NSApplication.didBecomeActiveNotification, NSApplication.didResignActiveNotification,
                   NSNotification.Name.NSProcessInfoPowerStateDidChange] {
        center.addObserver(self, selector: #selector(changed), name: name, object: nil)
      }
      center.addObserver(self, selector: #selector(changed), name: NSWindow.didChangeOcclusionStateNotification, object: window)
      if let clip = enclosingScrollView?.contentView {
        clip.postsBoundsChangedNotifications = true
        center.addObserver(self, selector: #selector(changed), name: NSView.boundsDidChangeNotification, object: clip)
      }
    } else { stop() }
    Self.choose()
  }

  private func build() {
    guard let layer else { return }
    if kind == .ring {
      let ring = CAShapeLayer()
      ring.frame = .init(x: 0, y: 0, width: 13, height: 13)
      ring.path = CGPath(ellipseIn: ring.bounds.insetBy(dx: 1, dy: 1), transform: nil)
      ring.strokeEnd = 0.72
      ring.lineWidth = 1.8
      ring.lineCap = .round
      ring.fillColor = nil
      ring.strokeColor = ink(0.55)
      layer.addSublayer(ring)
    } else {
      for i in 0..<4 {
        let dot = CALayer()
        dot.frame = .init(x: Double(i) * 7.5, y: 0, width: 3.5, height: 3.5)
        dot.cornerRadius = 1.75
        dot.backgroundColor = ink(1)
        dot.opacity = i < 2 ? 0.75 : 0.2
        layer.addSublayer(dot)
      }
    }
  }
  private func ink(_ alpha: CGFloat) -> CGColor {
    let light = effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .aqua
    return NSColor(white: light ? 0.15 : 0.95, alpha: alpha).cgColor
  }
  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    for l in layer?.sublayers ?? [] {
      if let ring = l as? CAShapeLayer { ring.strokeColor = ink(0.55) } else { l.backgroundColor = ink(1) }
    }
  }
  private func run() {
    guard window != nil, !still else { return }
    running = true
    for (i, l) in (layer?.sublayers ?? []).enumerated() {
      if kind == .ring {
        let turn = CABasicAnimation(keyPath: "transform.rotation.z")
        turn.fromValue = 0
        turn.toValue = -2 * Double.pi
        turn.duration = 1
        turn.repeatCount = .infinity
        turn.isRemovedOnCompletion = false
        l.add(turn, forKey: "motion")
      } else {
        // Empty, then one more dot each beat.
        let fill = CAKeyframeAnimation(keyPath: "opacity")
        fill.values = (0..<5).map { i < $0 ? 0.75 : 0.2 }
        fill.keyTimes = (0...5).map { NSNumber(value: Double($0) / 5) }
        fill.calculationMode = .discrete
        fill.duration = 1.4
        fill.repeatCount = .infinity
        fill.isRemovedOnCompletion = false
        l.add(fill, forKey: "motion")
      }
    }
  }
}

struct Motion: NSViewRepresentable {
  let kind: MotionLayerView.Kind
  @Environment(\.accessibilityReduceMotion) private var still
  init(_ kind: MotionLayerView.Kind) { self.kind = kind }
  func makeNSView(context: Context) -> MotionLayerView { MotionLayerView(kind, still: still) }
  func updateNSView(_ view: MotionLayerView, context: Context) { view.still = still }
  func sizeThatFits(_ proposal: ProposedViewSize, nsView: MotionLayerView, context: Context) -> CGSize? { nsView.intrinsicContentSize }
}
