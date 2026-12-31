// The Windows PC on the Mac, in its own window with a normal mouse and keyboard.
// Nothing typed is kept, and the window stays out of screenshots and recordings.
import AppKit
import Observation
import SwiftUI

/// The way in, from Health. It also tells Crew's server about this Mac's key, so the PC can trust it.
struct PCScreenButton: View {
  @Environment(Desk.self) private var d
  private var keys: PCKeys { .device(Host.current().localizedName ?? "Mac") }
  @State private var code: String?
  var body: some View {
    VStack(spacing: 6) {
      if d.healthDevice == .windows {
        if let client = d.client, let pc = d.liveHosts.first(where: { $0.device == .windows }) {
          Button("Open screen") { PCWindow.open(machine: pc.name, pairing: client.pairing, keys: keys) }.chip()
            .help("See and control \(pc.name)")
        }
        if let code {
          Text("This Mac's screen code: \(code)").font(.caption).foregroundStyle(Theme.dim).textSelection(.enabled)
        }
      }
    }.task(id: d.client?.pairing) {
      guard !d.demo, d.snapshot.isEmpty, let client = d.client else { return }
      await PCScreen.register(client, keys: keys)
      code = PCScreen(keys: keys).ownCode
    }
  }
}

/// One PC window at a time. Closing, minimising or hiding it ends the session.
@MainActor final class PCWindow: NSObject, NSWindowDelegate {
  private static var current: PCWindow?
  private let pc: PCScreen
  private let window: NSWindow
  private var hidden: NSObjectProtocol?

  static func open(machine: String, pairing: Pairing, keys: PCKeys) {
    if let current, current.window.title == machine, current.window.isVisible, !current.window.isMiniaturized {
      return current.window.makeKeyAndOrderFront(nil)
    }
    current?.window.close()
    current = PCWindow(machine: machine, pairing: pairing, keys: keys)
  }

  private init(machine: String, pairing: Pairing, keys: PCKeys) {
    pc = PCScreen(keys: keys)
    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1100, height: 720),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    super.init()
    let pc = pc
    let start = { pc.start(machine: machine, pairing: pairing, maxSide: 1920) }
    window.title = machine
    window.isReleasedWhenClosed = false
    window.sharingType = .none
    window.isRestorable = false
    window.delegate = self
    window.contentViewController = NSHostingController(rootView: PCView(pc: pc, again: start) { [weak window] in window?.close() })
    window.setContentSize(NSSize(width: 1100, height: 720))
    window.center()
    window.makeKeyAndOrderFront(nil)
    hidden = NotificationCenter.default.addObserver(forName: NSApplication.didHideNotification, object: nil, queue: .main) { [weak pc] _ in
      MainActor.assumeIsolated { pc?.end() }
    }
    start()
  }

  private func leave() { pc.end() }
  func windowDidMiniaturize(_ notification: Notification) { leave() }
  func windowWillClose(_ notification: Notification) {
    leave()
    hidden.map(NotificationCenter.default.removeObserver)
    if Self.current === self { Self.current = nil }
  }
  func windowDidResignKey(_ notification: Notification) { pc.release() }
}

struct PCView: View {
  let pc: PCScreen
  let again: () -> Void
  let close: () -> Void

  var body: some View {
    VStack(spacing: 0) {
      bar
      ZStack {
        PCSurface(pc: pc, picture: pc.picture, control: pc.control)
        status
      }.frame(maxWidth: .infinity, maxHeight: .infinity)
    }.background(.black).preferredColorScheme(.dark)
  }

