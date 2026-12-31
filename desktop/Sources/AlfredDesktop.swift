import SwiftUI
import AppKit

enum AlfredHome: String, CaseIterable {
  case desktop, inside, nowhere
  var title: String {
    switch self { case .desktop: "On the whole screen"; case .inside: "Only inside Crew"; case .nowhere: "Nowhere" }
  }
}

enum AlfredSurface: Equatable { case desktop, inside, nowhere }

enum AlfredDesktopPlace {
  static let petSize: CGFloat = 72
  static let hostSize = CGSize(width: 260, height: 158)
  static var petInset: CGFloat { hostSize.width - petSize }
  static func hostOrigin(forPet origin: CGPoint) -> CGPoint { CGPoint(x: origin.x - petInset, y: origin.y) }
  static func petOrigin(forHost origin: CGPoint) -> CGPoint { CGPoint(x: origin.x + petInset, y: origin.y) }
  static func clamp(_ point: CGPoint, in frame: CGRect, size: CGFloat = 72) -> CGPoint {
    CGPoint(x: min(max(point.x, frame.minX), max(frame.minX, frame.maxX - size)),
            y: min(max(point.y, frame.minY), max(frame.minY, frame.maxY - size)))
  }
  static func snap(_ point: CGPoint, in frame: CGRect, size: CGFloat = 72) -> CGPoint {
    var p = clamp(point, in: frame, size: size)
    let distances = [p.x - frame.minX, frame.maxX - size - p.x, p.y - frame.minY, frame.maxY - size - p.y]
    switch distances.enumerated().min(by: { $0.element < $1.element })?.offset {
    case 0: p.x = frame.minX
    case 1: p.x = max(frame.minX, frame.maxX - size)
    case 2: p.y = frame.minY
    default: p.y = max(frame.minY, frame.maxY - size)
    }
    // A release near a corner settles against both adjoining edges.
    if p.x - frame.minX < size / 2 { p.x = frame.minX }
    if frame.maxX - size - p.x < size / 2 { p.x = max(frame.minX, frame.maxX - size) }
    if p.y - frame.minY < size / 2 { p.y = frame.minY }
    if frame.maxY - size - p.y < size / 2 { p.y = max(frame.minY, frame.maxY - size) }
    return p
  }
  static func tomorrow(from now: Date, calendar: Calendar = .current) -> Date {
    calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: now)) ?? now.addingTimeInterval(86400)
  }
  static func hidden(until: Date, now: Date) -> Bool { until > now }
  static func screenFrame(for point: CGPoint, among frames: [CGRect], fallback: CGRect?) -> CGRect? {
    frames.first(where: { $0.contains(point) }) ?? fallback
  }
  static func surface(home: AlfredHome, hiddenUntil: Date, now: Date) -> AlfredSurface {
    switch home {
    case .desktop: hidden(until: hiddenUntil, now: now) ? .nowhere : .desktop
    case .inside: .inside
    case .nowhere: .nowhere
    }
  }
  static func canShowBubble(quiet: Bool, lowPower: Bool, fullScreen: Bool, captured: Bool, presenting: Bool = false) -> Bool {
    !quiet && !lowPower && !fullScreen && !captured && !presenting
  }
}

final class AlfredPetHost: NSHostingView<AnyView> {
  var bubbleVisible = false
  override func hitTest(_ point: NSPoint) -> NSView? {
    let p = convert(point, from: superview)
    let y = isFlipped ? bounds.maxY - p.y : p.y - bounds.minY
    let dx = p.x - (bounds.maxX - 36), dy = y - 36
    let onPet = dx * dx + dy * dy <= 36 * 36
    let onBubble = bubbleVisible && CGRect(x: 8, y: 76, width: bounds.width - 16, height: 82).contains(CGPoint(x: p.x, y: y))
    guard onPet || onBubble else { return nil }
    return super.hitTest(point)
  }
}

final class AlfredChatPanel: NSPanel {
  override var canBecomeKey: Bool { true }
}

final class AlfredPanel: NSPanel {
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
}

