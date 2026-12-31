import SwiftUI

/// "mac" -> "Mac"
func placeName(_ place: String) -> String { place.prefix(1).uppercased() + place.dropFirst() }

/// Both laptops and the cloud. Loads when opened and on pull.
struct ProjectsView: View {
    @Binding var path: [String]
    var model = AppModel.shared
    @State private var list: ProjectList?
    @State private var limits: Limits?
    @State private var error: String?
    @State private var starting: CrewProject?
    @State private var cleaning: (project: CrewProject, place: ProjectPlace)?
    @State private var cleaningNow = false
    /// What the last clean up did, per project id.
    @State private var cleaned: [String: String] = [:]

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 16) {
                LinkBanner()
                ErrorLine(text: error)
                if error != nil { Button("try again") { Task { await load() } }.buttonStyle(CrewButtonStyle()) }
                if list == nil && error == nil { Text("✻ looking around…").foregroundStyle(Theme.yellow) }
                if let list {
                    ForEach(list.machines) { machine($0) }
                    if list.projects.isEmpty {
                        Text("No projects yet. Open one on your Mac and it shows up here.").foregroundStyle(Theme.dim)
                    }
                    ForEach(list.projects) { project($0) }
                }
            }
            .font(Theme.mono(.footnote))
            .padding()
        }
        .refreshable { await load() }
        .crewScreen()
        .navigationTitle("projects")
        .navigationBarTitleDisplayMode(.inline)
        .statusLine("projects")
        .cellSweep(trigger: list != nil)
        .onChange(of: model.startInProject, initial: true) {
            guard let project = model.startInProject else { return }
            model.startInProject = nil
            starting = project
        }
        .task {
            await load()
            if model.screen == "newsession" { starting = list?.projects.first }
        }
        .sheet(item: $starting) { NewSessionView(project: $0) { path.append($0) } }
        .alert("Clean up Crew's worktrees?", isPresented: Binding { cleaning != nil } set: { if !$0 { cleaning = nil } },
               presenting: cleaning) { target in
            Button("Go back", role: .cancel) {}
            Button("Clean up") { Task { await cleanUp(target.project, target.place) } }
        } message: { target in
            Text("On \(target.place.machine), removes only Crew's own worktrees that are finished and pushed. Kept: anything unsaved, unpushed or with an agent in it. Branches and your own folder stay.")
        }
    }

    private func load() async {
        do {
            // Alongside, and never in the way of the list.
            Task { limits = try? await model.limits() }
            list = try await model.projects()
            for machine in list?.machines ?? [] {
                if let cpu = machine.cpu {
                    model.cpuHistory[machine.name] = Array(((model.cpuHistory[machine.name] ?? []) + [cpu]).suffix(24))
                }
            }
            error = nil
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func machine(_ machine: CrewMachine) -> some View {
        let busy = model.state.agents.filter { $0.machine == machine.name && $0.state == .working }.count
        var facts: [String] = []
        if let battery = machine.battery { facts.append("battery \(Int(battery))%") }
        let history = model.cpuHistory[machine.name] ?? []
        if let cpu = machine.cpu {
            let line = history.count >= 4 ? CellText.sparkline(history.map { $0 / 100 }) : CellText.bar(cpu / 100, width: 6)
            facts.append("cpu \(line) \(Int(cpu))%")
        }
        if let mem = machine.mem { facts.append("mem \(CellText.bar(mem / 100, width: 6)) \(Int(mem))%") }
        let free = machine.diskFree.map { $0 > 1_000_000 ? $0 / 1_000_000_000 : $0 }
        return VStack(alignment: .leading, spacing: 4) {
            if !facts.isEmpty { Text("└ \(facts.joined(separator: " · "))").foregroundStyle(Theme.dim) }
            if let free {
                // Too full to start anything under 3 GB.
                Text("└ \(free < 3 ? "! " : "")\(Int(free)) GB free\(free < 3 ? ", low disk" : "")")
                    .foregroundStyle(free < 3 ? Theme.red : free < 10 ? Theme.yellow : Theme.dim)
            }
            // The accounts are shared, so they show once, on the first connected machine.
            if let limits, machine.name == list?.machines.first(where: \.connected)?.name { LimitsView(limits: limits) }
        }
        .terminalBox(machine.name, trailing: machine.connected ? (busy == 0 ? "quiet" : "\(busy) working") : "offline",
                     color: machine.connected ? Theme.orange.opacity(0.6) : Theme.dim.opacity(0.5))
        .accessibilityElement(children: .combine)
    }

    private func project(_ project: CrewProject) -> some View {
        let sessions = project.places.flatMap { $0.sessions ?? [] }.compactMap { model.agent($0) }
        return VStack(alignment: .leading, spacing: 8) {
            ForEach(project.places, id: \.self) { place in
                Text("└ \(short(place.machine)) · \(status(place))")
                    .foregroundStyle((place.dirty ?? 0) > 0 ? Theme.yellow : Theme.dim)
                if let trees = place.worktrees, trees.count > 0 {
                    ButtonRow {
                        Text("  \(trees.count) crew worktree\(trees.count == 1 ? "" : "s")\(trees.bytes.map { " · \(ChiefUpload.size($0))" } ?? "")")
                            .foregroundStyle(Theme.dim)
                        Spacer(minLength: 0)
                        Button(cleaningNow ? "cleaning…" : "clean up") { cleaning = (project, place) }
                            .buttonStyle(CrewButtonStyle(color: Theme.dim))
                            .disabled(cleaningNow)
                    }
                }
            }
            if let done = cleaned[project.id] { Text(done).foregroundStyle(Theme.paper) }
            HStack(spacing: 4) {
                ForEach(sessions.prefix(3)) { agent in
                    Button { path.append(agent.id) } label: {
                        Creature(kind: agent.kind, asleep: agent.state == .idle)
                            .frame(width: 30, height: 26)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(PressStyle())
                    .accessibilityLabel("\(agent.tool), \(agent.title), \(agent.state.label)")
                }
                if sessions.count > 3 { Text("+\(sessions.count - 3)").foregroundStyle(Theme.dim) }
                Spacer(minLength: 4)
                // Never squeezed into several lines.
                Button("new session") { starting = project }
                    .buttonStyle(CrewButtonStyle())
                    .lineLimit(1)
                    .fixedSize()
                    .layoutPriority(1)
            }
        }
        .terminalBox(project.name, trailing: project.at.map {
            Date(timeIntervalSince1970: Double($0) / 1000).formatted(.relative(presentation: .named, unitsStyle: .abbreviated))
        }, hints: sessions.isEmpty ? nil : "tap a creature to open", color: Theme.orange.opacity(0.6))
    }

    private func cleanUp(_ project: CrewProject, _ place: ProjectPlace) async {
        cleaningNow = true
        defer { cleaningNow = false }
        do {
            let result = try await model.cleanUp(project: project.id, machine: place.machine)
            cleaned[project.id] = result.machines.flatMap { machine in
                ["└ removed \(machine.removed)\(machine.freed.map { ", freed \(ChiefUpload.size($0))" } ?? "")"]
                    + (machine.kept ?? []).map { "└ kept \($0.branch ?? "one"): \($0.why)" }
            }.joined(separator: "\n")
            await load()
        } catch {
            self.error = error.localizedDescription
        }
    }

    /// "mac" / "windows" per row; the full name is in the machine box.
    private func short(_ machine: String) -> String {
        let platform = list?.machines.first { $0.name == machine }?.platform?.lowercased() ?? machine.lowercased()
        if platform.hasPrefix("win") { return "windows" }
        if platform.hasPrefix("darwin") || platform.hasPrefix("mac") || machine.lowercased().contains("mac") { return "mac" }
        return platform
    }

    private func status(_ place: ProjectPlace) -> String {
        var parts = [place.branch ?? "no branch", (place.dirty ?? 0) > 0 ? "\(place.dirty ?? 0) unsaved" : "clean"]
        if let ahead = place.ahead, ahead > 0 { parts.append("↑\(ahead)") }
        if let behind = place.behind, behind > 0 { parts.append("↓\(behind)") }
        return parts.joined(separator: " · ")
    }
}
