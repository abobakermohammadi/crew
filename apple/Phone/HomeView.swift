import AVFoundation
import SwiftUI

struct HomeView: View {
    var model = AppModel.shared
    @Binding var path: [String]
    @State private var showSettings = false
    @State private var brief: String?
    @State private var briefError: String?
    @State private var briefing = false
    @State private var speaker = AVSpeechSynthesizer()
    @State private var expanded: Set<String> = []
    @State private var showQuiet = false
    @State private var dissolving = 0.0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var runs: [String: PayoffRun] = [:]

    var body: some View {
        // Chief has its own card on top.
        let all = model.state.projects.compactMap { name, agents in
            let rest = agents.filter { !$0.isChief }
            return rest.isEmpty ? nil : (name: name, agents: rest)
        }
        let teams = Teams(model.state)
        // Quiet = everyone asleep and nobody below them working.
        let isQuiet = { (agent: Agent) in agent.state == .idle && teams.workers(of: agent.id).isEmpty }
        let projects = all.filter { !$0.agents.allSatisfy(isQuiet) }
        let quiet = all.filter { $0.agents.allSatisfy(isQuiet) }
        let workers = Dictionary(all.flatMap(\.agents).map { ($0.id, teams.workers(of: $0.id)) },
                                 uniquingKeysWith: { first, _ in first })
        ScrollViewReader { scroll in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 16) {
                    ForEach(model.state.hands ?? []) { HandsCard(hands: $0) }
                    if let chief = model.agent("chief") { ChiefCard(chief: chief) { path.append(chief.id) } }
                    LinkBanner()
                    if let brief {
                        Text("● \(brief)").font(Theme.mono(.callout)).foregroundStyle(Theme.paper).crewBox()
                            .overlay(alignment: .topTrailing) {
                                Button("✕") { dissolveBrief() }
                                    .font(Theme.mono(.callout)).foregroundStyle(Theme.dim)
                                    .frame(width: 44, height: 44)
                                    .accessibilityLabel("Dismiss")
                            }
                            .cellDissolve(dissolving)
                            .modifier(FlickAway { self.brief = nil })
                    }
                    ErrorLine(text: briefError)
                    crew(projects, workers)
                    if !model.state.away && model.paired {
                        Button { showSettings = true } label: {
                            Text("away is off: Claude asks on the Mac, not here ›")
                                .font(Theme.mono(.footnote)).foregroundStyle(Theme.dim)
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        }
                    }
                    ForEach(model.state.approvals.sorted { $0.at > $1.at }) { approval in
                        approvalRow(approval)
                    }
                    // Only once the Mac has answered; before that the banner says why it is empty.
                    if model.state.agents.isEmpty && model.link == .live {
                        Text("No agents yet. Start one on your Mac and it shows up here.")
                            .font(Theme.mono(.callout)).foregroundStyle(Theme.dim)
                    }
                    ForEach(projects, id: \.name) { project in
                        projectBox(project.name, project.agents, workers)
                    }
                    if !quiet.isEmpty {
                        let count = quiet.reduce(0) { $0 + $1.agents.count }
                        Button { showQuiet.toggle() } label: {
                            Text("\(showQuiet ? "▾" : "▸") quiet · \(count)")
                                .font(Theme.mono(.callout)).foregroundStyle(Theme.dim)
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(PressStyle())
                        if showQuiet {
                            ForEach(quiet, id: \.name) { projectBox($0.name, $0.agents, workers) }
                        }
                    }
                }
                .padding()
            }
            .task {
                if model.screen == "settings" { showSettings = true }
                // Opens the biggest team and scrolls to it.
                if model.screen == "team", let lead = workers.max(by: { $0.value.count < $1.value.count })?.key {
                    expanded = [lead]
                    try? await Task.sleep(for: .seconds(0.5))
                    scroll.scrollTo(lead, anchor: .top)
                }
            }
        }
        .modifier(PullPeek())
        .cellSweep(trigger: model.link == .live)
        .refreshable { if !model.demo { await CrewStore.shared.refresh() } }
        .crewScreen()
        .navigationTitle("crew")
        .navigationBarTitleDisplayMode(.inline)
        .statusLine()
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button(briefing ? "…" : "brief") { Task { await readBrief() } }
                    .font(Theme.mono(.body)).disabled(briefing)
                    .accessibilityLabel("Brief me")
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button("Settings", systemImage: "gearshape") { showSettings = true }
            }
        }
        .sheet(isPresented: $showSettings) { SettingsView() }
        .onDisappear { speaker.stopSpeaking(at: .immediate) }
        .onChange(of: model.state) { old, new in play(CrewPayoff.between(old: old.agents, new: new.agents)) }
    }

    private func dissolveBrief() {
        withAnimation(.linear(duration: reduceMotion ? 0 : 0.3)) { dissolving = 1 } completion: {
            brief = nil
            dissolving = 0
        }
    }

    private func crew(_ projects: [(name: String, agents: [Agent])], _ workers: [String: [Worker]]) -> some View {
        VStack(spacing: 4) {
            if projects.isEmpty {
                PixelSky().frame(height: 96)
            } else {
                CrewWorld(projects: projects, teams: workers, runs: runs, skip: { runs = [:] }) { agent in
                    model.zoomSource = "scene-\(agent.id)"
                    path.append(agent.id)
                }
            }
        }
    }

    /// Plays each payoff once; it is gone again in well under a second.
    private func play(_ payoffs: [String: CrewPayoff]) {
        guard !payoffs.isEmpty else { return }
        let start = Date()
        for (id, payoff) in payoffs { runs[id] = PayoffRun(payoff: payoff, start: start) }
        Task {
            try? await Task.sleep(for: .milliseconds(580))
            for id in payoffs.keys where runs[id]?.start == start { runs[id] = nil }
        }
    }

    private func approvalRow(_ approval: Approval) -> some View {
        Button { model.approvalToShow = approval.id } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text("! \(approval.title) · \(approval.project)").foregroundStyle(Theme.yellow)
                Text(approval.detail).foregroundStyle(.white).lineLimit(2)
                Text((approval.questions ?? []).isEmpty ? "└ review ›" : "└ answer ›").foregroundStyle(Theme.dim)
            }
            .font(Theme.mono(.callout))
            .multilineTextAlignment(.leading)
            .crewBox(Theme.yellow)
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
    }

    private func projectBox(_ name: String, _ leads: [Agent], _ workers: [String: [Worker]]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(leads) { lead in
                leadRow(lead, workers[lead.id] ?? []).id(lead.id)
            }
        }
        .terminalBox(name, trailing: "\(leads.count)", color: Theme.orange.opacity(0.6))
    }

    @ViewBuilder private func leadRow(_ lead: Agent, _ workers: [Worker]) -> some View {
        let open = expanded.contains(lead.id)
        agentRow(lead) { TeamIcon(lead: lead, workers: workers) }
        if let summary = Teams.summary(lead, workers) {
            Button {
                if open { expanded.remove(lead.id) } else { expanded.insert(lead.id) }
            } label: {
                Text("\(open ? "▾" : "▸") \(summary)")
                    .font(Theme.mono(.footnote)).foregroundStyle(Theme.paper)
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .padding(.leading, 50)
                    .contentShape(Rectangle())
            }
            .buttonStyle(PressStyle())
            .accessibilityHint(open ? "Hides the workers" : "Shows the workers")
            if open {
                ForEach(workers) { worker in
                    agentRow(worker.agent) {
                        Creature(kind: worker.agent.kind).frame(width: 22, height: 20)
                    }
                    .padding(.leading, 24 + CGFloat(min(worker.depth, 4)) * 16)
                }
                if let done = lead.team?.done, done > 0 {
                    Text("└ \(done) finished").font(Theme.mono(.footnote)).foregroundStyle(Theme.dim).padding(.leading, 24)
                }
            }
        }
    }

    private func agentRow(_ agent: Agent, @ViewBuilder icon: () -> some View) -> some View {
        Button {
            model.zoomSource = "row-\(agent.id)"
            path.append(agent.id)
        } label: {
            HStack(alignment: .top, spacing: 12) {
                icon().zoomSource("row-\(agent.id)")
                VStack(alignment: .leading, spacing: 4) {
                    Text("\(agent.tool)\(agent.model.map { " \($0)" } ?? "") · \(agent.state.label)")
                        .foregroundStyle(agent.state.color)
                    Text(agent.title).foregroundStyle(.white).lineLimit(2)
                    if !agent.doing.isEmpty { Text("└ \(agent.doing)").foregroundStyle(Theme.dim).lineLimit(1) }
                }
                .font(Theme.mono(.footnote))
                .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityElement(children: .combine)
    }

    private func readBrief() async {
        briefing = true
        defer { briefing = false }
        do {
            let text = try await model.brief().text
            brief = text
            briefError = nil
            speaker.stopSpeaking(at: .immediate)
            // VoiceOver reads it itself; speaking too would talk over it.
            if UIAccessibility.isVoiceOverRunning {
                AccessibilityNotification.Announcement(text).post()
            } else {
                try? AVAudioSession.sharedInstance().setCategory(.playback, options: .duckOthers)
                speaker.speak(AVSpeechUtterance(string: text))
            }
        } catch {
            briefError = error.localizedDescription
        }
    }
}
