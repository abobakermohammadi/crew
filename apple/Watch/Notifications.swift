import UserNotifications
import WatchKit

/// Deny straight from a notification; allowing needs the request on screen. Everything also works without push while the app is open.
enum Notifications {
    static let category = "APPROVAL"

    static func setUp() {
        // No Allow: the push doesn't carry the command, and nothing unseen is approved. A tap opens the request.
        let deny = UNNotificationAction(identifier: "DENY", title: "Deny", options: [])
        UNUserNotificationCenter.current().setNotificationCategories([
            UNNotificationCategory(identifier: category, actions: [deny], intentIdentifiers: []),
        ])
    }

    /// Asks once, after pairing; later calls only refresh the push token.
    @MainActor static func register() {
        guard CrewStore.shared.client != nil else { return }
        Task {
            guard (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])) == true else { return }
            WKApplication.shared().registerForRemoteNotifications()
        }
    }

    /// The push carries `approval` and/or `agent`. Question approvals have no category, so a tap just opens them.
    @MainActor static func handle(action: String, approval: String?, agent: String?) async {
        guard let id = approval else {
            if let agent { Router.shared.path = [.chat(agent)] }
            return
        }
        let store = CrewStore.shared
        do {
            guard let client = store.client else { throw CrewError(message: "Not paired.") }
            switch action {
            case "DENY":
                let current = try await client.state(since: nil, wait: 0)
                guard let approval = current.approvals.first(where: { $0.id == id }) else {
                    throw CrewError(message: "Already answered or gone.")
                }
                try await store.answer(approval, allow: false, answers: nil)
                WKInterfaceDevice.current().play(.success)
            default:
                Router.shared.path = [.approval(id)]
            }
        } catch {
            WKInterfaceDevice.current().play(.failure)
            let content = UNMutableNotificationContent()
            content.title = "Not sent"
            content.body = error.localizedDescription
            try? await UNUserNotificationCenter.current()
                .add(UNNotificationRequest(identifier: "crew.failed", content: content, trigger: nil))
        }
    }
}

final class AppDelegate: NSObject, WKApplicationDelegate, UNUserNotificationCenterDelegate {
    func applicationDidFinishLaunching() {
        UNUserNotificationCenter.current().delegate = self
        Notifications.setUp()
        PhoneLink.shared.activate()
    }

    func didRegisterForRemoteNotifications(withDeviceToken deviceToken: Data) {
        Task { try? await CrewStore.shared.client?.register(pushToken: deviceToken, kind: "watch") }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let info = response.notification.request.content.userInfo
        await Notifications.handle(action: response.actionIdentifier,
                                   approval: info["approval"] as? String, agent: info["agent"] as? String)
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .sound]
    }
}
