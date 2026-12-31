import SwiftUI

private enum Page: Hashable {
    case request(String), hands(String), attention(String)
    case now, hive, done, who, room(String), left, alfred, mac, more
}

/// Use the same lead even when only its helpers are busy. Team totals can outlive individual rows.
struct WatchWork {
    let running: [Agent]
    let working: Int
    let known: Int
    let attention: [Agent]

    init(_ state: CrewState) {
        let children = Dictionary(grouping: state.agents, by: \.parentId)
        var active: [Agent] = []
        var total = 0, count = 0
        for lead in state.leads {
            var group = [lead]
            var seen = Set<String>()
            var busy = 0
            while let member = group.popLast() {
                guard seen.insert(member.id).inserted else { continue }
                if member.state == .working { busy += 1 }
                group.append(contentsOf: children[member.id] ?? [])
            }
            busy = max(busy, (lead.state == .working ? 1 : 0) + (lead.team?.working ?? 0))
            if busy > 0 { active.append(lead) }
            count += busy
            total += max(seen.count, 1 + (lead.team?.total ?? 0)) - (lead.isChief && lead.state != .working ? 1 : 0)
        }
        running = active
        working = count
        known = max(total, count)
        let covered = Set(state.approvals.compactMap(\.agentId) + (state.hands ?? []).compactMap(\.agentId))
        let requests = Set(state.approvals.map(\.id))
        attention = state.agents.filter { agent in
            agent.state == .failed || (agent.state == .waiting && !covered.contains(agent.id)
                && !requests.contains(agent.approvalId ?? ""))
        }
    }
}

struct CleanHome: View {
    private var store = CrewStore.shared
    private var router = Router.shared
    private var rooms = WatchRooms.shared
    @Environment(\.isLuminanceReduced) private var dimmed
    @Environment(\.scenePhase) private var phase
    @State private var page: Page = .now
    @State private var finish: WatchFinish?
    @State private var played: UUID?
    /// When this watch first saw each one working. The Mac doesn't say when a turn began.
    @State private var workingSince: [String: Date] = [:]
    @State private var health: Health?
    @State private var limits: [ToolLimit] = []
    @State private var limitsError: String?
    @State private var healthError: String?
    @State private var attempt = 0

    private var awake: Bool { phase == .active && !dimmed && router.path.isEmpty }

    var body: some View {
        let state = store.state
        let work = WatchWork(state)
        let hands = (state.hands ?? []).filter { !router.snoozed.contains($0.id) }
        let urgent = state.approvals.map { Page.request($0.id) } + hands.map { Page.hands($0.id) }
            + work.attention.map { Page.attention($0.id) }
        let activeRooms = store.link == .live ? rooms.live.filter { [.running, .asking, .finishing].contains($0.state) } : []
        VStack(spacing: 0) {
            if store.link != .live { StaleLine() }
            TabView(selection: $page) {
                requestPages(state.approvals, hands: hands, attention: work.attention, total: urgent.count)
                glancePages(work, needs: urgent.count, rooms: activeRooms)
            }
            .tabViewStyle(.verticalPage)
        }
        .toolbar {
            if page == .now {
                ToolbarItem(placement: .topBarLeading) {
                    Button { router.path.append(.talk(nil)) } label: {
                        Image(systemName: "mic.fill").foregroundStyle(Clean.ink)
                    }
                    .handGestureShortcut(.primaryAction, isEnabled: awake)
                    .accessibilityLabel("Dictate a message")
                }
            }
        }
        .onAppear { if let first = urgent.first { page = first } }
        .onChange(of: urgent, initial: true) { old, new in
            // A request you are reading stays put; anything else gives way to what needs you.
            if !new.contains(page) && (old.contains(page) || !Set(new).subtracting(old).isEmpty) {
                page = new.first ?? .now
            }
        }
        .onChange(of: activeRooms.map(\.id)) {
            if case .room(let id) = page, !activeRooms.contains(where: { $0.id == id }) { page = .left }
        }
        .onChange(of: awake && router.wantsTop, initial: true) {
            guard awake && router.wantsTop else { return }
            router.wantsTop = false
            page = urgent.first ?? .now
            #if DEBUG
            if CleanDemo.on {
                switch CleanDemo.screen {
                case "now": page = .now
                case "needs": page = urgent.first ?? .now
                case "who": page = .who
                case "hive": page = .hive
                case "room": page = .room("demo1")
                case "left": page = .left
                case "alfred": page = .alfred
                case "mac": page = .mac
                case "done": finish = WatchFinish(name: "Windows app", duration: "48 min"); page = .done
                default: break
                }
            }
            #endif
        }
        .onChange(of: state.agents, initial: true) { old, new in
            guard phase == .active, !dimmed, store.link == .live else { return }
            let event = WatchFinish.latest(old: old, new: new, since: workingSince)
            track(new)
            guard let event, urgent.isEmpty else { return }
            finish = event
            if awake && page == .now { page = .done }
        }
        .onChange(of: phase == .active && !dimmed && store.link == .live, initial: true) { _, live in
            workingSince = [:]
            if live { track(state.agents) }
        }
        .task(id: awake && store.link == .live) {
            guard awake, store.link == .live else { return }
            await rooms.refresh()
        }
        .task(id: "\(awake && store.link == .live && page == .mac) \(attempt)") {
            guard awake, store.link == .live, page == .mac else { return }
            health = nil
            healthError = nil
            do { health = try await CleanData.health() }
            catch is CancellationError {}
            catch { healthError = error.localizedDescription }
        }
        .task(id: "\(awake && store.link == .live && page == .left) \(attempt)") {
            guard awake, store.link == .live, page == .left else { return }
            limits = []
            limitsError = nil
            do { limits = try await CleanData.limits() }
            catch is CancellationError {}
            catch { limitsError = error.localizedDescription }
        }
    }