  private var bar: some View {
    HStack(spacing: 8) {
      if pc.phase == .live {
        if pc.allowed {
          Picker("Mode", selection: Binding(get: { pc.controlling }, set: { pc.setControl($0) })) {
            Text("View").tag(false)
            Text("Control").tag(true)
          }.pickerStyle(.segmented).labelsHidden().fixedSize()
        } else {
          Text("View only. Control is switched on at the PC.").foregroundStyle(Theme.dim)
        }
        if pc.displays.count > 1 {
          Picker("Monitor", selection: Binding(get: { pc.displayID }, set: { pc.show(display: $0) })) {
            ForEach(pc.displays, id: \.id) { Text("Monitor \($0.id + 1)\($0.main ? ", main" : "")").tag($0.id) }
          }.labelsHidden().fixedSize()
        }
        if pc.control, !pc.focused {
          Text("Click in the picture, then you can type.").foregroundStyle(Theme.dim)
        }
        if pc.canType {
          Button("Paste text", action: paste).chip()
          Button("Win") { pc.key("win") }.chip().help("Windows key")
          Button("Esc") { pc.key("esc") }.chip()
          Button("Tab") { pc.key("tab") }.chip()
        }
      }
      Spacer()
      Button("Stop") { pc.end(); close() }.chip().foregroundStyle(Theme.red)
    }.font(.system(size: Look.s(12), weight: .medium)).padding(8)
  }

  @ViewBuilder private var status: some View {
    switch pc.phase {
    case .idle: words("Not connected.")
    case .connecting: words("Connecting…")
    case .live: EmptyView()
    case .compare(let code):
      VStack(spacing: 14) {
        words("Does your PC show this code? Install Crew printed it there.")
        Text(code).font(.system(size: Look.s(34), weight: .semibold, design: .monospaced))
        HStack {
          Button("Yes, same code") { pc.confirm(true) }.chip()
          Button("No") { pc.confirm(false) }.chip()
        }
      }.padding(24)
    case .ended(let why):
      VStack(spacing: 14) {
        words(why)
        Button("Open again", action: again).chip()
        if let code = pc.ownCode { words("This Mac's code: \(code)") }
      }.padding(24)
    }
  }

  private func words(_ text: String) -> some View {
    Text(text).font(.system(size: Look.s(14))).foregroundStyle(Theme.dim).multilineTextAlignment(.center)
  }

  private func paste() {
    guard let text = NSPasteboard.general.string(forType: .string) else { return }
    if !pc.paste(text) {
      let alert = NSAlert()
      alert.messageText = "That is too long to paste."
      alert.runModal()
    }
  }
}

private struct PCSurface: NSViewRepresentable {
  let pc: PCScreen
  var picture: CGImage?
  var control: Bool

  func makeNSView(context: Context) -> PCSurfaceView { PCSurfaceView(pc: pc) }
  func updateNSView(_ view: PCSurfaceView, context: Context) {
    view.picture = picture
    view.needsDisplay = true
    if control, let window = view.window, window.firstResponder !== view { window.makeFirstResponder(view) }
  }
}

final class PCSurfaceView: NSView {
  private let pc: PCScreen
  var picture: CGImage?
  private var area: NSTrackingArea?

  init(pc: PCScreen) {
    self.pc = pc
    super.init(frame: .zero)
  }
  required init?(coder: NSCoder) { fatalError() }

  override var isFlipped: Bool { true }
  override var acceptsFirstResponder: Bool { true }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { false }

  private var viewport: ScreenViewport {
    var v = ScreenViewport()
    v.resize(view: bounds.size, content: picture.map { CGSize(width: $0.width, height: $0.height) } ?? .zero)
    return v
  }

  override func draw(_ dirtyRect: NSRect) {
    guard let picture else { return }
    NSImage(cgImage: picture, size: .zero).draw(in: viewport.rect, from: .zero, operation: .copy, fraction: 1,
      respectFlipped: true, hints: nil)
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    area.map(removeTrackingArea)
    let new = NSTrackingArea(rect: .zero, options: [.mouseMoved, .activeInKeyWindow, .inVisibleRect], owner: self)
    addTrackingArea(new)
    area = new
  }

