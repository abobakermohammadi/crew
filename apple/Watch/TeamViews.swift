import SwiftUI

struct TeamView: View {
    var leadId: String

    private var store = CrewStore.shared
    private var router = Router.shared

    init(leadId: String) { self.leadId = leadId }

    var body: some View {
        let lead = store.state.agents.first { $0.id == leadId }
        let crew = store.state.crew(of: leadId)
        // Finished workers are only a count, unless someone still hangs under them.
        let parents = Set(crew.compactMap(\.agent.parentId))
        let shown = crew.filter { CrewState.urgency($0.agent.state) < 3 || parents.contains($0.agent.id) }
        let finished = lead.flatMap { TeamSummary($0, workers: crew.map(\.agent)) }?.done ?? 0

        ScrollView {
            LazyVStack(spacing: 6) {
                if store.link != .live { StaleLine() }
                Button("talk to the lead") { router.path.append(.talk(leadId)) }
                    .buttonStyle(.blockProminent)
                    .disabled(lead?.canSend != true)
                Button("lead's chat") { router.path.append(.chat(leadId)) }.buttonStyle(.block)
                if Face.clean, let lead {
                    CleanBranches(lead: lead, expanded: true)
                } else {
                    ForEach(shown, id: \.agent.id) { worker in
                        Button { router.path.append(.chat(worker.agent.id)) } label: {
                            WorkerRow(agent: worker.agent, depth: worker.depth, stale: store.link != .live)
                        }
                        .buttonStyle(.press)
                    }
                }
                if shown.isEmpty {
                    Text("No one is busy.").font(Face.font(.footnote)).foregroundStyle(Face.dim)
                }
                if finished > 0 {
                    Text("✓ \(finished) finished").font(Face.font(.caption2)).foregroundStyle(Face.dim)
                }
            }
        }
        .navigationTitle(lead.map { "\($0.tool) team" } ?? "team")
    }
}

/// Every lead with its workers. The crown scrolls; a tap jumps to that lead.
struct SwarmView: View {
    private var store = CrewStore.shared
    private var router = Router.shared
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isLuminanceReduced) private var dimmed
    @Environment(\.scenePhase) private var phase

    var body: some View {
        let leads = store.state.projects.flatMap(\.agents).filter { !$0.isChief }.map { lead in
            (lead: lead, workers: store.state.crew(of: lead.id).map(\.agent))
        }
        let stale = store.link != .live

        Group {
            if leads.isEmpty {
                Text("All quiet.").font(Face.font(.footnote)).foregroundStyle(Face.dim)
            } else if voiceOver {
                List(leads, id: \.lead.id) { entry in
                    Button { jump(entry.lead) } label: {
                        VStack(alignment: .leading) {
                            Text("\(entry.lead.tool), \(entry.lead.project), \(entry.lead.state.label)")
                            if let team = TeamSummary(entry.lead, workers: entry.workers) {
                                Text(team.line).foregroundStyle(Face.dim)
                            }
                        }
                        .font(Face.font(.footnote))
                    }
                }
            } else {
                GeometryReader { geo in
                    let layout = SwarmLayout(leads: leads, width: geo.size.width)
                    let moving = !Face.clean && !reduceMotion && !dimmed && !stale && phase == .active && router.path.last == .swarm
                    ScrollView {
                        TimelineView(.animation(minimumInterval: 0.5, paused: !moving)) { context in
                            SwarmCanvas(layout: layout,
                                        up: moving && Int(context.date.timeIntervalSinceReferenceDate * 2) % 2 == 1,
                                        stale: stale)
                        }
                        .contentShape(Rectangle())
                        .onTapGesture { point in
                            if let id = layout.lead(at: point), let lead = leads.first(where: { $0.lead.id == id })?.lead {
                                jump(lead)
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("swarm")
    }

    private func jump(_ lead: Agent) {
        router.project = lead.project
        router.agent[lead.project] = lead.id
        router.path = []
    }
}