@MainActor final class AlfredDesktopController {
  private let desk: Desk
  private var panel: AlfredPanel?
  private var chat: NSPanel?
  private var outside: Any?
  private var local: Any?
  private var pointerGlobal: Any?
  private var pointerLocal: Any?
  private var observers: [NSObjectProtocol] = []
  private var wake: Task<Void, Never>?
  private var bubbleWake: Task<Void, Never>?
  var reopenCrew: (() -> Void)?
  init(_ desk: Desk) {
    self.desk = desk
    let center = NotificationCenter.default
    for name in [NSApplication.didChangeScreenParametersNotification, NSApplication.didBecomeActiveNotification,
                 NSApplication.didResignActiveNotification, NSNotification.Name.NSProcessInfoPowerStateDidChange] {
      observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
        Task { @MainActor in self?.update() }
      })
    }
    let workspace = NSWorkspace.shared.notificationCenter
    for name in [NSWorkspace.didActivateApplicationNotification, NSWorkspace.screensDidSleepNotification, NSWorkspace.screensDidWakeNotification] {
      observers.append(workspace.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
        Task { @MainActor in self?.update() }
      })
    }
    observe()
  }
  private func observe() {
    withObservationTracking { update() } onChange: { [weak self] in
      Task { @MainActor in self?.observe() }
    }
  }
  private func screenID(_ screen: NSScreen) -> String {
    String((screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value ?? 0)
  }
  private func position(_ screen: NSScreen) -> CGPoint {
    let key = "alfredDesktopPlace." + screenID(screen)
    let values = desk.store?.array(forKey: key) as? [Double]
    let frame = screen.visibleFrame
    let p = values?.count == 2 ? CGPoint(x: values![0], y: values![1]) : CGPoint(x: frame.maxX - 72, y: frame.minY)
    return AlfredDesktopPlace.clamp(p, in: frame)
  }
  private var petScreen: NSScreen? {
    guard let panel else { return NSScreen.main ?? NSScreen.screens.first }
    let origin = AlfredDesktopPlace.petOrigin(forHost: panel.frame.origin)
    let point = CGPoint(x: origin.x + 36, y: origin.y + 36)
    let fallback = NSScreen.main ?? NSScreen.screens.first
    guard let frame = AlfredDesktopPlace.screenFrame(for: point, among: NSScreen.screens.map(\.frame), fallback: fallback?.frame) else { return nil }
    return NSScreen.screens.first { $0.frame == frame } ?? fallback
  }
  func update() {
    // State updates enqueue reactions; observe them so desktop delivery is event driven.
    _ = desk.state
    let until = desk.alfredHiddenUntil
    let visible = AlfredDesktopPlace.surface(home: desk.alfredHome, hiddenUntil: until, now: Date()) == .desktop
    wake?.cancel(); wake = nil
    if !visible {
      bubbleWake?.cancel(); bubbleWake = nil
      desk.alfredBubbleTimer?.cancel(); desk.alfredBubbleTimer = nil
      desk.alfredBubble = nil
      panel?.orderOut(nil); closeChat()
      stopPointerMonitoring()
      if desk.alfredHome == .desktop && AlfredDesktopPlace.hidden(until: until, now: Date()) {
        wake = Task { [weak self] in
          try? await Task.sleep(for: .seconds(max(1, until.timeIntervalSinceNow)))
          guard !Task.isCancelled else { return }; self?.update()
        }
      }
      return
    }
    let petPoint = panel.map { CGPoint(x: $0.frame.minX + AlfredDesktopPlace.petInset + 36, y: $0.frame.minY + 36) }
    let petHasScreen = petPoint.map { point in NSScreen.screens.contains { $0.frame.contains(point) } } ?? false
    guard let screen = petPoint.flatMap({ point in
      let fallback = NSScreen.main ?? NSScreen.screens.first
      guard let frame = AlfredDesktopPlace.screenFrame(for: point, among: NSScreen.screens.map(\.frame), fallback: fallback?.frame) else { return nil }
      return NSScreen.screens.first { $0.frame == frame } ?? fallback
    }) ?? NSScreen.main ?? NSScreen.screens.first else { return }
    if panel == nil {
      let size = AlfredDesktopPlace.hostSize
      let p = AlfredPanel(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
      p.isOpaque = false; p.backgroundColor = .clear; p.hasShadow = false
      p.level = .floating; p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
      p.isExcludedFromWindowsMenu = true; p.hidesOnDeactivate = false
      p.acceptsMouseMovedEvents = true
      p.contentView = AlfredPetHost(rootView: AnyView(AlfredDesktopPet(controller: self).environment(desk)))
      panel = p
      p.setFrameOrigin(AlfredDesktopPlace.hostOrigin(forPet: position(screen)))
    } else if let p = panel, !petHasScreen {
      p.setFrameOrigin(AlfredDesktopPlace.hostOrigin(forPet: position(screen)))
    } else if let p = panel {
      let pet = AlfredDesktopPlace.clamp(AlfredDesktopPlace.petOrigin(forHost: p.frame.origin), in: screen.visibleFrame)
      p.setFrameOrigin(AlfredDesktopPlace.hostOrigin(forPet: pet))
    }
    startPointerMonitoring()
    panel?.orderFrontRegardless()
    (panel?.contentView as? AlfredPetHost)?.bubbleVisible = desk.alfredBubble != nil
    updatePointer()
    showBubbleIfAllowed()
  }
  private func startPointerMonitoring() {
    guard pointerLocal == nil else { return }
    pointerGlobal = NSEvent.addGlobalMonitorForEvents(matching: [.mouseMoved, .leftMouseDragged, .rightMouseDragged, .leftMouseUp, .rightMouseUp]) { [weak self] _ in
      Task { @MainActor in self?.updatePointer() }
    }
    pointerLocal = NSEvent.addLocalMonitorForEvents(matching: [.mouseMoved, .leftMouseDragged, .rightMouseDragged, .leftMouseUp, .rightMouseUp]) { [weak self] event in
      self?.updatePointer(); return event
    }
  }
  private func stopPointerMonitoring() {
    if let pointerGlobal { NSEvent.removeMonitor(pointerGlobal); self.pointerGlobal = nil }
    if let pointerLocal { NSEvent.removeMonitor(pointerLocal); self.pointerLocal = nil }
  }
  private func updatePointer() {
    guard let p = panel else { return }
    // Keep the window receiving the whole drag even if the pointer leaves the pet.
    guard NSEvent.pressedMouseButtons == 0 else { return }
    let point = NSEvent.mouseLocation
    let pet = CGRect(origin: AlfredDesktopPlace.petOrigin(forHost: p.frame.origin), size: CGSize(width: 72, height: 72))
    let dx = point.x - pet.midX, dy = point.y - pet.midY
    let bubble = CGRect(x: p.frame.minX + 8, y: p.frame.minY + 76, width: p.frame.width - 16, height: 82)
    p.ignoresMouseEvents = !(dx * dx + dy * dy <= 36 * 36 || (desk.alfredBubble != nil && bubble.contains(point)))
  }
  func move(_ delta: CGSize, finished: Bool, predictedExtra: CGSize = .zero) {
    guard let p = panel else { return }
    let oldPet = AlfredDesktopPlace.petOrigin(forHost: p.frame.origin)
    let origin = CGPoint(x: oldPet.x + delta.width + predictedExtra.width, y: oldPet.y - delta.height - predictedExtra.height)
    let screen = NSScreen.screens.first(where: { $0.frame.contains(NSEvent.mouseLocation) }) ?? p.screen ?? NSScreen.main
    guard let screen else { return }
    let place = finished ? AlfredDesktopPlace.snap(origin, in: screen.visibleFrame) : AlfredDesktopPlace.clamp(origin, in: screen.visibleFrame)
    p.setFrameOrigin(AlfredDesktopPlace.hostOrigin(forPet: place))
    if finished { desk.store?.set([Double(place.x), Double(place.y)], forKey: "alfredDesktopPlace." + screenID(screen)) }
    closeChat()
  }
  func hide(until: Date) { desk.alfredHiddenUntil = until }
  func showBubbleIfAllowed() {
    bubbleWake?.cancel(); bubbleWake = nil
    guard desk.alfredHome == .desktop, let screen = petScreen,
          AlfredDesktopPlace.canShowBubble(quiet: desk.alfredQuietToday,
            lowPower: ProcessInfo.processInfo.isLowPowerModeEnabled,
            fullScreen: Self.frontmostWindowFillsScreen(screen),
            // macOS does not provide a reliable general screen-sharing indicator. Keep message bubbles private.
            captured: true,
            presenting: Self.presentationIsRunning) else {
      if desk.alfredBubble != nil {
        desk.alfredBubbleTimer?.cancel()
        desk.alfredBubbleTimer = nil
        desk.alfredBubble = nil
      }
      return
    }
    let typing = NSApp.keyWindow?.firstResponder is NSTextView || NSApp.keyWindow?.firstResponder is NSTextField
    let blocked = desk.settings != nil || desk.pending != nil || desk.pictures != nil || desk.sharing != nil
    let now = Date()
    guard let next = desk.alfredReactions.take(now: now, typing: typing, quiet: blocked, cardVisible: blocked) else {
      if !typing && !blocked, let date = desk.alfredReactions.nextEligibleDate(now: now) {
        bubbleWake = Task { [weak self] in
          try? await Task.sleep(for: .seconds(max(0, date.timeIntervalSinceNow)))
          guard !Task.isCancelled else { return }
          self?.update()
        }
      }
      return
    }
    desk.alfredBubble = next
    (panel?.contentView as? AlfredPetHost)?.bubbleVisible = true
    desk.alfredBubbleTimer?.cancel()
    desk.alfredBubbleTimer = Task { [weak desk] in
      try? await Task.sleep(for: .seconds(6))
      guard !Task.isCancelled else { return }
      desk?.alfredBubble = nil
      desk?.alfredBubbleTimer = nil
    }
  }
  private static func frontmostWindowFillsScreen(_ screen: NSScreen) -> Bool {
    guard let app = NSWorkspace.shared.frontmostApplication else { return false }
    let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    guard let windows = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else { return false }
    let frame = screen.frame
    let desktop = NSScreen.screens.reduce(CGRect.null) { $0.union($1.frame) }
    for window in windows where (window[kCGWindowOwnerPID as String] as? pid_t) == app.processIdentifier {
      guard let bounds = window[kCGWindowBounds as String] as? NSDictionary,
            let raw = CGRect(dictionaryRepresentation: bounds) else { continue }
      let rect = CGRect(x: raw.minX, y: desktop.maxY - raw.maxY, width: raw.width, height: raw.height)
      if rect.minX <= frame.minX + 2 && rect.maxX >= frame.maxX - 2 && rect.minY <= frame.minY + 2 && rect.maxY >= frame.maxY - 2 { return true }
    }
    return false
  }
  private static var presentationIsRunning: Bool {
    guard let app = NSWorkspace.shared.frontmostApplication else { return false }
    let id = (app.bundleIdentifier ?? "").lowercased()
    guard ["com.apple.keynote", "com.microsoft.powerpoint", "com.microsoft.powerpoint.macos", "com.google.chrome"].contains(id),
          let screen = NSScreen.main ?? NSScreen.screens.first else { return false }
    return frontmostWindowFillsScreen(screen)
  }
  func openSettings() { desk.settings = .alfred; showCrew() }
  func showCrew() {
    reopenCrew?()
    NSApp.activate(ignoringOtherApps: true)
    if let window = NSApp.windows.first(where: { !($0 is NSPanel) && $0.canBecomeMain }) { window.makeKeyAndOrderFront(nil) }
  }
  func toggleChat() {
    if chat != nil { closeChat(); return }
    guard let host = panel, let screen = petScreen, let chief = desk.chief else { return }
    let pet = CGRect(origin: AlfredDesktopPlace.petOrigin(forHost: host.frame.origin), size: CGSize(width: 72, height: 72))
    let width: CGFloat = 390, height: CGFloat = min(482, screen.visibleFrame.height)
    let x = pet.maxX + width <= screen.visibleFrame.maxX ? pet.maxX : pet.minX - width
    let origin = CGPoint(x: min(max(x, screen.visibleFrame.minX), screen.visibleFrame.maxX - width), y: min(max(pet.midY - height / 2, screen.visibleFrame.minY), screen.visibleFrame.maxY - height))
    let p = AlfredChatPanel(contentRect: NSRect(origin: origin, size: CGSize(width: width, height: height)), styleMask: [.borderless], backing: .buffered, defer: false)
    p.isOpaque = false; p.backgroundColor = .clear; p.hasShadow = true; p.level = .floating
    p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]; p.isExcludedFromWindowsMenu = true
    p.contentView = NSHostingView(rootView: AlfredDesktopChat(chief: chief, close: { [weak self] in self?.closeChat() }, open: { [weak self] in self?.closeChat(); self?.showCrew(); self?.desk.open(chief.id) }).environment(desk))
    chat = p; NSApp.activate(ignoringOtherApps: true); p.makeKeyAndOrderFront(nil)
    outside = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in Task { @MainActor in self?.closeChat() } }
    local = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .keyDown]) { [weak self] event in
      if event.type == .keyDown && event.keyCode == 53 { self?.closeChat(); return nil }
      if event.type != .keyDown && event.window !== self?.chat { self?.closeChat() }
      return event
    }
  }
  func closeChat() {
    chat?.orderOut(nil); chat = nil
    if let outside { NSEvent.removeMonitor(outside); self.outside = nil }
    if let local { NSEvent.removeMonitor(local); self.local = nil }
  }
}

