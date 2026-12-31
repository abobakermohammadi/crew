import SwiftUI

/// Pass what one agent said to another, as a draft you edit and send.
struct HandoffView: View {
    var from: String
    var model = AppModel.shared
    @Environment(\.dismiss) private var dismiss
    @State private var target: Agent?
    @State private var note = ""
    @State private var drafted = false
    @State private var busy = false
    @State private var sent = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    LinkBanner()
                    if drafted, let target { editor(target) } else { picker }
                    ErrorLine(text: error)
                }
                .font(Theme.mono(.callout))
                .padding()
            }
            .scrollDismissesKeyboard(.interactively)
            .crewScreen()
            .navigationTitle("hand off")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("close") { dismiss() } }
                if drafted && !sent {
                    ToolbarItem(placement: .primaryAction) { Button("back") { drafted = false; error = nil } }
                }
            }
        }
    }

    @ViewBuilder private var picker: some View {
        Text("Send \(model.agent(from)?.tool ?? "this agent")'s last message to:").foregroundStyle(Theme.dim)
        TextField("note (optional)", text: $note, axis: .vertical)
            .padding(12).frame(minHeight: 44).crewBox(Theme.dim, padding: 0)
        if busy { Text("● drafting…").foregroundStyle(Theme.yellow) }
        if !model.state.agents.contains(where: { $0.canSend && $0.id != from }) {
            Text("No other agent can take a message right now.").foregroundStyle(Theme.dim)
        }
        ForEach(model.state.projects, id: \.name) { project in
            let agents = project.agents.filter { $0.canSend && $0.id != from }
            if !agents.isEmpty {
                Text("✻ \(project.name)").foregroundStyle(Theme.orange).accessibilityAddTraits(.isHeader)
                ForEach(agents) { agent in
                    Button { Task { await draft(agent) } } label: {
                        HStack {
                            Creature(kind: agent.kind).frame(width: 30, height: 26)
                            Text("\(agent.tool) · \(agent.title)").multilineTextAlignment(.leading)
                            Spacer(minLength: 0)
                        }
                        .foregroundStyle(.white)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(PressStyle())
                    .disabled(busy)
                }
            }
        }
    }

    @ViewBuilder private func editor(_ target: Agent) -> some View {
        Text("> to \(target.tool) · \(target.project)").foregroundStyle(Theme.orange)
        TextField("message", text: Binding { model.outgoing[target.id]?.text ?? "" }
                  set: { model.outgoing[target.id, default: .init()].text = $0 }, axis: .vertical)
            .padding(12).crewBox(padding: 0)
            .disabled(busy || sent)
        if sent {
            Text("sent ✓").foregroundStyle(Theme.green)
        } else {
            Button(busy ? "sending…" : "send") { Task { await send(target) } }
                .buttonStyle(CrewButtonStyle(filled: true))
                .disabled(busy || (model.outgoing[target.id]?.text ?? "").isEmpty)
        }
    }

    private func draft(_ agent: Agent) async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            let result = try await model.handoff(from: from, to: agent.id, note: note.isEmpty ? nil : note)
            model.outgoing[agent.id, default: .init()].text = result.text
            target = agent
            drafted = true
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func send(_ target: Agent) async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            try await model.send(to: target.id)
            sent = true
            try? await Task.sleep(for: .seconds(0.8))
            dismiss()
        } catch {
            self.error = "\(error.localizedDescription) Press send to retry."
        }
    }
}
