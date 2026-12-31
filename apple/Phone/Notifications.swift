import UIKit
import UserNotifications

/// The "APPROVAL" category and push registration. Payload: {aps, approval?, agent?}.
/// Question approvals have no category, so tapping one just opens the app on the question.
enum Notifications {
    static let category = "APPROVAL"

    static func configure() {
        // No Allow: the push doesn't carry the command, and nothing unseen is approved. A tap opens the request.
        let deny = UNNotificationAction(identifier: "DENY", title: "Deny", options: [.destructive])
        UNUserNotificationCenter.current().setNotificationCategories([
            UNNotificationCategory(identifier: category, actions: [deny], intentIdentifiers: []),
        ])
    }

    @MainActor static func enable() async {
        let granted = (try? await UNUserNotificationCenter.current()
            .requestAuthorization(options: [.alert, .sound, .badge])) ?? false
        if granted { UIApplication.shared.registerForRemoteNotifications() }
    }

    static func say(_ text: String) async {
        let content = UNMutableNotificationContent()
        content.title = "Crew"
        content.body = text
        try? await UNUserNotificationCenter.current()
            .add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        Notifications.configure()
        // After the first frame: handing the pairing to the watch reads the Keychain.
        Task { @MainActor in PhoneLink.shared.activate() }
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
        Task { try? await CrewStore.shared.client?.register(pushToken: token, kind: "phone") }
    }

    // Fails until the push entitlement and APNs are set up. The app works without it.
    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {}

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            willPresent notification: UNNotification) async
        -> UNNotificationPresentationOptions { [.banner, .sound] }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            didReceive response: UNNotificationResponse) async {
        let info = response.notification.request.content.userInfo
        let agent = info["agent"] as? String
        guard let id = info["approval"] as? String else {
            if let agent, response.actionIdentifier == UNNotificationDefaultActionIdentifier {
                await MainActor.run { AppModel.shared.agentToShow = agent }
            }
            return
        }
        switch response.actionIdentifier {
        // An Allow left on an old notification only opens the request.
        case "ALLOW":
            await MainActor.run { AppModel.shared.approvalToShow = id }
        case "DENY":
            do {
                try await RemoteAnswer.run(id, allow: false)
            } catch {
                await Notifications.say("Not answered. \(error.localizedDescription)")
            }
        case UNNotificationDefaultActionIdentifier:
            await MainActor.run { AppModel.shared.approvalToShow = id }
        default:
            break
        }
    }
}