    private func track(_ agents: [Agent]) {
        let now = Date.now
        var starts = [String: Date]()
        for agent in agents where agent.state == .working || (agent.team?.working ?? 0) > 0 {
            starts[agent.id] = workingSince[agent.id] ?? now
        }
        workingSince = starts
    }

    @ViewBuilder private func requestPages(_ approvals: [Approval], hands: [Hands], attention: [Agent], total: Int) -> some View {
        ForEach(Array(approvals.enumerated()), id: \.element.id) { index, request in
            ApprovalView(id: request.id, position: "\(index + 1) of \(total)", selected: awake && page == .request(request.id))
                .tag(Page.request(request.id))
        }
        ForEach(hands) { item in
            ScrollView { HandsCard(hands: item, atHome: true) }.tag(Page.hands(item.id))
        }
        ForEach(attention) { agent in
            ScrollView {
                SectionTitle(agent.state == .failed ? "Stopped" : "Needs you")
                CleanAgentRow(agent: agent, attention: true)
            }.tag(Page.attention(agent.id))
        }
    }

    @ViewBuilder private func glancePages(_ work: WatchWork, needs: Int, rooms active: [Room]) -> some View {
        NowPage(work: work, needs: needs).tag(Page.now)
        if let finish {
            DonePage(finish: finish, selected: awake && page == .done, played: $played)
                .id(finish.id).tag(Page.done)
        }
        HivePage(agents: store.state.leads, moving: awake && page == .hive && store.link == .live).tag(Page.hive)
        WhoPage(running: work.running).tag(Page.who)
        ForEach(active) { room in
            RoomPage(room: room, detail: rooms.details[room.id])
                .task(id: awake && page == .room(room.id) && store.link == .live) {
                    guard awake, page == .room(room.id), store.link == .live else { return }
                    await rooms.load(room.id)
                }
                .tag(Page.room(room.id))
        }
        LeftPage(tools: store.link == .live ? limits : [],
                 problem: store.link == .live ? limitsError : "Your Mac has not answered yet.") { attempt += 1 }.tag(Page.left)
        AlfredPage(active: awake && page == .alfred).tag(Page.alfred)
        MacPage(health: health, problem: healthError) { attempt += 1 }.tag(Page.mac)
        more.tag(Page.more)
    }

    private var more: some View {
        ScrollView {
            VStack(spacing: 0) {
                link("Usage and accounts", "gauge.with.needle", .usage)
                link("Projects", "folder", .projects)
                link("Machines", "desktopcomputer", .machines)
                link("Settings", "gearshape", .menu)
                if !(store.state.hands ?? []).isEmpty || !store.state.approvals.isEmpty {
                    link("Requests", "hand.raised", .approvals)
                }
            }
        }
    }

    private func link(_ text: String, _ icon: String, _ route: Route) -> some View {
        Button { router.path.append(route) } label: {
            Label(text, systemImage: icon).hairRow()
        }.buttonStyle(.press)
    }
}
