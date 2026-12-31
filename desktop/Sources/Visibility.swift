import SwiftUI

private struct WindowSeen: EnvironmentKey {
  static let defaultValue = false
}

extension EnvironmentValues {
  var windowSeen: Bool {
    get { self[WindowSeen.self] }
    set { self[WindowSeen.self] = newValue }
  }
}

// Observe the actual Crew window. A visible PC window must not keep chat subscriptions alive.
private final class WindowProbe: NSView {
  var report: ((Bool) -> Void)?
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    let center = NotificationCenter.default
    center.removeObserver(self)
    if let window {
      for name in [NSWindow.didChangeOcclusionStateNotification, NSWindow.didMiniaturizeNotification,
                   NSWindow.didDeminiaturizeNotification] {
        center.addObserver(self, selector: #selector(changed), name: name, object: window)
      }
    }
    let locks = DistributedNotificationCenter.default()
    let sleeps = NSWorkspace.shared.notificationCenter
    locks.removeObserver(self)
    sleeps.removeObserver(self)
    if window != nil {
      for name in ["com.apple.screenIsLocked", "com.apple.screenIsUnlocked"] {
        locks.addObserver(self, selector: #selector(changed), name: .init(name), object: nil, suspensionBehavior: .deliverImmediately)
      }
      for name in [NSWorkspace.screensDidSleepNotification, NSWorkspace.screensDidWakeNotification] {
        sleeps.addObserver(self, selector: #selector(screens(_:)), name: name, object: nil)
      }
    }
    changed()
  }
  private var asleep = false
  @objc private func screens(_ note: Notification) {
    asleep = note.name == NSWorkspace.screensDidSleepNotification
    changed()
  }
  private var locked: Bool { (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool == true }
  @objc private func changed() {
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      report?(window?.occlusionState.contains(.visible) == true && window?.isMiniaturized == false && !asleep && !locked)
    }
  }
}

private struct WindowReader: NSViewRepresentable {
  @Binding var seen: Bool
  func makeNSView(context: Context) -> WindowProbe {
    let probe = WindowProbe()
    probe.report = { if seen != $0 { seen = $0 } }
    return probe
  }
  func updateNSView(_ view: WindowProbe, context: Context) {}
}

struct ObservedWindow<Content: View>: View {
  @ViewBuilder let content: () -> Content
  @State private var seen = false
  var body: some View {
    content().environment(\.windowSeen, seen).background(WindowReader(seen: $seen))
      .transaction { if !seen { $0.disablesAnimations = true } }
  }
}

private enum Subscription<Key: Equatable>: Equatable {
  case hidden, visible(Key)
}

private struct WhileSeen<Key: Equatable>: ViewModifier {
  @Environment(\.windowSeen) private var seen
  let key: Key
  let work: @MainActor () async -> Void
  func body(content: Content) -> some View {
    content.task(id: seen ? Subscription.visible(key) : .hidden) {
      if seen && !Task.isCancelled { await work() }
    }
  }
}

extension View {
  func whileSeen<Key: Equatable>(_ key: Key, _ work: @escaping @MainActor () async -> Void) -> some View {
    modifier(WhileSeen(key: key, work: work))
  }
}

extension Theme {
  private static let contrastDetail = Color(nsColor: NSColor(name: nil) { appearance in
    let light = appearance.bestMatch(from: [.aqua, .darkAqua]) == .aqua
    return NSColor(white: light ? 0.2 : 199/255, alpha: 1)
  })
  static var supporting: Color {
    if NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast { return contrastDetail }
    return Look.dial ? dim : Color(white: 168/255)
  }
}

struct QuietButton: ButtonStyle {
  var selected = false
  func makeBody(configuration: Configuration) -> some View {
    Feedback(pressed: configuration.isPressed, selected: selected, label: configuration.label)
  }

  private struct Feedback: View {
    let pressed: Bool, selected: Bool, label: ButtonStyleConfiguration.Label
    @Environment(\.isEnabled) private var enabled
    @Environment(\.isFocused) private var focused
    @Environment(\.colorSchemeContrast) private var contrast
    @State private var hover = false
    var body: some View {
      let amount = !enabled || selected ? 0.0 : pressed ? 0.14 : (hover || focused) ? 0.05 : 0
      label.background(Theme.paper.opacity(amount), in: RoundedRectangle(cornerRadius: 8))
        .overlay {
          if contrast == .increased {
            RoundedRectangle(cornerRadius: 8).strokeBorder(Color(white: 136/255), lineWidth: 1).allowsHitTesting(false)
          }
        }.onHover { hover = $0 }.opacity(enabled ? 1 : 0.55)
    }
  }
}
