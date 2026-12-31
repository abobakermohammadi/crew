import SwiftUI
import WatchKit

enum Route: Hashable {
    case projects, approval(String), approvals, chat(String), talk(String?), handoff(String), team(String), picker(String?), swarm, quiet, menu, usage, brief, pair, machines, effort(String), room(String)
}

@MainActor @Observable final class Router {
    static let shared = Router()
    var path: [Route] = []
    // Where you are on the home pager, by identity, so reordering doesn't move you.
    var project = ""
    var agent: [String: String] = [:]
    /// Hands put off with "later": off the home screen, still in the list. Nothing is told to the agent.
    var snoozed: Set<String> = []
    /// Projects folded open on the clean home.
    var open: Set<String> = []
    /// One more for every real piece of good news about an agent. A view animates when its number changes.
    private(set) var payoffs: [String: Int] = [:]

    func celebrate(old: [Agent], new: [Agent]) {
        for id in CrewPayoff.between(old: old, new: new).keys { payoffs[id, default: 0] += 1 }
    }
    /// Set on launch and after the app was away: go to the first page.
    var wantsTop = true
    /// When you last saw what Chief said.
    private(set) var chiefSeen = UserDefaults.standard.integer(forKey: "chiefSeen")

    func sawChief(at: Int) {
        guard at > chiefSeen else { return }
        chiefSeen = at
        UserDefaults.standard.set(at, forKey: "chiefSeen")
    }

    /// Chats by agent, in memory only.
    @ObservationIgnored private var feeds: [String: TerminalFeed] = [:]

    func feed(_ id: String) -> TerminalFeed {
        if let feed = feeds[id] { return feed }
        let feed = TerminalFeed()
        feeds[id] = feed
        return feed
    }

    func forgetChats() { feeds = [:] }

    /// Shows the line as "sending" at once; it turns solid when the gateway confirms.
    func send(_ text: String, to id: String) {
        Task {
            // Let the chat appear first, so you see the line shoot up from the prompt.
            if !Face.clean { try? await Task.sleep(for: .milliseconds(300)) }
            deliver(feed(id).queue(text), to: id)
        }
    }

    /// Same request id, so a retry can never send twice.
    func retry(_ item: TerminalFeed.Outgoing, to id: String) {
        feed(id).retrying(item.id)
        deliver(item, to: id)
    }

    func stop(_ id: String) {
        Task {
            do {
                try await CrewStore.shared.client?.stop(agent: id)
                WKInterfaceDevice.current().play(.success)
                await CrewStore.shared.refresh()
            } catch {
                WKInterfaceDevice.current().play(.failure)
            }
        }
    }

    /// Replaces the screen on top (talk, pass to) with that agent's chat.
    func showChat(_ id: String) {
        var next = path
        if !next.isEmpty { next.removeLast() }
        if next.last != .chat(id) { next.append(.chat(id)) }
        path = next
    }

    private func deliver(_ item: TerminalFeed.Outgoing, to id: String) {
        let feed = feed(id)
        Task {
            do {
                guard let client = CrewStore.shared.client else { throw CrewError(message: "Not paired.") }
                try await client.send(agent: id, text: item.text, requestId: item.id)
                feed.confirmed(item.id)
                WKInterfaceDevice.current().play(.success)
            } catch {
                feed.failed(item.id, error.localizedDescription)
                WKInterfaceDevice.current().play(.failure)
            }
        }
    }

    // The order on screen. Polls keep it, so pages never move under a finger or the crown.
    private var projectOrder: [String] = []
    private var agentOrder: [String: [String]] = [:]

    /// `resort` takes the fresh "needs you first" order; otherwise only new and gone entries change.
    func arrange(_ fresh: [(name: String, agents: [Agent])], resort: Bool) {
        projectOrder = Self.merge(resort ? [] : projectOrder, fresh.map(\.name))
        agentOrder = Dictionary(uniqueKeysWithValues: fresh.map { project in
            (project.name, Self.merge(resort ? [] : agentOrder[project.name] ?? [], project.agents.map(\.id)))
        })
    }

    func arranged(_ fresh: [(name: String, agents: [Agent])]) -> [(name: String, agents: [Agent])] {
        let byName = Dictionary(uniqueKeysWithValues: fresh.map { ($0.name, $0.agents) })
        return Self.merge(projectOrder, fresh.map(\.name)).map { name in
            let agents = byName[name] ?? []
            let byId = Dictionary(agents.map { ($0.id, $0) }) { a, _ in a }
            return (name, Self.merge(agentOrder[name] ?? [], agents.map(\.id)).compactMap { byId[$0] })
        }
    }

    /// Old order for what is still there, newcomers at the end.
    private static func merge(_ old: [String], _ new: [String]) -> [String] {
        let present = Set(new), known = Set(old)
        return old.filter(present.contains) + new.filter { !known.contains($0) }
    }
}

extension EnvironmentValues {
    /// Ties a creature's card to the chat that grows out of it.
    @Entry var zoom: Namespace.ID? = nil
}

private struct ZoomSource: ViewModifier {
    var id: String
    @Environment(\.zoom) private var space

