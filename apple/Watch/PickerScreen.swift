import SwiftUI
import WatchKit

struct PickerScreen: View {
    private var store = CrewStore.shared
    private var router = Router.shared
    @Environment(\.dismiss) private var dismiss
    @State private var picker: PickerModel
    @State private var step = 0
    @State private var confirming = false
    @State private var failure: String?

    init(agentId: String?) {
        let agent = CrewStore.shared.state.agents.first { $0.id == agentId }
        _picker = State(initialValue: PickerModel(agent: agent, project: agent?.project ?? Router.shared.project))
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 6) {
                if let failure = failure ?? picker.failure {
                    Text(failure).font(Theme.mono(.footnote)).foregroundStyle(Theme.red)
                }
                if confirming {
                    Text("\(picker.harness?.name ?? "That") starts a new chat and carries this one over.")
                        .font(Theme.mono(.footnote, .semibold)).foregroundStyle(Theme.yellow)
                        .fixedSize(horizontal: false, vertical: true)
                    Button("go back") { confirming = false }.buttonStyle(.blockProminent)
                    Button("hand off") { apply() }.buttonStyle(.block).disabled(picker.applying)
                } else if picker.loaded && !picker.harnesses.isEmpty {
                    PickerSteps(picker: picker, step: $step, finish: finish)
                } else if picker.failure != nil {
                    Button("retry") { Task { await picker.load(client: store.client) } }.buttonStyle(.blockProminent)
                } else if picker.loaded {
                    Text("Nothing can run here.").font(Theme.mono(.footnote))
                } else {
                    ProgressView().frame(maxWidth: .infinity)
                }
                if picker.applying { ProgressView().frame(maxWidth: .infinity) }
            }
        }
        .navigationTitle(picker.agent?.tool ?? "picker")
        .task { if !picker.loaded { await picker.load(client: store.client) } }
    }

    private func finish() {
        failure = nil
        if picker.handsOff { confirming = true } else { apply() }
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
                if let next = change.agentId, next != picker.agent?.id { router.showChat(next) } else { dismiss() }
            } catch {
                confirming = false
                failure = error.localizedDescription
                WKInterfaceDevice.current().play(.failure)
            }
        }
    }
}
