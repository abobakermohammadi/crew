import SwiftUI

/// Crown or vertical swipe: project to project. Horizontal swipe: agent to agent inside a project.
struct HomeView: View {
    private var store = CrewStore.shared
    @Bindable private var router = Router.shared
    @Environment(\.scenePhase) private var phase

    var body: some View {
        let all = router.arranged(store.state.projects.withoutChief)
        // Idle projects don't get a page each; they wait behind one "quiet" page.
        let projects = all.filter { busy($0.agents) || $0.name == router.project }
        let quiet = all.count - projects.count
        let names = projects.map(\.name)
        let chief = store.state.agents.first(where: \.isChief)
        let news = chief.map { $0.at > router.chiefSeen } ?? false
        let hands = (store.state.hands ?? []).map(\.id).filter { !router.snoozed.contains($0) }
        // Chief comes first when it has something to say, otherwise it waits at the end.
        let pages = (hands.isEmpty ? [] : [Self.handsPage]) + (news ? [Self.chiefPage] : []) + names
            + (quiet > 0 ? [Self.quietPage] : []) + (chief != nil && !news ? [Self.chiefPage] : [])
        let current = pages.contains(router.project) ? router.project : pages.first ?? ""

        Group {
            if all.isEmpty && chief == nil {
                // Approvals with no agent attached.
                ApprovalList()
            } else {
                TabView(selection: Binding(get: { current }, set: { router.project = $0 })) {
                    ForEach(pages, id: \.self) { page in
                        Group {
                            if page == Self.quietPage {
                                QuietPage(count: quiet)
                            } else if page == Self.handsPage {
                                HandsPage()
                            } else if page == Self.chiefPage, let chief {
                                ChiefPage(chief: chief, news: news, isCurrent: current == page)
                            } else if let index = names.firstIndex(of: page) {
                                ProjectPage(name: page, agents: projects[index].agents, index: index, count: projects.count,
                                            isCurrent: current == page)
                            }
                        }
                        .accessibilityElement(children: .contain)
                        .tag(page)
                    }
                }
                .tabViewStyle(.verticalPage)
                .sensoryFeedback(.selection, trigger: current)
            }
        }
        .onChange(of: router.wantsTop, initial: true) { goTop() }
        .onChange(of: store.link) { goTop() }
        // VoiceOver reads the new page at once instead of waiting for something to move.
        .onChange(of: current) {
            Task {
                try? await Task.sleep(for: .milliseconds(350))
                AccessibilityNotification.LayoutChanged().post()
            }
        }
        // A first sight of Chief is not news.
        .onAppear { if router.chiefSeen == 0, let chief { router.sawChief(at: chief.at) } }
        .onChange(of: news) { _, new in if new && router.path.isEmpty { router.project = Self.chiefPage } }
        // Re-sort only when you arrive: on open, on reconnect and on coming back home.
        .onAppear { resort() }
        .onChange(of: store.state.agents) { router.arrange(store.state.projects.withoutChief, resort: false) }
        .onChange(of: phase) { if phase == .active { resort() } }
        .onChange(of: store.link == .live) { _, live in if live { resort() } }
        .onChange(of: router.path.isEmpty) { _, home in if home { resort() } }
        // Something new for your hands comes to the front.
        .onChange(of: hands, initial: true) { old, new in
            if router.path.isEmpty, old == new ? !new.isEmpty : !Set(new).subtracting(old).isEmpty {
                router.project = Self.handsPage
            }
        }
        .onChange(of: pages, initial: true) {
            if !pages.contains(router.project) { router.project = pages.first ?? "" }
        }
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                let target = current == Self.chiefPage ? "chief" : router.agent[current]
                Button { router.path.append(.talk(target)) } label: {
                    // The toolbar paints this button orange, so the glyph is dark.
                    Image(systemName: "mic.fill").foregroundStyle(.black)
                }
                .handGestureShortcut(.primaryAction, isEnabled: router.path.isEmpty)
                .accessibilityLabel("Talk")
            }
        }
    }

    private static let handsPage = "\u{1}hands"

    private static let chiefPage = "\u{1}chief"
    private static let quietPage = "\u{1}quiet"

    private func busy(_ agents: [Agent]) -> Bool { store.state.isBusy(agents) }

    /// First page: your hands, then Chief's news, then the project that needs you most.
    private func goTop() {
        guard router.wantsTop, router.path.isEmpty else { return }
        resort()
        router.agent = [:]
        let chief = store.state.agents.first(where: \.isChief)
        let first = store.state.projects.withoutChief.first { busy($0.agents) }?.name
        if (store.state.hands ?? []).contains(where: { !router.snoozed.contains($0.id) }) {
            router.project = Self.handsPage
        } else if let chief, chief.at > router.chiefSeen, router.chiefSeen > 0 {
            router.project = Self.chiefPage
        } else {
            router.project = first ?? Self.quietPage
        }
        // Until the Mac has answered, this was only the snapshot's order.
        if store.link == .live { router.wantsTop = false }
    }

    private func resort() { router.arrange(store.state.projects.withoutChief, resort: true) }
}

