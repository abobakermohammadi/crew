import SwiftUI
import WatchKit

/// An agent is stuck on something only you can do. The words are the agent's.
struct HandsCard: View {
    var hands: Hands
    /// On the home page the second button is "later"; in the list it is "skip".
    var atHome = false

    private var store = CrewStore.shared
    @Environment(\.dynamicTypeSize) private var type
    @State private var sending = false
    @State private var failure: String?

    init(hands: Hands, atHome: Bool = false) { (self.hands, self.atHome) = (hands, atHome) }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HandsBox(hands: hands)
            if let failure { Text(failure).font(Face.font(.footnote)).foregroundStyle(Face.red) }
            let layout = Face.clean && type >= .xLarge ? AnyLayout(VStackLayout(spacing: 6)) : AnyLayout(HStackLayout(spacing: 6))
            layout {
                if atHome {
                    Button(Face.clean ? "Later" : "later") { Router.shared.snoozed.insert(hands.id) }.buttonStyle(.block)
                } else {
                    Button(Face.clean ? "Skip" : "skip") { answer(done: false) }.buttonStyle(.block).disabled(sending || store.link != .live)
                }
                Button(Face.clean ? "Done" : "done") { answer(done: true) }.buttonStyle(.blockProminent)
                    .disabled(sending || store.link != .live)
            }
        }
    }

    private func answer(done: Bool) {
        guard !sending, let client = store.client else { return }
        sending = true
        failure = nil
        Task {
            do {
                try await client.hands(id: hands.id, done: done)
                WKInterfaceDevice.current().play(.success)
                await store.refresh()
            } catch {
                sending = false
                failure = error.localizedDescription
                WKInterfaceDevice.current().play(.failure)
            }
        }
    }
}

/// The first page at home when something is waiting for your hands.
struct HandsPage: View {
    private var store = CrewStore.shared

    var body: some View {
        ScrollView {
            VStack(spacing: 10) {
                if store.link != .live { StaleLine() }
                ForEach((store.state.hands ?? []).filter { !Router.shared.snoozed.contains($0.id) }) {
                    HandsCard(hands: $0, atHome: true)
                }
            }
        }
    }
}
