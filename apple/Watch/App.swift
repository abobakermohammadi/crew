import SwiftUI
import WatchKit

@main struct CrewWatchApp: App {
    @WKApplicationDelegateAdaptor private var delegate: AppDelegate
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            RootView()
        }
        .onChange(of: phase, initial: true) {
            switch phase {
            case .active:
                #if DEBUG
                // Screenshots run on sample data: no connection, no pairing.
                if CleanDemo.on { return CleanDemo.start() }
                #endif
                CrewStore.shared.start()
                PhoneLink.shared.activate()
                Notifications.register()
            case .background:
                CrewStore.shared.stop()
                // Next time it opens on what needs you again.
                Router.shared.wantsTop = true
            default:
                break
            }
        }
    }
}
