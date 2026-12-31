// "Crew Screen.app": started by the gateway for one session and gone when it ends.
// Opened by hand, it is the settings window where the iPhone is added.
import AppKit

/// Set while a session runs: closing the settings window must not end the session.
@MainActor
final class SessionDelegate: NSObject, NSApplicationDelegate {
    private let setup: SetupWindow
    init(setup: SetupWindow) { self.setup = setup }
    // Opening the app by hand during a session shows the settings.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        setup.show()
        return false
    }
}

@main
@MainActor
enum CrewScreenApp {
    private static var host: Host?
    private static var setup: SetupWindow?
    private static var delegate: SessionDelegate?
    private static var signals: [DispatchSourceSignal] = []

    static func main() {
        // A changed or unsigned copy does nothing at all.
        guard signatureVerifies() else { exit(78) }
        let args = CommandLine.arguments
        if args.contains("--check-signature") { exit(0) }

        signal(SIGPIPE, SIG_IGN)
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let dir = NSHomeDirectory() + "/.config/crew"
        let vault = KeychainVault()
        // If the last run was killed mid-drag, let go now.
        Injector.releaseLeftovers(marker: dir + "/screen-held.json")
        let window = SetupWindow(vault: vault, dir: dir)
        setup = window

        guard let i = args.firstIndex(of: "--nonce"), i + 1 < args.count else {
            window.show()
            app.run()
            return
        }
        guard let link = GatewayLink(path: dir + "/screen.sock") else { exit(1) }
        let host = Host(link: link, gate: HostGate(vault: vault), heldMarker: dir + "/screen-held.json")
        self.host = host
        delegate = SessionDelegate(setup: window)
        app.delegate = delegate
        // Being killed politely must still let go of held keys and buttons.
        for number in [SIGTERM, SIGINT, SIGHUP] {
            signal(number, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
            source.setEventHandler { MainActor.assumeIsolated { self.host?.quit() } }
            source.resume()
            signals.append(source)
        }
        host.run(nonce: args[i + 1])
        app.run()
    }
}
