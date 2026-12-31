import ActivityKit
import Foundation

/// Starts, updates and ends the Live Activity while the app is running.
@MainActor enum LiveActivity {
    private static var tokenTask: Task<Void, Never>?

    static func sync(_ state: CrewState, mac: String) {
        ActivityCommand.save(state)
        let content = ActivityContent(state: CrewActivityAttributes.ContentState(state),
                                      staleDate: .now.addingTimeInterval(600))
        let busy = state.working > 0 || state.waiting > 0
        let running = Activity<CrewActivityAttributes>.activities.filter {
            $0.activityState == .active || $0.activityState == .stale
        }
        if let activity = running.first {
            observeToken(activity)
            Task {
                if busy { await activity.update(content) }
                else { await activity.end(content, dismissalPolicy: .default) }
            }
        } else if busy && ActivityAuthorizationInfo().areActivitiesEnabled {
            let attributes = CrewActivityAttributes(mac: mac)
            // A push token needs the push entitlement; without it, start a local-only activity.
            let activity = (try? Activity.request(attributes: attributes, content: content, pushType: .token))
                ?? (try? Activity.request(attributes: attributes, content: content, pushType: nil))
            if let activity { observeToken(activity) }
        }
    }

    static func end() {
        tokenTask?.cancel()
        tokenTask = nil
        ActivityCommand.clear()
        for activity in Activity<CrewActivityAttributes>.activities {
            Task { await activity.end(nil, dismissalPolicy: .immediate) }
        }
    }

    private static var observed: String?
    private static func observeToken(_ activity: Activity<CrewActivityAttributes>) {
        guard observed != activity.id || tokenTask == nil else { return }
        observed = activity.id
        tokenTask?.cancel()
        tokenTask = Task {
            for await token in activity.pushTokenUpdates {
                try? await CrewStore.shared.client?.register(pushToken: token, kind: "activity")
            }
        }
    }
}
