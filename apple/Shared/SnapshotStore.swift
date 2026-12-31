import Foundation

/// Last known state, shared with widgets through the App Group. Never holds chat text, approval detail,
/// or what an agent wrote when asking for your hands.
enum SnapshotStore {
    private static let key = "snapshot"
    private static var defaults: UserDefaults {
        (Bundle.main.object(forInfoDictionaryKey: "CrewGroup") as? String).flatMap(UserDefaults.init(suiteName:)) ?? .standard
    }

    static func load() -> CrewState? {
        defaults.data(forKey: key).flatMap { try? JSONDecoder().decode(CrewState.self, from: $0) }
    }

    static func save(_ s: CrewState) {
        var safe = s
        safe.approvals = s.approvals.map {
            var a = $0
            a.detail = ""
            a.note = nil
            a.questions = nil
            return a
        }
        safe.hands = s.hands?.map {
            var h = $0
            h.reason = "" // the agent's words
            h.url = nil
            h.app = nil
            return h
        }
        guard let data = try? JSONEncoder().encode(safe) else { return }
        defaults.set(data, forKey: key)
    }
}