struct AlfredDesktopPet: View {
  @Environment(Desk.self) private var d
  let controller: AlfredDesktopController
  @State private var previous = CGSize.zero
  @State private var hovered = false
  var body: some View {
      ZStack(alignment: .bottomTrailing) {
      if let bubble = d.alfredBubble {
        Button {
          d.alfredBubble = nil
          controller.showCrew()
          if !bubble.chat.isEmpty { d.open(bubble.chat) } else if let chief = d.chief { d.open(chief.id) }
        } label: {
          Text(bubble.text).font(.ui(size: 12)).lineLimit(3).fixedSize(horizontal: false, vertical: true).padding(.horizontal, 10).padding(.vertical, 8)
            .background(Theme.raised, in: RoundedRectangle(cornerRadius: 11)).overlay(RoundedRectangle(cornerRadius: 11).strokeBorder(Theme.cardLine))
        }.buttonStyle(.plain).fixedSize().frame(maxWidth: 230).offset(x: -8, y: -78).accessibilityLabel("Open chat: \(bubble.text)")
      }
      Bot(size: 64, pose: d.alfredPose ?? .idle).frame(width: 72, height: 72)
        .overlay(alignment: .topTrailing) {
          if hovered {
            Button { controller.hide(until: Date().addingTimeInterval(3600)) } label: {
              Image(systemName: "xmark").font(.system(size: 9, weight: .bold))
                .frame(width: 20, height: 20).background(.black, in: Circle())
            }
            .buttonStyle(.plain).offset(x: -38, y: 12)
            .accessibilityLabel("Hide Alfred for an hour")
          }
        }
    }.frame(width: AlfredDesktopPlace.hostSize.width, height: AlfredDesktopPlace.hostSize.height, alignment: .bottomTrailing).contentShape(Rectangle())
      .onTapGesture(count: 2) { controller.showCrew() }
      .onTapGesture { controller.toggleChat() }
      .gesture(DragGesture(minimumDistance: 4).onChanged { value in
        controller.move(CGSize(width: value.translation.width - previous.width, height: value.translation.height - previous.height), finished: false)
        previous = value.translation
      }.onEnded { value in
        let flick = CGSize(width: value.predictedEndTranslation.width - value.translation.width,
                           height: value.predictedEndTranslation.height - value.translation.height)
        previous = .zero
        controller.move(.zero, finished: true, predictedExtra: flick)
      })
      .contextMenu { menu }
      .onHover { hovered = $0 }.accessibilityElement(children: .contain).accessibilityLabel("Alfred")
      .accessibilityHint("Click for chat, double-click to open Crew, drag to move, or right-click for options")
  }
  @ViewBuilder private var menu: some View {
    Button("Hide for an hour") { controller.hide(until: Date().addingTimeInterval(3600)) }
    Button("Hide until tomorrow") { controller.hide(until: AlfredDesktopPlace.tomorrow(from: Date())) }
    Button("Only inside Crew") { d.alfredHome = .inside }
    Button("Settings…") { controller.openSettings() }
  }
}

struct AlfredDesktopChat: View {
  @Environment(Desk.self) private var d
  let chief: Agent
  let close: () -> Void
  let open: () -> Void
  var body: some View {
    VStack(spacing: 0) {
      HStack { Text("Alfred").font(.ui(size: 13, weight: .semibold)); Spacer(); Button("Open big", action: open); Button("Close", action: close) }.padding(12)
      Conversation(a: chief)
    }.background(Look.page, in: RoundedRectangle(cornerRadius: 14)).environment(\.colorScheme, .dark).accessibilityLabel("Alfred chat")
  }
}
