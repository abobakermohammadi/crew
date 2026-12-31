import SwiftUI

struct CleanProjects: View {
    private var router = Router.shared
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isLuminanceReduced) private var dimmed
    @Environment(\.scenePhase) private var phase

    /// Folders showing every chat, not only the first four.
    @State private var all: Set<String> = []

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 0) {
                let projects = CrewStore.shared.state.projects.withoutChief
                if projects.isEmpty { Text("No projects yet") }
                ForEach(projects, id: \.name) { project in
                    folder(project.name, project.agents)
                }
                CleanRoomsSection()
            }
        }
        .navigationTitle("Projects")
    }

    private func folder(_ name: String, _ agents: [Agent]) -> some View {
        let open = router.open.contains(name)
        return VStack(spacing: 4) {
            Button {
                withAnimation(reduceMotion || dimmed || phase != .active ? nil : .spring(duration: 0.20, bounce: 0)) {
                    router.open.formSymmetricDifference([name])
                }
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: open ? "folder.fill" : "folder")
                        .foregroundStyle(Clean.cream)
                    Text(name).font(Face.font(.body, .semibold))
                    Spacer(minLength: 0)
                    if agents.contains(where: { $0.state == .waiting || ($0.team?.waiting ?? 0) > 0 }) {
                        Circle().fill(Clean.cream).frame(width: 8, height: 8).accessibilityLabel("needs you")
                    }
                    Text("\(agents.count)").monospacedDigit().font(Face.font(.footnote)).foregroundStyle(WatchDetail())
                }
                .hairRow()
            }
            .buttonStyle(.press)
            .accessibilityValue(open ? "open" : "closed")

            if open {
                HStack(spacing: 8) {
                    Rectangle().fill(Clean.line).frame(width: 1).accessibilityHidden(true)
                    VStack(spacing: 0) {
                        let preview = agents.sorted { CrewState.urgency($0.state) < CrewState.urgency($1.state) }
                        ForEach(preview.prefix(all.contains(name) ? preview.count : 4)) { agent in
                            CleanAgentRow(agent: agent)
                        }
                        if agents.count > 4 && !all.contains(name) {
                            Button("Show \(agents.count - 4) more") { all.insert(name) }.buttonStyle(.block)
                        }
                    }
                }
                .padding(.leading, 12)
                .transition(.opacity)
            }
        }
    }

}

struct CleanAgentRow: View {
    var agent: Agent
    var zooms = false
    var attention = false

    var body: some View {
        Button { Router.shared.path.append(.chat(agent.id)) } label: {
            AgentLine(agent: agent, showProject: zooms || attention).hairRow(6)
        }
        .buttonStyle(.press)
        .zoomSource(zooms ? agent.id : attention ? "attention-\(agent.id)" : "folded-\(agent.id)")
    }
}
