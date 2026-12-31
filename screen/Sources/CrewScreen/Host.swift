// One screen session: waits for the phone to prove itself, then captures, passes input on, and quits.
import AppKit
import IOKit.pwr_mgt
import ScreenCaptureKit

@MainActor
final class Host {
    private let link: GatewayLink
    private let gate: HostGate
    private let capture: Capture
    private let injector = Injector(bounds: CGDisplayBounds(CGMainDisplayID()))
    private let pill = Pill()
    private var displays: [SCDisplay] = []
    private var displayID = CGMainDisplayID()
    private var maxSide = 1600
    private var gatewayHeard = Date()
    private var phoneHeard = Date()     // any sealed message, heartbeats included
    private var usedAt = Date()         // sealed input: what keeps the session from idling out
    private let launched = Date()
    private var locked = false
    private var lastPointer = CGPoint(x: -1, y: -1)
    private var caretPending = false
    private var timers: [Timer] = []
    private var assertion = IOPMAssertionID(0)
    private var restoreClipboard: (() -> Void)?
    private var quitting = false

    init(link: GatewayLink, gate: HostGate, heldMarker: String) {
        self.link = link
        self.gate = gate
        capture = Capture(link: link, gate: gate)
        injector.onHeld = { Injector.mark($0, $1, at: heldMarker) }
    }

