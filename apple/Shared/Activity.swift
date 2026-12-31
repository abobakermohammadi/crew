// Shared by the iPhone app and its widget extension: the Live Activity data, its
// Allow / Deny intents and the pixel night sky.
#if os(iOS)
import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

/// The gateway builds Live Activity pushes to match these two types, so keep them small and stable.
/// No command text goes in here: it stays on the phone, in `ActivityCommand`.
///
/// attributes-type: "CrewActivityAttributes", attributes: {"mac": "MacBook"}
/// content-state:
/// {
///   "working": 2,                  // Int, agents working
///   "waiting": 1,                  // Int, agents blocked on you ("done" does not count)
///   "pending": {                   // newest approval; leave the key out when there is none
///     "id": "p1",
///     "kind": "claude",            // claude | codex | antigravity | orca | other
///     "tool": "claude",            // the agent's tool name
///     "project": "harbor",
///     "canAllow": true             // false if truncated or a question
///   },
///   "note": "allowed ✓",           // optional, leave out in pushes
///   "at": 1798500000000            // Int, epoch milliseconds
/// }
struct CrewActivityAttributes: ActivityAttributes {
    struct Pending: Codable, Hashable {
        var id: String
        var kind: AgentKind
        var tool: String
        var project: String
        /// False when truncated or a question. The card also needs the command saved on this phone.
        var canAllow: Bool
    }
    struct ContentState: Codable, Hashable {
        var working: Int
        var waiting: Int
        var pending: Pending?
        /// Result of the last Allow / Deny, or why it failed.
        var note: String?
        var at: Int
    }
    var mac: String
}

private func newest(_ state: CrewState) -> Approval? { state.approvals.max { $0.at < $1.at } }

extension CrewActivityAttributes.ContentState {
    init(_ state: CrewState, note: String? = nil) {
        let pending = newest(state).map { a in
            let agent = state.agents.first { $0.id == a.agentId }
            return CrewActivityAttributes.Pending(
                id: a.id, kind: agent?.kind ?? .other, tool: agent?.tool ?? "agent", project: a.project,
                canAllow: !a.truncated && (a.questions ?? []).isEmpty && ActivityCommand.fitsCard(a.detail))
        }
        self.init(working: state.working, waiting: state.waiting, pending: pending, note: note, at: state.at)
    }
}

/// The command of the newest approval, kept in the App Group so the card can show it without it
/// travelling in the activity or a push. A card that cannot find its command offers no Allow.
struct ActivityCommand: Codable {
    var id: String
    var title: String
    var detail: String

    private static let key = "activity.command"
    private static var defaults: UserDefaults? {
        (Bundle.main.object(forInfoDictionaryKey: "CrewGroup") as? String).flatMap(UserDefaults.init(suiteName:))
    }

    /// Call before updating an activity from `state`.
    static func save(_ state: CrewState) {
        guard let a = newest(state), !a.detail.isEmpty else { return clear() }
        let command = ActivityCommand(id: a.id, title: String(a.title.prefix(80)), detail: String(a.detail.prefix(400)))
        defaults?.set(try? JSONEncoder().encode(command), forKey: key)
    }

    static func clear() { defaults?.removeObject(forKey: key) }

    static func load(_ id: String) -> ActivityCommand? {
        guard let data = defaults?.data(forKey: key),
              let command = try? JSONDecoder().decode(ActivityCommand.self, from: data), command.id == id else { return nil }
        return command
    }

    /// The card shows 3 lines of about 38 monospaced characters. Longer commands must be read in the app.
    static func fitsCard(_ text: String) -> Bool {
        // Wide or invisible characters break the count, so those are read in the app.
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && text.unicodeScalars.allSatisfy { $0 == "\n" || (32..<127).contains($0.value) } &&
        text.split(separator: "\n", omittingEmptySubsequences: false)
            .reduce(0) { $0 + max(1, ($1.count + 37) / 38) } <= 3
    }
}

/// Answering from outside the app screens: Live Activity buttons and notification actions.
enum RemoteAnswer {
    /// Returns only after the gateway confirmed.
    static func run(_ id: String, allow: Bool) async throws {
        guard let pairing = PairingStore.load() else { throw CrewError(message: "Open Crew and pair your Mac first.") }
        let client = GatewayClient(pairing: pairing)
        if allow {
            let state = try await client.state(since: nil, wait: 0)
            guard let approval = state.approvals.first(where: { $0.id == id }) else {
                throw CrewError(message: "Already answered or gone.")
            }
            guard !approval.truncated, (approval.questions ?? []).isEmpty, ActivityCommand.fitsCard(approval.detail) else {
                throw CrewError(message: "Open Crew to read this one.")
            }
        }
        try await client.answer(approval: id, allow: allow, answers: nil)
    }

