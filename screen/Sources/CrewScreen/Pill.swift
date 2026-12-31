// The always-on-top pill: the person at the Mac can always see the session and end it.
import AppKit

private final class FirstClickButton: NSButton {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

@MainActor
final class Pill: NSObject {
    private var panels: [NSPanel] = []
    private var controlling = false
    var onStop: () -> Void = {}

    func show(controlling: Bool) {
        self.controlling = controlling
        panels.forEach { $0.orderOut(nil) }
        panels = NSScreen.screens.map(panel)
    }

    func refresh() { show(controlling: controlling) }
    func keepOnTop() { panels.forEach { $0.orderFrontRegardless() } }

    private func panel(on screen: NSScreen) -> NSPanel {
        let label = NSTextField(labelWithString: controlling ? "● Crew is controlling" : "● Crew is viewing")
        label.font = .monospacedSystemFont(ofSize: 13, weight: .semibold)
        label.textColor = NSColor(red: 0xD9 / 255, green: 0x77 / 255, blue: 0x57 / 255, alpha: 1)
        let stop = FirstClickButton(title: "Stop", target: self, action: #selector(stopped))
        stop.bezelStyle = .rounded
        let stack = NSStackView(views: [label, stop])
        stack.edgeInsets = NSEdgeInsets(top: 6, left: 14, bottom: 6, right: 8)
        stack.spacing = 12
        stack.wantsLayer = true
        stack.layer?.backgroundColor = NSColor.black.cgColor
        stack.layer?.cornerRadius = 16
        stack.layer?.borderWidth = 1
        stack.layer?.borderColor = label.textColor?.cgColor
        stack.appearance = NSAppearance(named: .darkAqua)

        let size = stack.fittingSize
        let area = screen.visibleFrame
        let p = NSPanel(contentRect: NSRect(x: area.midX - size.width / 2, y: area.maxY - size.height - 4, width: size.width, height: size.height),
                        styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        p.level = .screenSaver
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        p.isOpaque = false
        p.backgroundColor = .clear
        p.hidesOnDeactivate = false
        p.isMovableByWindowBackground = true // drag it out of the way
        p.contentView = stack
        p.orderFrontRegardless()
        return p
    }

    @objc private func stopped() { onStop() }
}