extension [(name: String, agents: [Agent])] {
    /// Chief has its own page, so it is not one of the projects.
    var withoutChief: Self {
        compactMap { project in
            let agents = project.agents.filter { !$0.isChief }
            return agents.isEmpty ? nil : (name: project.name, agents: agents)
        }
    }
}

extension CrewState {
    /// Something not idle, or active in the last 3 hours.
    func isBusy(_ agents: [Agent]) -> Bool {
        let cutoff = at - 3 * 3_600_000
        return agents.contains { a in
            a.state != .idle || a.at > cutoff || a.approvalId != nil || approvals.contains { $0.agentId == a.id }
                || a.team.map { $0.working + $0.waiting + $0.failed > 0 } == true
        }
    }
}

private struct QuietPage: View {
    var count: Int
    private var router = Router.shared
    init(count: Int) { self.count = count }

    var body: some View {
        VStack(spacing: 8) {
            LiveCreature(kind: .claude, state: .idle).frame(height: 54)
            Button("quiet · \(count) ›") { router.path.append(.quiet) }
                .buttonStyle(.block)
                .accessibilityLabel("\(count) quiet projects")
        }
        .padding(.horizontal, 6)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Sky())
    }
}

struct QuietList: View {
    private var store = CrewStore.shared
    private var router = Router.shared

    var body: some View {
        let quiet = store.state.projects.withoutChief.filter { !store.state.isBusy($0.agents) }
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 6) {
                if quiet.isEmpty {
                    Text("Nothing is quiet.").font(Face.font(.footnote)).foregroundStyle(Face.dim)
                }
                ForEach(quiet, id: \.name) { project in
                    Text(project.name).font(Face.font(.caption2, .bold)).foregroundStyle(Face.dim).lineLimit(1)
                        .accessibilityAddTraits(.isHeader)
                    ForEach(project.agents) { agent in
                        Button { router.path.append(.chat(agent.id)) } label: {
                            HStack(spacing: 7) {
                                Creature(kind: agent.kind, asleep: true).frame(width: 24, height: 18)
                                VStack(alignment: .leading, spacing: 0) {
                                    Text(agent.tool).font(Face.font(.footnote, .semibold)).foregroundStyle(agent.color)
                                    Text(agent.title).font(Face.font(.caption2)).foregroundStyle(Face.dim).lineLimit(1)
                                }
                            }
                            .box(Theme.orange.opacity(0.4))
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.press)
                    }
                }
            }
        }
        .navigationTitle("quiet")
    }
}

private struct ChiefPage: View {
    var chief: Agent
    var news: Bool
    var isCurrent: Bool

    private var store = CrewStore.shared
    private var router = Router.shared
    @Environment(\.scenePhase) private var phase

    init(chief: Agent, news: Bool, isCurrent: Bool) { (self.chief, self.news, self.isCurrent) = (chief, news, isCurrent) }

    var body: some View {
        VStack(spacing: 2) {
            Button { router.path.append(.menu) } label: {
                HStack(spacing: 4) {
                    Image(systemName: "line.3.horizontal")
                    if store.link != .live { StaleLine() }
                }
                .font(Face.font(.caption2))
                .foregroundStyle(Face.dim)
                .frame(maxWidth: .infinity, minHeight: 24, alignment: .leading)
                .contentShape(Rectangle().inset(by: -10))
            }
            .buttonStyle(.press)
            .accessibilityLabel("Menu")
            ChiefCard(chief: chief, news: news, animate: isCurrent && phase == .active && router.path.isEmpty,
                      stale: store.link != .live) { router.path.append(.chat(chief.id)) }
        }
        .padding(.horizontal, 4)
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
        .background(Sky())
    }
}

/// One project: its agents side by side in a paging scroll view, tracked by id.
private struct ProjectPage: View {
    var name: String
    var agents: [Agent]
    var index: Int
    var count: Int
    var isCurrent: Bool

    private var store = CrewStore.shared
    @Bindable private var router = Router.shared
    @Environment(\.scenePhase) private var phase

    init(name: String, agents: [Agent], index: Int, count: Int, isCurrent: Bool) {
        (self.name, self.agents, self.index, self.count, self.isCurrent) = (name, agents, index, count, isCurrent)
    }

