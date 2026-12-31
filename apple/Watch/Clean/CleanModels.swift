import SwiftUI
import WatchKit

/// One list of every model the tools really report, grouped by tool, last used first.
struct CleanModels: View {
    var agentId: String?

    private var store = CrewStore.shared
    private var router = Router.shared
    @Environment(\.dismiss) private var dismiss
    @State private var picker: PickerModel
    @State private var failure: String?
    /// A change of tool means a new session: it is said first.
    @State private var confirming = false

    init(agentId: String?) {
        self.agentId = agentId
        _picker = State(initialValue: PickerModel(agent: CrewStore.shared.state.agents.first { $0.id == agentId }))
    }

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 6) {
                if let failure { Text(failure).font(Face.font(.footnote)).foregroundStyle(Clean.red) }
                if confirming {
                    Text("\(picker.harness?.name ?? "That") starts a new chat and carries this one over.")
                        .font(Face.font(.footnote, .semibold)).fixedSize(horizontal: false, vertical: true)
                    Button("Go back") { confirming = false }.buttonStyle(.blockProminent)
                    Button("Hand off") { apply() }.buttonStyle(.block).disabled(picker.applying)
                } else if !picker.loaded {
                    if failure == nil { Text("Loading…").foregroundStyle(WatchDetail()) }
                } else if picker.sortedHarnesses.isEmpty {
                    Text("No models available.").foregroundStyle(WatchDetail())
                } else {
                    ForEach(picker.sortedHarnesses) { harness in
                        let usable = picker.usable(harness) || harness.id == picker.startHarness
                        HStack(spacing: 6) {
                            let kind = AgentKind(rawValue: harness.id) ?? .other
                            Creature(kind: kind, color: Clean.creature(kind, tool: harness.id)).frame(width: 20, height: 16)
                            Text(harness.name).font(Face.font(.footnote, .semibold))
                            Spacer()
                        }
                        .foregroundStyle(usable ? AnyShapeStyle(Clean.cream) : AnyShapeStyle(WatchDetail()))
                        .padding(.top, 6)
                        .accessibilityAddTraits(.isHeader)
                        if let note = picker.note(harness) {
                            Text(note).font(Face.font(.caption2)).foregroundStyle(WatchDetail())
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        if usable {
                            ForEach(picker.models(of: harness)) { model in
                                let on = harness.id == picker.pick.harness && model.id == picker.pick.model
                                Button {
                                    picker.select(harness: harness.id)
                                    picker.select(model: model.id)
                                    if picker.handsOff { confirming = true } else { apply() }
                                } label: {
                                    HStack {
                                        Text(model.name).font(Face.font(.body))
                                        Spacer(minLength: 0)
                                        if on { Image(systemName: "checkmark").foregroundStyle(Clean.cream) }
                                    }
                                    .frame(minHeight: 28)
                                    .hairRow(4)
                                }
                                .buttonStyle(.press)
                                .disabled(picker.applying)
                                .accessibilityAddTraits(on ? .isSelected : [])
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("Model")
        .task {
            do { picker.use(try await CleanData.harnesses()) }
            catch { failure = error.localizedDescription }
        }
    }

    private func apply() {
        guard !picker.applying else { return }
        failure = nil
        Task {
            do {
                let sends = picker.agent != nil && picker.changed
                let change = try await picker.apply(client: store.client)
                if sends { WKInterfaceDevice.current().play(.success) }
                await store.refresh()
                if let next = change.agentId, next != agentId { router.showChat(next) } else { dismiss() }
            } catch {
                confirming = false
                failure = error.localizedDescription
                WKInterfaceDevice.current().play(.failure)
            }
        }
    }
}
