// The Windows PC on the iPhone, full screen. Tap = click, long press = right click (hold and move
// to drag), one finger moves the picture, two fingers scroll, pinch zooms. Nothing typed is kept.
import SwiftUI
import UIKit

extension PCScreen: ScreenTyping {}

struct CleanPC: View {
    let machine: String
    @State private var pc = PCScreen(keys: .device(UIDevice.current.model))
    @State private var keyboard = false
    @State private var tooLong = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        VStack(spacing: 0) {
            top
            ZStack {
                PCSurface(pc: pc, picture: pc.picture, keyboard: $keyboard)
                status
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            if pc.phase == .live, pc.allowed { bottom }
        }
        .background(Color.black.ignoresSafeArea())
        // Covers everything before iOS takes its picture for the app switcher.
        .overlay { if scenePhase != .active, pc.phase == .live { Color.black.ignoresSafeArea() } }
        .preferredColorScheme(.dark)
        .persistentSystemOverlays(.hidden)
        .onAppear { open() }
        .onDisappear {
            pc.end()
            UIApplication.shared.isIdleTimerDisabled = false
        }
        .onChange(of: pc.phase) { _, now in
            UIApplication.shared.isIdleTimerDisabled = now == .live
            if now != .live { keyboard = false }
        }
        .onChange(of: pc.canType) { _, on in if !on { keyboard = false } }
        .onChange(of: scenePhase) { _, now in
            if now == .background {
                pc.end()
                dismiss()
            }
        }
        .alert("That is too long to paste.", isPresented: $tooLong) { Button("OK") {} }
    }

    private func open() {
        guard let pairing = CrewStore.shared.client?.pairing else { return }
        let size = UIScreen.main.nativeBounds.size
        pc.start(machine: machine, pairing: pairing, maxSide: Int(max(size.width, size.height)))
    }

