// Turns messages into CGEvents, and remembers what is held so nothing is ever left stuck.
import AppKit
import ApplicationServices

/// Where events go. The real one posts them; tests only record them.
protocol EventSink: AnyObject { func post(_ event: CGEvent) }
final class SystemSink: EventSink {
    func post(_ event: CGEvent) { event.post(tap: .cghidEventTap) }
}

final class Injector {
    private let sink: EventSink
    private let source = CGEventSource(stateID: .hidSystemState)
    var bounds: CGRect
    var allowed = false
    private(set) var heldMods: [String] = [] { didSet { onHeld(heldMods, heldButtons) } }
    private(set) var heldButtons: Set<String> = [] { didSet { onHeld(heldMods, heldButtons) } }
    /// Told whenever what is held changes, so a killed helper can be cleaned up after.
    var onHeld: ([String], Set<String>) -> Void = { _, _ in }
    var holding: Bool { !heldMods.isEmpty || !heldButtons.isEmpty }
    private var point: CGPoint

    init(bounds: CGRect, sink: EventSink = SystemSink()) {
        self.bounds = bounds
        self.sink = sink
        point = CGPoint(x: bounds.midX, y: bounds.midY)
        source?.localEventsSuppressionInterval = 0
    }

    func handle(_ m: ScreenMessage) {
        if m.t == "release" { return releaseAll() }
        guard allowed else { return }
        let mods = m.mods ?? []
        switch m.t {
        case "move":
            if let p = at(m) { move(to: p) }
        case "click":
            guard let p = at(m), let b = m.b else { return }
            holding(mods) {
                move(to: p)
                button(b, down: true, count: m.n ?? 1)
                button(b, down: false, count: m.n ?? 1)
            }
        case "down":
            guard let p = at(m), let b = m.b else { return }
            press(mods)
            move(to: p)
            button(b, down: true, count: m.n ?? 1)
        case "up":
            guard let p = at(m), let b = m.b else { return }
            move(to: p)
            button(b, down: false, count: m.n ?? 1)
            releaseMods()
        case "scroll":
            guard let p = at(m) else { return }
            holding(mods) {
                move(to: p)
                scroll(dx: (m.dx ?? 0) * bounds.width, dy: (m.dy ?? 0) * bounds.height)
            }
        case "key":
            guard let name = m.key, let k = ScreenKeys.resolve(name) else { return }
            holding(k.shift && !mods.contains("shift") ? mods + ["shift"] : mods) {
                key(k.code, down: true)
                key(k.code, down: false)
            }
        case "text":
            if let text = m.text { type(text) }
        default:
            break
        }
    }

    func releaseAll() {
        for b in heldButtons { button(b, down: false, count: 1) }
        releaseMods()
    }

    static func mark(_ mods: [String], _ buttons: Set<String>, at path: String) {
        if mods.isEmpty, buttons.isEmpty { unlink(path); return }
        let data = try? JSONEncoder().encode(["mods": mods, "buttons": buttons.sorted()])
        FileManager.default.createFile(atPath: path, contents: data, attributes: [.posixPermissions: 0o600])
    }

    /// Lets go of what a run that was killed left held. Only ever releases, whatever the file says.
    static func releaseLeftovers(marker path: String, sink: EventSink = SystemSink(), trusted: Bool = AXIsProcessTrusted()) {
        guard trusted, let data = FileManager.default.contents(atPath: path), data.count < 1024,
              let held = try? JSONDecoder().decode([String: [String]].self, from: data) else { return }
        unlink(path)
        let injector = Injector(bounds: .zero, sink: sink)
        injector.point = CGEvent(source: nil)?.location ?? .zero
        injector.heldMods = ScreenKeys.modifiers.filter { held["mods"]?.contains($0) == true }
        injector.heldButtons = Set(held["buttons"] ?? []).intersection(["left", "right"])
        injector.releaseAll()
    }

    private func at(_ m: ScreenMessage) -> CGPoint? {
        guard let x = m.x, let y = m.y else { return nil }
        return globalPoint(x: x, y: y, in: bounds)
    }

    private func holding(_ mods: [String], _ action: () -> Void) {
        let added = press(mods)
        action()
        for name in added.reversed() { releaseMod(name) }
    }

    @discardableResult
    private func press(_ mods: [String]) -> [String] {
        var added: [String] = []
        for name in ScreenKeys.modifiers where mods.contains(name) && !heldMods.contains(name) {
            guard let code = ScreenKeys.modifierCodes[name] else { continue }
            heldMods.append(name)
            added.append(name)
            key(code, down: true, modifier: true)
        }
        return added
    }

    private func releaseMod(_ name: String) {
        guard let i = heldMods.firstIndex(of: name), let code = ScreenKeys.modifierCodes[name] else { return }
        heldMods.remove(at: i)
        key(code, down: false, modifier: true)
    }

