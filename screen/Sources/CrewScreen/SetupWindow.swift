// Opened by hand on the Mac: add the iPhone, choose what it may do, undo a Stop. Every change asks for
// Touch ID or the Mac password, because a program with Accessibility rights can click plain buttons.
import AppKit
import LocalAuthentication

@MainActor
final class SetupWindow: NSObject, NSWindowDelegate {
    private let vault: ScreenVault
    private let dir: String
    private var window: NSWindow?
    private let status = NSTextField(wrappingLabelWithString: "")
    private let code = NSTextField(labelWithString: "")
    private let buttons = NSStackView()
    private var enrolment: MacEnrolment?
    private var timer: Timer?
    private var watcher: Timer?
    private var noted: [String: Bool] = [:]
    private var deadline = Date.distantPast

    private var offerFile: String { dir + "/screen-enrol.json" }
    private var phoneFile: String { dir + "/screen-enrol-phone.json" }

    init(vault: ScreenVault, dir: String) {
        self.vault = vault
        self.dir = dir
    }

    func show() {
        if window == nil {
            status.font = .systemFont(ofSize: 13)
            status.preferredMaxLayoutWidth = 420
            code.font = .monospacedSystemFont(ofSize: 34, weight: .bold)
            buttons.orientation = .vertical
            buttons.alignment = .leading
            let stack = NSStackView(views: [status, code, buttons])
            stack.orientation = .vertical
            stack.alignment = .leading
            stack.spacing = 14
            stack.edgeInsets = NSEdgeInsets(top: 20, left: 20, bottom: 20, right: 20)
            let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 460, height: 420), styleMask: [.titled, .closable], backing: .buffered, defer: false)
            w.title = "Crew Screen"
            w.contentView = stack
            w.isReleasedWhenClosed = false
            w.delegate = self
            w.center()
            window = w
        }
        render()
        NSApp.activate(ignoringOtherApps: true)
        window?.makeKeyAndOrderFront(nil)
        // A step done in System Settings shows here without reopening.
        watcher?.invalidate()
        let t = Timer(timeInterval: 2, repeats: true) { _ in MainActor.assumeIsolated { self.look() } }
        RunLoop.main.add(t, forMode: .common)
        watcher = t
    }

    private func setup() -> [String: Bool] {
        ["capture": CGPreflightScreenCaptureAccess(), "accessibility": AXIsProcessTrusted(), "added": vault.load() != nil]
    }

    private func look() {
        guard enrolment == nil, setup() != noted else { return }
        render()
    }

    /// For Crew's own check marks: three yes or no, no key and no code.
    private func noteSetup() {
        noted = setup()
        guard let data = try? JSONSerialization.data(withJSONObject: noted) else { return }
        let file = dir + "/screen-setup.json", tmp = file + ".tmp"
        unlink(tmp)
        if FileManager.default.createFile(atPath: tmp, contents: data, attributes: [.posixPermissions: 0o600]) { _ = rename(tmp, file) }
    }

    func windowWillClose(_ notification: Notification) {
        watcher?.invalidate()
        watcher = nil
        cancelEnrolment()
        if NSApp.activationPolicy() == .accessory, !(NSApp.delegate is SessionDelegate) { NSApp.terminate(nil) }
    }

    private func render(_ problem: String? = nil) {
        buttons.arrangedSubviews.forEach { $0.removeFromSuperview() }
        func add(_ title: String, _ action: Selector) {
            buttons.addArrangedSubview(NSButton(title: title, target: self, action: action))
        }
        func mark(_ ok: Bool) -> String { ok ? "\u{2713}" : "\u{25CB}" }
        code.stringValue = ""
        noteSetup()
        if let enrolment {
            if let shown = enrolment.code {
                status.stringValue = "Press the matching button ONLY if your iPhone shows exactly this code. If it shows another code, or nothing, cancel."
                code.stringValue = shown
                add("Codes match: allow viewing only", #selector(confirmView))
                add("Codes match: allow viewing and control", #selector(confirmControl))
            } else {
                status.stringValue = "On your iPhone, open the Mac's screen in Crew and press \"add this iPhone\". Waiting…"
            }
            add("Cancel", #selector(cancelTapped))
            return
        }
        let record = vault.load()
        var lines = [
            "\(mark(CGPreflightScreenCaptureAccess())) 1. Allow it to see the screen: System Settings, Screen Recording, Crew Screen.",
            "\(mark(AXIsProcessTrusted())) 2. Allow it to click and type: Accessibility, Crew Screen.",
            "\(mark(record != nil)) 3. Add my iPhone and compare the two codes.",
            "",
        ]
        if let record {
            let what = ["off": "nothing (off)", "view": "view only", "control": "view and control"][record.mode] ?? "nothing"
            lines.append("One iPhone is added. It may: \(what).")
            if record.blockedUntil > Date().timeIntervalSince1970 { lines.append("Stopped: new sessions are blocked for a few minutes.") }
        } else {
            lines.append("No iPhone is added.")
        }
        if let problem { lines += ["", problem] }
        status.stringValue = lines.joined(separator: "\n")
        add(record == nil ? "Add my iPhone" : "Replace the iPhone", #selector(startEnrolment))
        guard let record else { return }
        if record.blockedUntil > Date().timeIntervalSince1970 { add("Allow again now", #selector(unblock)) }
        add("Allow viewing only", #selector(allowView))
        add("Allow viewing and control", #selector(allowControl))
        add("Turn screen off", #selector(turnOff))
        add("Remove the iPhone", #selector(removePhone))
    }

    private func authenticated(_ reason: String, then work: @escaping @MainActor () -> Void) {
        let context = LAContext()
        context.touchIDAuthenticationAllowableReuseDuration = 0
        context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, _ in
            DispatchQueue.main.async {
                MainActor.assumeIsolated { ok ? work() : self.render("Not confirmed. Nothing changed.") }
            }
        }
    }

    /// The gateway's own switch (gateway/screen-allow.mjs) follows what was just confirmed with Touch ID. Only
    /// ever called from inside `authenticated`, so nothing but the owner turns the screen on.
    private func tellGateway(_ mode: String) -> Bool {
        let file = dir + "/screen.json", tmp = file + ".tmp"
        let on = mode == "view" || mode == "control"
        guard let data = try? JSONSerialization.data(withJSONObject: ["view": on, "control": mode == "control"]) else { return false }
        unlink(tmp)
        return FileManager.default.createFile(atPath: tmp, contents: data, attributes: [.posixPermissions: 0o600]) && rename(tmp, file) == 0
    }

    private func change(_ reason: String, _ edit: @escaping (inout ScreenRecord) -> Void) {
        authenticated(reason) { [self] in
            guard var record = vault.load() else { return render("No iPhone is added.") }
            edit(&record)
            guard vault.save(record) else { return render("Could not save to the Keychain.") }
            render(tellGateway(record.mode) ? nil : "Could not write in ~/.config/crew.")
        }
    }

    @objc private func allowView() { change("let your iPhone view this Mac") { $0.mode = "view" } }
    @objc private func allowControl() { change("let your iPhone view and control this Mac") { $0.mode = "control" } }
    @objc private func turnOff() { change("turn Crew Screen off") { $0.mode = "off" } }
    @objc private func unblock() { change("allow Crew Screen sessions again") { $0.blockedUntil = 0 } }
    @objc private func removePhone() {
        authenticated("remove the iPhone from Crew Screen") { [self] in
            let gone = vault.delete()
            _ = tellGateway("off")
            render(gone ? nil : "Could not remove it.")
        }
    }

    @objc private func startEnrolment() {
        cancelEnrolment()
        let new = MacEnrolment()
        deadline = Date().addingTimeInterval(180)
        enrolment = new
        unlink(phoneFile)
        guard write(["commit": new.commit.base64EncodedString()]) else {
            enrolment = nil
            return render("Could not write in ~/.config/crew. Start the gateway once first.")
        }
        let t = Timer(timeInterval: 1, repeats: true) { _ in MainActor.assumeIsolated { self.poll() } }
        RunLoop.main.add(t, forMode: .common)
        timer = t
        render()
    }

    private func poll() {
        guard enrolment != nil else { return }
        if Date() > deadline {
            cancelEnrolment()
            return render("Timed out.")
        }
        guard enrolment?.code == nil, let data = FileManager.default.contents(atPath: phoneFile), data.count < 4096,
              let m = try? JSONDecoder().decode([String: String].self, from: data) else { return }
        do {
            let reveal = try enrolment!.receive(pub: m["pub"], nonce: m["nonce"])
            guard write(["commit": enrolment!.commit.base64EncodedString(), "pub": reveal.pub.base64EncodedString(),
                         "nonce": reveal.nonce.base64EncodedString()]) else { throw ScreenSealError("write") }
            render()
            NSApp.activate(ignoringOtherApps: true)
        } catch {
            cancelEnrolment()
            render("That request was not usable. Try again.")
        }
    }

    private func write(_ values: [String: String]) -> Bool {
        var all: [String: Any] = values
        all["expires"] = Int(deadline.timeIntervalSince1970 * 1000)
        guard let data = try? JSONSerialization.data(withJSONObject: all) else { return false }
        let tmp = offerFile + ".tmp"
        unlink(tmp)
        return FileManager.default.createFile(atPath: tmp, contents: data, attributes: [.posixPermissions: 0o600])
            && rename(tmp, offerFile) == 0
    }

    private func finishEnrolment(_ mode: String) {
        guard let current = enrolment, let shown = current.code, let record = current.record(mode: mode) else { return }
        authenticated("add the iPhone showing code \(shown), allowed to \(mode == "control" ? "view and control" : "view")") { [self] in
            guard enrolment?.code == shown else { return render("That request is gone. Nothing changed.") }
            let saved = vault.save(record)
            cancelEnrolment()
            guard saved else { return render("Could not save to the Keychain.") }
            render(tellGateway(record.mode) ? nil : "Could not write in ~/.config/crew.")
        }
    }

    @objc private func confirmView() { finishEnrolment("view") }
    @objc private func confirmControl() { finishEnrolment("control") }
    @objc private func cancelTapped() { cancelEnrolment(); render() }

    private func cancelEnrolment() {
        timer?.invalidate()
        timer = nil
        enrolment = nil
        unlink(offerFile)
        unlink(phoneFile)
    }
}