    private var top: some View {
        HStack(spacing: 10) {
            Text(machine).font(Clean.title(.subheadline)).lineLimit(1)
            Spacer(minLength: 0)
            if pc.phase == .live {
                if pc.displays.count > 1 {
                    Menu {
                        ForEach(pc.displays, id: \.id) { display in
                            Button("Monitor \(display.id + 1)\(display.main ? ", main" : "")") { pc.show(display: display.id) }
                        }
                    } label: {
                        Image(systemName: "display.2").cleanTarget()
                    }
                    .accessibilityLabel("Choose monitor")
                }
                if pc.allowed {
                    Button(pc.controlling ? "Control" : "View") { pc.setControl(!pc.controlling) }
                        .buttonStyle(CleanButtonStyle(tint: Dial.ink))
                        .accessibilityHint("Switches between looking and controlling")
                } else {
                    Text("View only").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                }
            }
            Button("Stop") { pc.end(); dismiss() }
                .buttonStyle(CleanButtonStyle(tint: Dial.red))
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
    }

    @ViewBuilder private var status: some View {
        switch pc.phase {
        case .idle: words("Not paired with your Mac.")
        case .connecting: words("Connecting…")
        case .live: EmptyView()
        case .compare(let code):
            VStack(spacing: 16) {
                words("Does your PC show this code? Install Crew printed it there.")
                Text(code).font(.system(.title, design: .monospaced, weight: .semibold))
                    .minimumScaleFactor(0.6).lineLimit(1)
                Button("Yes, same code") { pc.confirm(true) }.buttonStyle(CleanButtonStyle(primary: true))
                Button("No") { pc.confirm(false) }.buttonStyle(CleanButtonStyle(tint: Dial.red))
            }
            .padding(24)
        case .ended(let why):
            VStack(spacing: 16) {
                words(why)
                Button("Open again") { open() }.buttonStyle(CleanButtonStyle(primary: true))
                if let code = pc.ownCode { words("This device's code: \(code)") }
            }
            .padding(24)
        }
    }

    private func words(_ text: String) -> some View {
        Text(text).foregroundStyle(Clean.dim).multilineTextAlignment(.center)
    }

    private var bottom: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                if pc.control, !pc.focused {
                    Text("Tap in the picture, then you can type.").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                } else if pc.control {
                    chip(keyboard ? "Hide keys" : "Keyboard", on: keyboard) { keyboard.toggle() }
                    chip("Paste text") {
                        if let text = UIPasteboard.general.string, !pc.paste(text) { tooLong = true }
                    }
                    chip("Esc") { pc.key("esc") }
                    chip("Tab") { pc.key("tab") }
                    chip("Enter") { pc.key("return") }
                    chip("←", "Left") { pc.key("left") }
                    chip("↑", "Up") { pc.key("up") }
                    chip("↓", "Down") { pc.key("down") }
                    chip("→", "Right") { pc.key("right") }
                    chip("Win", "Windows key") { pc.key("win") }
                    modifier("Ctrl", "ctrl")
                    modifier("Alt", "alt")
                    modifier("Shift", "shift")
                } else if !pc.controlling {
                    Text("Tap View above to take control.").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                }
            }
            .padding(.horizontal, 10)
        }
        .frame(minHeight: 52)
    }

    private func modifier(_ title: String, _ name: String) -> some View {
        chip(title, on: pc.mods.contains(name)) {
            if pc.mods.remove(name) == nil { pc.mods.insert(name) }
        }
    }

    private func chip(_ title: String, _ label: String? = nil, on: Bool = false, action: @escaping () -> Void) -> some View {
        Button(title) {
            pc.touched()
            action()
        }
        .buttonStyle(CleanButtonStyle(tint: Dial.ink))
        .accessibilityLabel(label ?? title)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// This device's own code, to compare at the PC when setting it up.
struct PCCodeLine: View {
    @State private var code: String?
    var body: some View {
        Text(code.map { "This device's screen code: \($0)" } ?? "")
            .font(Dial.text(.footnote)).foregroundStyle(Clean.dim).textSelection(.enabled)
            .task { code = PCScreen(keys: .device(UIDevice.current.model)).ownCode }
    }
}

private struct PCSurface: UIViewRepresentable {
    let pc: PCScreen
    var picture: CGImage?
    @Binding var keyboard: Bool

    func makeUIView(context: Context) -> PCSurfaceView {
        let view = PCSurfaceView(pc: pc)
        view.keys.onHide = { keyboard = false }
        return view
    }

    func updateUIView(_ view: PCSurfaceView, context: Context) {
        view.show(picture)
        if keyboard, !view.keys.isFirstResponder { view.keys.becomeFirstResponder() }
        if !keyboard, view.keys.isFirstResponder { _ = view.keys.resignFirstResponder() }
    }

    static func dismantleUIView(_ view: PCSurfaceView, coordinator: ()) { view.tearDown() }
}

private final class PCSurfaceView: UIView, UIGestureRecognizerDelegate {
    let keys: ScreenKeyboardView
    private let pc: PCScreen
    private let image = CALayer()
    private var viewport = ScreenViewport()
    private var held = CGPoint.zero
    private var dragging = false
    private var anchor = CGPoint(x: 0.5, y: 0.5)
    private var lastTap: (time: TimeInterval, point: CGPoint, count: Int) = (0, .zero, 0)
    private var observers: [NSObjectProtocol] = []

    init(pc: PCScreen) {
        self.pc = pc
        keys = ScreenKeyboardView(session: pc)
        super.init(frame: .zero)
        clipsToBounds = true
        layer.addSublayer(image)
        addSubview(keys)
        addGestures()
        // Drop the picture before iOS photographs the app for the switcher, and put it back after.
        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.image.contents = nil }
            },
            center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.image.contents = self?.pc.picture }
            },
        ]
    }

    required init?(coder: NSCoder) { fatalError() }

    func tearDown() {
        observers.forEach(NotificationCenter.default.removeObserver)
        image.contents = nil
    }

    func show(_ picture: CGImage?) {
        let size = picture.map { CGSize(width: $0.width, height: $0.height) } ?? viewport.content
        if size != viewport.content {
            viewport.reset()
            viewport.resize(view: bounds.size, content: size)
        }
        place(picture: picture, replace: true)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        viewport.resize(view: bounds.size, content: viewport.content)
        place(picture: nil, replace: false)
    }

    private func place(picture: CGImage?, replace: Bool) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        if replace { image.contents = picture }
        image.frame = viewport.rect
        CATransaction.commit()
    }

    private func addGestures() {
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped))
        let hold = UILongPressGestureRecognizer(target: self, action: #selector(pressed))
        hold.minimumPressDuration = 0.45
        let one = UIPanGestureRecognizer(target: self, action: #selector(onePan))
        one.maximumNumberOfTouches = 1
        let two = UIPanGestureRecognizer(target: self, action: #selector(twoPan))
        two.minimumNumberOfTouches = 2
        two.maximumNumberOfTouches = 2
        let pinch = UIPinchGestureRecognizer(target: self, action: #selector(pinched))
        for g in [tap, hold, one, two, pinch] as [UIGestureRecognizer] {
            g.delegate = self
            addGestureRecognizer(g)
        }
    }

    func gestureRecognizer(_ a: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith b: UIGestureRecognizer) -> Bool {
        let two: (UIGestureRecognizer) -> Bool = { $0 is UIPinchGestureRecognizer || ($0 as? UIPanGestureRecognizer)?.minimumNumberOfTouches == 2 }
        return two(a) && two(b)
    }

    @objc private func tapped(_ g: UITapGestureRecognizer) {
        pc.touched()
        let at = g.location(in: self)
        guard pc.control, var p = viewport.normalized(at) else { return }
        let now = ProcessInfo.processInfo.systemUptime
        let again = now - lastTap.time < 0.4 && hypot(at.x - lastTap.point.x, at.y - lastTap.point.y) < 36
        // The second tap lands exactly on the first, so Windows sees a double click.
        if again, let first = viewport.normalized(lastTap.point) { p = first }
        lastTap = (now, again ? lastTap.point : at, again ? min(3, lastTap.count + 1) : 1)
        pc.pointer("click", at: p)
    }

    @objc private func pressed(_ g: UILongPressGestureRecognizer) {
        pc.touched()
        guard pc.control else { return }
        let at = g.location(in: self)
        switch g.state {
        case .began:
            held = at
            dragging = false
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        case .changed:
            if !dragging, hypot(at.x - held.x, at.y - held.y) > 10, let from = viewport.normalized(held) {
                dragging = true
                pc.pointer("down", at: from)
            }
            if dragging, let p = viewport.normalized(at, clamp: true) { pc.move(to: p) }
        case .ended:
            if dragging, let p = viewport.normalized(at, clamp: true) { pc.pointer("up", at: p) }
            else if let p = viewport.normalized(held) { pc.pointer("click", at: p, right: true) }
            dragging = false
        case .cancelled, .failed:
            pc.release()
            dragging = false
        default:
            break
        }
    }

    private func take(_ g: UIPanGestureRecognizer) -> CGSize {
        let t = g.translation(in: self)
        g.setTranslation(.zero, in: self)
        return CGSize(width: t.x, height: t.y)
    }

    @objc private func onePan(_ g: UIPanGestureRecognizer) {
        pc.touched()
        viewport.pan(by: take(g))
        place(picture: nil, replace: false)
    }

    @objc private func twoPan(_ g: UIPanGestureRecognizer) {
        pc.touched()
        if g.state == .began { anchor = viewport.normalized(g.location(in: self), clamp: true) ?? anchor }
        let d = take(g), r = viewport.rect
        guard r.width > 0, r.height > 0 else { return }
        if pc.control { pc.scroll(at: anchor, by: CGSize(width: d.width / r.width, height: d.height / r.height)) }
        else {
            viewport.pan(by: d)
            place(picture: nil, replace: false)
        }
    }

    @objc private func pinched(_ g: UIPinchGestureRecognizer) {
        pc.touched()
        viewport.zoom(by: g.scale, around: g.location(in: self))
        g.scale = 1
        place(picture: nil, replace: false)
    }
}