  private func point(_ event: NSEvent, clamp: Bool = false) -> CGPoint? {
    viewport.normalized(convert(event.locationInWindow, from: nil), clamp: clamp)
  }
  private func latch(_ event: NSEvent) {
    var mods: Set<String> = []
    if event.modifierFlags.contains(.control) || event.modifierFlags.contains(.command) { mods.insert("ctrl") }
    if event.modifierFlags.contains(.option) { mods.insert("alt") }
    if event.modifierFlags.contains(.shift) { mods.insert("shift") }
    pc.mods = mods
  }
  private func button(_ t: String, _ event: NSEvent, right: Bool) {
    window?.makeFirstResponder(self)
    guard let p = point(event, clamp: t == "up") else { return }
    latch(event)
    pc.pointer(t, at: p, right: right)
  }

  override func mouseDown(with event: NSEvent) { button("down", event, right: false) }
  override func mouseUp(with event: NSEvent) { button("up", event, right: false) }
  override func rightMouseDown(with event: NSEvent) { button("down", event, right: true) }
  override func rightMouseUp(with event: NSEvent) { button("up", event, right: true) }
  override func mouseDragged(with event: NSEvent) { if let p = point(event, clamp: true) { pc.move(to: p) } }
  override func rightMouseDragged(with event: NSEvent) { mouseDragged(with: event) }
  override func mouseMoved(with event: NSEvent) { if let p = point(event) { pc.move(to: p) } }

  override func scrollWheel(with event: NSEvent) {
    guard let p = point(event) else { return }
    let size = viewport.rect.size
    guard size.width > 0, size.height > 0 else { return }
    latch(event)
    let precise = event.hasPreciseScrollingDeltas
    pc.scroll(at: p, by: CGSize(width: event.scrollingDeltaX * (precise ? 1 / size.width : 0.1),
      height: event.scrollingDeltaY * (precise ? 1 / size.height : 0.1)))
    pc.mods = []
  }

  private static let special: [UInt16: String] = [
    53: "esc", 48: "tab", 36: "return", 76: "enter", 51: "delete", 117: "forwarddelete", 123: "left", 124: "right",
    125: "down", 126: "up", 115: "home", 119: "end", 116: "pageup", 121: "pagedown", 122: "f1", 120: "f2", 99: "f3",
    118: "f4", 96: "f5", 97: "f6", 98: "f7", 100: "f8", 101: "f9", 109: "f10", 103: "f11", 111: "f12",
  ]

  /// Menu shortcuts of this app must not take keys meant for the PC. Close, quit, hide and minimise stay here.
  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    guard event.type == .keyDown, pc.control, window?.firstResponder === self else { return super.performKeyEquivalent(with: event) }
    if event.modifierFlags.contains(.command), ["q", "w", "h", "m"].contains(event.charactersIgnoringModifiers?.lowercased()) {
      return super.performKeyEquivalent(with: event)
    }
    keyDown(with: event)
    return true
  }

  override func keyDown(with event: NSEvent) {
    guard pc.control else { return super.keyDown(with: event) }
    guard pc.canType else { return NSSound.beep() }
    pc.mods = []
    let flags = event.modifierFlags
    var mods: [String] = []
    if flags.contains(.control) || flags.contains(.command) { mods.append("ctrl") }
    if flags.contains(.option) { mods.append("alt") }
    if flags.contains(.shift) { mods.append("shift") }
    if let name = Self.special[event.keyCode] { return pc.key(name, extra: mods) }
    let plain = event.charactersIgnoringModifiers?.lowercased() ?? ""
    if flags.contains(.command), plain == "v" {
      if let text = NSPasteboard.general.string(forType: .string), !pc.paste(text) { NSSound.beep() }
    } else if flags.contains(.command) || flags.contains(.control) {
      if plain.count == 1 { pc.key(plain == " " ? "space" : plain, extra: mods) }
    } else if let text = event.characters, !text.isEmpty {
      pc.type(text)
    }
  }
}