    static func fromLiveActivity(_ id: String, allow: Bool) async {
        do {
            try await run(id, allow: allow)
            var fresh: CrewState?
            if let pairing = PairingStore.load() {
                fresh = try? await GatewayClient(pairing: pairing).state(since: nil, wait: 0)
            }
            let note = allow ? "allowed ✓" : "denied ✓"
            if let fresh {
                SnapshotStore.save(fresh)
                ActivityCommand.save(fresh)
                await updateActivities { _ in .init(fresh, note: note) }
            } else {
                await updateActivities { old in
                    var new = old
                    if new.pending?.id == id { new.pending = nil }
                    new.note = note
                    return new
                }
            }
            WidgetCenter.shared.reloadAllTimelines()
        } catch {
            await updateActivities { old in
                var new = old
                new.note = error.localizedDescription
                return new
            }
        }
    }

    private static func updateActivities(
        _ change: (CrewActivityAttributes.ContentState) -> CrewActivityAttributes.ContentState
    ) async {
        for activity in Activity<CrewActivityAttributes>.activities {
            await activity.update(ActivityContent(state: change(activity.content.state),
                                                  staleDate: .now.addingTimeInterval(600)))
        }
    }
}

struct AllowApprovalIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Allow"
    static let isDiscoverable = false
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication
    @Parameter(title: "Approval") var approval: String
    init() {}
    init(approval: String) { self.approval = approval }
    func perform() async throws -> some IntentResult {
        await RemoteAnswer.fromLiveActivity(approval, allow: true)
        return .result()
    }
}

struct DenyApprovalIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Deny"
    static let isDiscoverable = false
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication
    @Parameter(title: "Approval") var approval: String
    init() {}
    init(approval: String) { self.approval = approval }
    func perform() async throws -> some IntentResult {
        await RemoteAnswer.fromLiveActivity(approval, allow: false)
        return .result()
    }
}

/// Chunky crescent moon, stepped clouds and stars.
struct PixelSky: View {
    private static let moon = ["..#####", ".##....", "##.....", "##.....", "##.....", ".##....", "..#####"]
    private static let cloud = ["...#####....", "...#####....", "############"]
    private static let stars: [(Double, Double)] = [(0.08, 0.10), (0.42, 0.14), (0.62, 0.45), (0.30, 0.78),
                                                    (0.93, 0.60), (0.86, 0.90), (0.03, 0.62), (0.55, 0.05)]

    var body: some View {
        Canvas { ctx, size in
            let px = max(1.5, min(size.width / 90, size.height / 26))
            func draw(_ rows: [String], x: Double, y: Double, _ color: Color) {
                var path = Path()
                for (r, row) in rows.enumerated() {
                    for (c, char) in row.enumerated() where char == "#" {
                        path.addRect(CGRect(x: x + Double(c) * px, y: y + Double(r) * px, width: px, height: px))
                    }
                }
                ctx.fill(path, with: .color(color), style: FillStyle(antialiased: false))
            }
            for (x, y) in Self.stars {
                ctx.fill(Path(CGRect(x: x * size.width, y: y * size.height, width: px, height: px)),
                         with: .color(Theme.dim), style: FillStyle(antialiased: false))
            }
            draw(Self.cloud, x: size.width * 0.05, y: size.height * 0.30, Color(white: 0.24))
            draw(Self.cloud, x: size.width * 0.38, y: size.height * 0.56, Color(white: 0.24))
            draw(Self.moon, x: size.width * 0.73, y: size.height * 0.06, Theme.paper)
        }
        .accessibilityHidden(true)
    }
}

struct GroundLine: View {
    var body: some View {
        Canvas { ctx, size in
            var path = Path()
            path.move(to: CGPoint(x: 0, y: size.height / 2))
            path.addLine(to: CGPoint(x: size.width, y: size.height / 2))
            ctx.stroke(path, with: .color(Theme.orange.opacity(0.55)), style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
        }
        .frame(height: 2)
        .accessibilityHidden(true)
    }
}
#endif