    func run(nonce: String) {
        link.onMessage = { [weak self] m in MainActor.assumeIsolated { self?.fromGateway(m) } }
        link.onSealed = { [weak self] d in MainActor.assumeIsolated { self?.sealed(d) } }
        link.onClose = { [weak self] in MainActor.assumeIsolated { self?.quit() } }
        pill.onStop = { [weak self] in self?.quit(stopped: true) }
        capture.onStopped = { [weak self] in MainActor.assumeIsolated { self?.fail("capture", "The Mac stopped the screen capture.") } }
        link.start()
        link.send(ScreenMessage(t: "hello", nonce: nonce))
        every(0.5) { [weak self] in self?.watch() }
        every(2) { [weak self] in self?.check() }
        NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.screensChanged() }
        }
    }

    private func every(_ seconds: TimeInterval, _ work: @escaping @MainActor () -> Void) {
        let timer = Timer(timeInterval: seconds, repeats: true) { _ in MainActor.assumeIsolated { work() } }
        RunLoop.main.add(timer, forMode: .common)
        timers.append(timer)
    }

    /// Unsealed, from the gateway. It can set up, slow down and end a session, never type or see.
    private func fromGateway(_ m: ScreenMessage) {
        gatewayHeard = Date()
        do {
            switch m.t {
            case "start": maxSide = m.maxSide ?? 1600
            case "e1": link.send(try gate.hello(m))
            case "e3":
                try gate.finish(m)
                begin()
            case "end": quit()
            case "keyframe": capture.requestKeyframe()
            case "slow": capture.slow()
            case "viewonly": viewOnly()
            default: break
            }
        } catch let refusal as GateRefusal {
            fail(refusal.code, refusal.message)
        } catch {
            fail("handshake", "The secure connection to your iPhone failed.")
        }
    }

    /// From the phone, end to end. Anything that does not open cleanly ends the session.
    private func sealed(_ data: Data) {
        let message: ScreenMessage?
        do { message = try gate.open(data) } catch { return quit() }
        phoneHeard = Date()
        guard let m = message else { return }
        usedAt = Date()
        switch m.t {
        case "bye": quit()
        case "keyframe": capture.requestKeyframe()
        case "touch": break
        case "display": if let id = m.id, displays.contains(where: { $0.displayID == CGDirectDisplayID(id) }) { switchTo(CGDirectDisplayID(id)) }
        case "paste":
            guard gate.controlling, let text = m.text else { return }
            if ScreenPaste.shouldType(text) {
                injector.handle(ScreenMessage(t: "text", text: text))
            } else {
                restoreClipboard?()
                restoreClipboard = pasteThroughClipboard(text) { injector.handle(ScreenMessage(t: "key", key: "v", mods: ["cmd"])) }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in
                    self?.restoreClipboard?()
                    self?.restoreClipboard = nil
                }
            }
            followCaret()
        case "text", "key":
            injector.handle(m)
            followCaret()
        default:
            injector.handle(m)
        }
    }

    private func begin() {
        phoneHeard = Date()
        usedAt = Date()
        // Ask only, never prompt: granting these is the person's step.
        guard CGPreflightScreenCaptureAccess() else {
            return fail("screen-recording", "Crew Screen may not record the screen yet. On the Mac: System Settings, Privacy & Security, Screen & System Audio Recording, add Crew Screen.")
        }
        var controlling = gate.controlling
        if controlling, !AXIsProcessTrusted() {
            gate.dropControl()
            controlling = false
            say(ScreenMessage(t: "notice", code: "accessibility", message: "View only: add Crew Screen under System Settings, Privacy & Security, Accessibility."))
        }
        injector.allowed = controlling
        pill.show(controlling: controlling)
        wake()
        if controlling { every(0.1) { [weak self] in self?.sendPointer() } }
        Task { await startCapture() }
    }

    /// Sealed to the phone.
    private func say(_ message: ScreenMessage) {
        guard let body = try? JSONEncoder().encode(message) else { return }
        link.sendSealed(gate, flags: ScreenEnvelope.messageFlag, body: body)
    }

    private func startCapture() async {
        do {
            displays = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true).displays
            guard let display = displays.first(where: { $0.displayID == displayID }) ?? displays.first else {
                return fail("display", "No display to show. Is the Mac asleep?")
            }
            displayID = display.displayID
            injector.bounds = CGDisplayBounds(displayID)
            let mode = CGDisplayCopyDisplayMode(displayID)
            let pixels = CGSize(width: mode?.pixelWidth ?? display.width, height: mode?.pixelHeight ?? display.height)
            let size = captureSize(pixels: pixels, maxSide: maxSide)
            say(ScreenMessage(t: "ready", w: size.width, h: size.height, id: Int(displayID), control: gate.controlling,
                              displays: displays.map { .init(id: Int($0.displayID), w: $0.width, h: $0.height, main: $0.displayID == CGMainDisplayID()) }))
            try await capture.start(display: display, width: size.width, height: size.height)
        } catch {
            fail("capture", "Screen capture could not start on the Mac.")
        }
    }

    private func switchTo(_ id: CGDirectDisplayID) {
        guard id != displayID else { return }
        injector.releaseAll()
        displayID = id
        Task {
            await capture.stop()
            await startCapture()
        }
    }

    private func screensChanged() {
        guard gate.established, !quitting else { return }
        pill.refresh()
        injector.releaseAll()
        Task {
            await capture.stop()
            await startCapture()
        }
    }

    private func viewOnly() {
        gate.dropControl()
        injector.releaseAll()
        injector.allowed = false
        if gate.established { pill.show(controlling: false) }
    }

    /// Twice a second: nothing stays held, and nothing outlives the phone.
    private func watch() {
        let now = Date()
        if injector.holding, now.timeIntervalSince(phoneHeard) > 2 { injector.releaseAll() }
        if now.timeIntervalSince(gatewayHeard) > 20 { return quit() }
        guard gate.established else {
            if now.timeIntervalSince(launched) > 90 { quit() } // Face ID never came
            return
        }
        if now.timeIntervalSince(phoneHeard) > 20 || now.timeIntervalSince(usedAt) > 300 { quit() }
    }

    private func check() {
        guard gate.established else { return }
        switch gate.standing() {
        case .end: return quit()
        case .viewOnly: viewOnly()
        case .keep: break
        }
        pill.keepOnTop()
        let now = (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool ?? false
        if now != locked {
            locked = now
            say(ScreenMessage(t: "notice", code: now ? "locked" : "unlocked",
                              message: now ? "The Mac is locked. Some of it may be hidden." : "The Mac is unlocked."))
        }
    }

    private func normalized(_ p: CGPoint) -> CGPoint? {
        let b = injector.bounds
        guard b.contains(p), b.width > 0, b.height > 0 else { return nil }
        return CGPoint(x: (p.x - b.minX) / b.width, y: (p.y - b.minY) / b.height)
    }

    private func sendPointer() {
        guard gate.controlling, let p = CGEvent(source: nil)?.location, p != lastPointer, let n = normalized(p) else { return }
        lastPointer = p
        say(ScreenMessage(t: "pointer", x: n.x, y: n.y))
    }

    private func followCaret() {
        guard gate.controlling, !caretPending else { return }
        caretPending = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [weak self] in
            guard let self else { return }
            caretPending = false
            guard let p = caretPoint(), let n = normalized(p) else { return }
            say(ScreenMessage(t: "caret", x: n.x, y: n.y))
        }
    }

    /// Wakes a sleeping display and keeps it on for the length of the session.
    private func wake() {
        var activity = IOPMAssertionID(0)
        IOPMAssertionDeclareUserActivity("Crew screen session" as CFString, kIOPMUserActiveLocal, &activity)
        IOPMAssertionCreateWithName(kIOPMAssertionTypePreventUserIdleDisplaySleep as CFString,
                                    IOPMAssertionLevel(kIOPMAssertionLevelOn), "Crew screen session" as CFString, &assertion)
    }

    /// Words for the phone when there is no session to seal them with, or it is about to end.
    private func fail(_ code: String, _ message: String) {
        link.send(ScreenMessage(t: "error", code: code, message: message))
        quit()
    }

    func quit(stopped: Bool = false) {
        guard !quitting else { return }
        quitting = true
        injector.releaseAll()
        restoreClipboard?()
        timers.forEach { $0.invalidate() }
        if stopped {
            gate.block()
            link.send(ScreenMessage(t: "stopped"))
        }
        link.flush()
        exit(0) // capture and the power assertion end with the process
    }
}
