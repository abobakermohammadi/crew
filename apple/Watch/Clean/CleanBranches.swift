import SwiftUI

/// The gateway can retire a worker's row before it retires the team's totals.
struct CleanBranches: View {
    var lead: Agent
    var expanded = false
    @State private var order: [String] = []
    @State private var all = false

    var body: some View {
        let crew = CrewStore.shared.state.crew(of: lead.id)
        let workers = crew.map(\.agent)
        let ids = workers.map(\.id)
        let ranks = Dictionary(uniqueKeysWithValues: order.enumerated().map { ($1, $0) })
        let stable = crew.sorted { (ranks[$0.agent.id] ?? Int.max) < (ranks[$1.agent.id] ?? Int.max) }
        // Never hide a request or error, even outside the first six.
        let visible = stable.enumerated().filter { index, row in
            expanded || all || index < 6 || row.agent.state == .waiting || row.agent.state == .failed
        }
        LazyVStack(alignment: .leading, spacing: 0) {
            if !expanded, let team = TeamSummary(lead, workers: workers) {
                Button { Router.shared.path.append(.team(lead.id)) } label: {
                    HStack(spacing: 4) {
                        counts(team)
                        Spacer(minLength: 0)
                        Image(systemName: "chevron.right").accessibilityHidden(true)
                    }
                    .font(Face.font(.caption2, .semibold))
                    .monospacedDigit()
                    .foregroundStyle(WatchDetail())
                    .padding(.horizontal, 8)
                }
                .buttonStyle(.press)
                .accessibilityHint("Show team")
            }
            ForEach(visible, id: \.element.agent.id) { entry in
                let worker = entry.element.agent
                Button { Router.shared.path.append(.chat(worker.id)) } label: {
                    AgentLine(agent: worker, helper: true, showModel: expanded)
                        .padding(.leading, entry.element.depth > 0 ? 24 : 17)
                        .background(alignment: .leading) {
                            Branch(last: worker.id == visible.last?.element.agent.id)
                                .stroke(Clean.cream.opacity(0.4), lineWidth: 1)
                                .frame(width: entry.element.depth > 0 ? 20 : 13)
                                .accessibilityHidden(true)
                        }
                }
                .buttonStyle(.press)
            }
            if !expanded && (all || visible.count < workers.count) {
                Button { all.toggle() } label: {
                    Text(all ? "Show less" : "\(workers.count - visible.count) more")
                        .font(Face.font(.footnote)).frame(maxWidth: .infinity)
                }
                .buttonStyle(.press)
            }
        }
        .onChange(of: ids, initial: true) {
            let known = Set(order), present = Set(ids)
            order = order.filter(present.contains) + ids.filter { !known.contains($0) }
        }
    }

    private func counts(_ team: TeamSummary) -> some View {
        let progress = [team.working > 0 ? "\(team.working) working" : nil,
                        team.done > 0 ? "\(team.done) done" : nil].compactMap { $0 }
        return VStack(alignment: .leading, spacing: 2) {
            if team.waiting > 0 { Text("\(team.waiting) waiting").foregroundStyle(Clean.cream) }
            if team.failed > 0 { Text("\(team.failed) failed").foregroundStyle(Clean.red) }
            if !progress.isEmpty { Text(progress.joined(separator: " · ")) }
            else if team.waiting + team.failed == 0 { Text("\(team.total) helper\(team.total == 1 ? "" : "s")") }
        }
    }
}

private struct Branch: Shape {
    var last: Bool
    func path(in rect: CGRect) -> Path {
        Path { p in
            p.move(to: CGPoint(x: 5, y: 0))
            p.addLine(to: CGPoint(x: 5, y: rect.midY - 8))
            p.addQuadCurve(to: CGPoint(x: rect.maxX, y: rect.midY), control: CGPoint(x: 5, y: rect.midY))
            if !last {
                p.move(to: CGPoint(x: 5, y: rect.midY - 8))
                p.addLine(to: CGPoint(x: 5, y: rect.maxY))
            }
        }
    }
}

struct AgentLine: View {
    var agent: Agent
    var helper = false
    var showModel = false
    var showProject = false
    @Environment(\.dynamicTypeSize) private var type

    var body: some View {
        let status = helper && agent.state == .done ? "done" : agent.state.label
        let detail = agent.doing.isEmpty ? status : agent.doing
        let model = [agent.model, agent.effort].compactMap { $0 }.joined(separator: " · ")
        HStack(alignment: .top, spacing: 6) {
            if !helper {
                Creature(kind: agent.kind, color: Clean.creature(agent.kind, tool: agent.tool), asleep: agent.state == .idle)
                    .frame(width: 22, height: 18)
            }
            VStack(alignment: .leading, spacing: 2) {
                if showProject {
                    Text([agent.project, agent.machine].filter { !$0.isEmpty }.joined(separator: " · "))
                        .foregroundStyle(WatchDetail())
                }
                if helper && !agent.title.isEmpty && agent.title != agent.tool {
                    Text(agent.tool).foregroundStyle(WatchDetail())
                }
                Text(agent.isChief ? "Alfred" : agent.title.isEmpty ? agent.tool : agent.title)
                    .font(Face.font(.footnote, .semibold))
                    .lineLimit(type >= .xLarge || showModel ? nil : 2)
                if agent.state == .waiting || agent.state == .failed {
                    Text(status).foregroundStyle(agent.state == .waiting ? Clean.cream : Clean.red)
                }
                if !agent.doing.isEmpty || (agent.state != .waiting && agent.state != .failed) {
                    Text(detail).foregroundStyle(WatchDetail()).lineLimit(type >= .xLarge || showModel ? nil : 2)
                }
                if showModel && !model.isEmpty { Text(model).foregroundStyle(WatchDetail()) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            WatchMark(state: agent.state).padding(.top, 2)
        }
        .font(Face.font(.caption2))
        .padding(.vertical, helper ? 5 : 0)
        .frame(minHeight: helper ? 44 : 30)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([agent.tool, agent.title, status, agent.doing, showProject ? agent.project : "",
                             showProject ? agent.machine : "", showModel ? model : ""]
            .filter { !$0.isEmpty }.joined(separator: ", "))
    }
}