    var body: some View {
        let ids = agents.map(\.id)
        let selected = router.agent[name].flatMap { ids.contains($0) ? $0 : nil } ?? ids.first
        let stale = store.link != .live
        let live = isCurrent && phase == .active && router.path.isEmpty

        ScrollViewReader { proxy in
            ScrollView(.horizontal) {
                // Not lazy: a project holds a handful of agents, and the start position must be exact.
                HStack(spacing: 0) {
                    ForEach(Array(agents.enumerated()), id: \.element.id) { position, agent in
                        let approval = store.state.approvals.first { $0.id == agent.approvalId || $0.agentId == agent.id }
                        // Equatable: a poll redraws only the pages whose content changed.
                        AgentPage(agent: agent, team: TeamSummary(agent, workers: store.state.crew(of: agent.id).map(\.agent)),
                                  approvalId: approval?.id,
                                  others: store.state.approvals.count + (store.state.hands ?? []).filter { !router.snoozed.contains($0.id) }.count
                                      - (approval == nil ? 0 : 1),
                                  project: index, projects: count, position: position, agents: agents.count,
                                  stale: stale, away: store.state.away, animate: live && agent.id == selected,
                                  payoff: router.payoffs[agent.id] ?? 0)
                            .equatable()
                            .containerRelativeFrame(.horizontal)
                            .frame(maxHeight: .infinity)
                            .id(agent.id)
                    }
                }
                .scrollTargetLayout()
            }
            .scrollTargetBehavior(.paging)
            .scrollPosition(id: Binding(get: { selected }, set: { if let id = $0 { router.agent[name] = id } }))
            .scrollIndicators(.hidden)
            // The crown belongs to the project pager.
            .focusable(false)
            .onChange(of: ids) {
                if let selected { proxy.scrollTo(selected) }
            }
        }
        .onChange(of: ids, initial: true) {
            if router.agent[name].map({ !ids.contains($0) }) ?? true { router.agent[name] = ids.first }
        }
        // No moon where a team stands.
        .background(Sky(moon: !agents.contains { $0.id == selected && $0.team != nil }))
    }
}

private struct AgentPage: View, Equatable {
    var agent: Agent
    var team: TeamSummary?
    var approvalId: String?
    var others: Int
    var project, projects, position, agents: Int
    var stale, away, animate: Bool
    var payoff: Int

    var body: some View {
        VStack(spacing: 2) {
            HStack(spacing: 4) {
                Button { Router.shared.path.append(.menu) } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "line.3.horizontal")
                        if stale {
                            StaleLine()
                        } else {
                            Text("⇅\(project + 1)/\(projects) ⇆\(position + 1)/\(agents)")
                            if away { Text("away").foregroundStyle(Theme.orange) }
                        }
                    }
                    .frame(minHeight: 24)
                    .contentShape(Rectangle().inset(by: -10))
                }
                .buttonStyle(.press)
                .accessibilityLabel("Menu. Project \(project + 1) of \(projects), chat \(position + 1) of \(agents)")
                Spacer(minLength: 0)
                if others > 0 {
                    Button { Router.shared.path.append(.approvals) } label: {
                        Text("! \(others)").font(Face.font(.caption2, .bold)).foregroundStyle(.black)
                            .padding(.horizontal, 7).padding(.vertical, 2)
                            .background(Theme.yellow, in: Capsule())
                            .frame(minWidth: 44, minHeight: 24)
                            .contentShape(Rectangle().inset(by: -10))
                    }
                    .buttonStyle(.press)
                    .accessibilityLabel("\(others) more need\(others == 1 ? "s" : "") you")
                }
            }
            .font(Face.font(.caption2))
            .foregroundStyle(Face.dim)
            .lineLimit(1)
            .minimumScaleFactor(0.6)

            // The card and the team line are separate buttons.
            AgentCard(agent: agent, animate: animate, stale: stale, team: team,
                      openTeam: { Router.shared.path.append(.team(agent.id)) }, open: open,
                      hint: approvalId == nil ? "Opens the chat" : "Opens the approval", payoff: payoff)
            .zoomSource(agent.id)
            // A tap on the wrist for the same news, only while this page is in front.
            .sensoryFeedback(trigger: payoff) { _, _ in animate ? .success : nil }
        }
        .padding(.horizontal, 4)
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
    }

    private func open() {
        Router.shared.path.append(approvalId.map { .approval($0) } ?? .chat(agent.id))
    }
}

/// Paired, but there is nothing to page through yet.
struct EmptyHome: View {
    private var store = CrewStore.shared
    private var router = Router.shared

    var body: some View {
        ScrollView {
            VStack(spacing: 8) {
                LiveCreature(kind: .claude, state: .idle, stale: store.link != .live).frame(height: 60)
                switch store.link {
                case .offline(let why):
                    StaleLine()
                    Text(why).font(Face.font(.footnote)).multilineTextAlignment(.center)
                    Button("retry") { Task { await store.refresh() } }.buttonStyle(.blockProminent)
                    Button("pair again") { router.path.append(.pair) }.buttonStyle(.block)
                case .connecting:
                    Text("Paired. Connecting to your Mac…").font(Face.font(.footnote)).multilineTextAlignment(.center)
                    ProgressView()
                default:
                    Text("All quiet").font(Face.font(.footnote)).foregroundStyle(Face.dim)
                    Button("talk") { router.path.append(.talk(nil)) }.buttonStyle(.blockProminent)
                    if Face.clean { Button("Machines and limits ›") { router.path.append(.machines) }.buttonStyle(.block) }
                    Button("menu") { router.path.append(.menu) }.buttonStyle(.block)
                }
            }
        }
        .background(Sky())
    }
}