    private func releaseMods() { for name in heldMods.reversed() { releaseMod(name) } }

    private var flags: CGEventFlags {
        var f: CGEventFlags = []
        if heldMods.contains("cmd") { f.insert(.maskCommand) }
        if heldMods.contains("shift") { f.insert(.maskShift) }
        if heldMods.contains("alt") { f.insert(.maskAlternate) }
        if heldMods.contains("ctrl") { f.insert(.maskControl) }
        return f
    }

    private func key(_ code: UInt16, down: Bool, modifier: Bool = false) {
        guard let e = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down) else { return }
        if modifier { e.type = .flagsChanged }
        var f = flags
        if (123...126).contains(code) { f.formUnion([.maskNumericPad, .maskSecondaryFn]) } // as a real arrow key does
        e.flags = f
        sink.post(e)
    }

    private func type(_ text: String) {
        for units in ScreenPaste.chunks(text) {
            for down in [true, false] {
                guard let e = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down) else { continue }
                e.flags = []
                units.withUnsafeBufferPointer { e.keyboardSetUnicodeString(stringLength: $0.count, unicodeString: $0.baseAddress) }
                sink.post(e)
            }
        }
    }

    private func move(to p: CGPoint) {
        point = p
        let type: CGEventType = heldButtons.contains("left") ? .leftMouseDragged : heldButtons.contains("right") ? .rightMouseDragged : .mouseMoved
        let button: CGMouseButton = heldButtons.contains("right") ? .right : .left
        guard let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: p, mouseButton: button) else { return }
        e.flags = flags
        sink.post(e)
    }

    private func button(_ name: String, down: Bool, count: Int) {
        if down { heldButtons.insert(name) } else if heldButtons.remove(name) == nil { return }
        let right = name == "right"
        let type: CGEventType = right ? (down ? .rightMouseDown : .rightMouseUp) : (down ? .leftMouseDown : .leftMouseUp)
        guard let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: right ? .right : .left) else { return }
        e.setIntegerValueField(.mouseEventClickState, value: Int64(min(3, max(1, count))))
        e.flags = flags
        sink.post(e)
    }

    // Positive values move the content with the finger.
    private func scroll(dx: CGFloat, dy: CGFloat) {
        guard let e = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2,
                              wheel1: Int32(dy.rounded()), wheel2: Int32(dx.rounded()), wheel3: 0) else { return }
        e.flags = flags
        e.location = point
        sink.post(e)
    }
}

/// Puts text on the clipboard for one ⌘V, marked concealed and transient so clipboard managers leave
/// it alone. The returned closure puts back everything that was there, in every type it had.
func pasteThroughClipboard(_ text: String, board: NSPasteboard = .general, then press: () -> Void) -> () -> Void {
    let before: [[(NSPasteboard.PasteboardType, Data)]] = (board.pasteboardItems ?? []).map { item in
        item.types.compactMap { type in item.data(forType: type).map { (type, $0) } }
    }
    board.clearContents()
    let ours = NSPasteboardItem()
    ours.setString(text, forType: .string)
    ours.setData(Data(), forType: .init("org.nspasteboard.ConcealedType"))
    ours.setData(Data(), forType: .init("org.nspasteboard.TransientType"))
    board.writeObjects([ours])
    let count = board.changeCount
    press()
    return {
        guard board.changeCount == count else { return } // someone copied something since
        board.clearContents()
        board.writeObjects(before.map { types in
            let item = NSPasteboardItem()
            for (type, data) in types { item.setData(data, forType: type) }
            return item
        })
    }
}

/// Where the text cursor is, as a screen point, if the app in front will say. Reads a position only.
func caretPoint() -> CGPoint? {
    let system = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(system, 0.1)
    var focused: CFTypeRef?
    guard AXUIElementCopyAttributeValue(system, kAXFocusedUIElementAttribute as CFString, &focused) == .success,
          let element = focused, CFGetTypeID(element) == AXUIElementGetTypeID() else { return nil }
    let target = element as! AXUIElement
    var range: CFTypeRef?
    var box: CFTypeRef?
    var rect = CGRect.zero
    guard AXUIElementCopyAttributeValue(target, kAXSelectedTextRangeAttribute as CFString, &range) == .success, let range,
          AXUIElementCopyParameterizedAttributeValue(target, kAXBoundsForRangeParameterizedAttribute as CFString, range, &box) == .success,
          let box, CFGetTypeID(box) == AXValueGetTypeID(), AXValueGetValue(box as! AXValue, .cgRect, &rect),
          rect.height > 0 else { return nil }
    return CGPoint(x: rect.minX, y: rect.midY)
}