    func body(content: Content) -> some View {
        if let space { content.matchedTransitionSource(id: id, in: space) } else { content }
    }
}

extension View {
    func zoomSource(_ id: String) -> some View { modifier(ZoomSource(id: id)) }
}

struct RootView: View {
    @Namespace private var zoom
    @AppStorage("style") private var savedStyle = "clean"
    private var style: String {
        #if DEBUG
        if CleanDemo.on { return "clean" }
        #endif
        return savedStyle
    }
    private var store = CrewStore.shared
    @Bindable private var router = Router.shared
    @Environment(\.isLuminanceReduced) private var dimmed

    var body: some View {
        NavigationStack(path: $router.path) {
            Group {
                if store.link == .unpaired {
                    PairView()
                } else if (style == "cli" || store.link != .live) && store.state.agents.isEmpty && store.state.approvals.isEmpty && (store.state.hands ?? []).isEmpty {
                    EmptyHome()
                } else if style != "cli" {
                    CleanHome()
                } else {
                    HomeView()
                }
            }
            .cleanScreen()
            .navigationDestination(for: Route.self) { route in
                Group { switch route {
                case .approval(let id): ApprovalView(id: id)
                case .approvals: ApprovalList()
                case .projects: CleanProjects()
                case .chat(let id):
                    Group { if style != "cli" { CleanSession(agentId: id) } else { ChatView(agentId: id) } }
                        .navigationTransition(.zoom(sourceID: id, in: zoom))
                case .talk(let id): TalkView(target: id)
                case .handoff(let id): HandoffView(from: id)
                case .team(let id): TeamView(leadId: id)
                case .picker(let id):
                    if style != "cli" { CleanModels(agentId: id) } else { PickerScreen(agentId: id) }
                case .effort(let id): CleanEffort(agentId: id)
                case .machines: CleanMachines()
                case .swarm: SwarmView()
                case .quiet: QuietList()
                case .menu: MenuView()
                case .usage: WatchUsage()
                case .brief: BriefView()
                case .room(let id): CleanRoom(id: id)
                case .pair: PairView()
                } }
                .cleanScreen()
            }
        }
        .environment(\.zoom, zoom)
        .fontDesign(style != "cli" ? nil : .monospaced)
        .tint(style != "cli" ? Clean.cream : Theme.orange)
        // Switching the style redraws everything.
        .id(style)
        // Always On: nothing moves and no message or command text stays on a lowered wrist.
        .overlay { if dimmed { DimmedView() } }
        .onChange(of: store.state.approvals.map(\.id) + (store.state.hands ?? []).map(\.id)) { old, new in
            if !Set(new).subtracting(old).isEmpty { WKInterfaceDevice.current().play(.notification) }
        }
        .onChange(of: store.state.agents) { old, new in router.celebrate(old: old, new: new) }
        // A new Mac needs the push token too.
        .onChange(of: store.client?.pairing) { old, new in
            if old == nil || new == nil { router.path = [] }
            if old != nil { router.forgetChats(); WatchRooms.shared.reset() }
            Notifications.register()
        }
    }
}

private struct DimmedView: View {
    private var store = CrewStore.shared

    var body: some View {
        VStack(spacing: 6) {
            if Face.clean {
                let working = WatchWork(store.state).working
                ZStack {
                    // A still ring: a lowered wrist shows no share, only the number.
                    WatchDial(fraction: nil)
                    Text("\(working)").font(Face.thin(40))
                }
                .frame(width: 100, height: 100)
                Text("working")
            } else {
                Creature(kind: .claude, color: Theme.orange.opacity(0.45), asleep: true).frame(height: 50)
                Text("\(store.state.working) working")
            }
            let waiting = store.state.waiting
            if waiting > 0 { Text("\(waiting) \(waiting == 1 ? "needs" : "need") you") }
            if store.link != .live { Text("offline") }
        }
        .font(Face.font(.footnote))
        .foregroundStyle(Face.dim)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Face.clean ? Clean.page : .black)
        .ignoresSafeArea()
    }
}

/// Clean uses the time of the last update so a stale page needs no timer.
struct StaleLine: View {
    private var store = CrewStore.shared

    var body: some View {
        if Face.clean {
            let word = store.link == .connecting ? "connecting" : "offline"
            let date = store.lastUpdate.map { " · " + $0.formatted(date: .abbreviated, time: .shortened) } ?? ""
            Text(word + date).font(Face.font(.caption2, .semibold)).foregroundStyle(Clean.red)
        } else {
            TimelineView(.periodic(from: .now, by: 30)) { context in
                Text(text(at: context.date))
                    .font(Face.font(.caption2, .semibold))
                    .foregroundStyle(Theme.yellow)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
            }
        }
    }

    private func text(at now: Date) -> String {
        let word = store.link == .connecting ? "connecting" : "offline"
        guard let at = store.lastUpdate else { return word }
        let seconds = max(0, Int(now.timeIntervalSince(at)))
        let age = seconds < 60 ? "just now" : seconds < 3600 ? "\(seconds / 60)m ago"
            : seconds < 86_400 ? "\(seconds / 3600)h ago" : "\(seconds / 86_400)d ago"
        return "\(word) · \(age)"
    }
}
