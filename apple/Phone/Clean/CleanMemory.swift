import SwiftUI

/// What Alfred knows about you: read it, correct it, forget it, or make him stop learning.
struct CleanMemory: View {
    var open: (String) -> Void
    var model = AppModel.shared
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var memory: AlfredMemory?
    @State private var error: String?
    @State private var busy = false
    @State private var editing: AlfredMemory.Item?
    @State private var text = ""
    @State private var forgetting: AlfredMemory.Item?

    private static let groups = [("rule", "Always and never"), ("preference", "What you like"), ("fact", "About you"), ("skill", "How you like things done")]

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 26) {
                    CleanBanner()
                    if let memory {
                        if !memory.pending.isEmpty { pending(memory.pending) }
                        ForEach(Self.groups, id: \.0) { kind, title in
                            let list = memory.items.filter { $0.kind == kind }
                            if !list.isEmpty {
                                VStack(alignment: .leading, spacing: 2) {
                                    CleanHeading(text: title)
                                    ForEach(list) { row($0) }
                                }
                            }
                        }
                        if memory.items.isEmpty && memory.pending.isEmpty {
                            Text("Nothing yet. Alfred learns from what you type to him, or say “Remember …”.").foregroundStyle(Clean.dim)
                        }
                        learning(memory)
                    } else if error == nil {
                        ProgressView().frame(maxWidth: .infinity)
                    }
                    CleanError(text: error)
                    if memory == nil && error != nil {
                        Button("Try again") { error = nil; Task { await load() } }.buttonStyle(CleanButtonStyle())
                    }
                }
                .padding(18)
                .animation(still ? nil : Clean.fold, value: (memory?.items ?? []) + (memory?.pending ?? []))
            }
            .background(Dial.page.ignoresSafeArea())
            .navigationTitle("What Alfred knows")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } } }
            .task { await load() }
            .alert("Correct this", isPresented: Binding { editing != nil } set: { if !$0 { editing = nil } }, presenting: editing) { item in
                TextField("What is right?", text: $text)
                Button("Cancel", role: .cancel) {}
                Button("Save") { change("correct", item, body: text) }
            }
            .alert("Forget this?", isPresented: Binding { forgetting != nil } set: { if !$0 { forgetting = nil } }, presenting: forgetting) { item in
                Button("Keep", role: .cancel) {}
                Button("Forget", role: .destructive) { change("forget", item) }
            } message: { item in
                Text("“\(item.body)” is gone for good, and Alfred won't learn it again.")
            }
        }
    }

    private func pending(_ list: [AlfredMemory.Item]) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            CleanHeading(text: "Is this right?")
            ForEach(list) { item in
                VStack(alignment: .leading, spacing: 10) {
                    Text(item.body)
                    HStack(spacing: 10) {
                        Button("Dismiss") { change("forget", item) }.buttonStyle(CleanButtonStyle())
                        Button("Yes") { change("accept", item) }.buttonStyle(CleanButtonStyle(primary: true))
                    }
                    .disabled(busy)
                }
                .cleanCard()
            }
        }
    }

    private func row(_ item: AlfredMemory.Item) -> some View {
        let session = item.chat.flatMap { id in id == "chief" || id == "editor" ? nil : model.agent(id) }
        return Menu {
            Button("Correct", systemImage: "pencil") { text = item.body; editing = item }
            if let session { Button("Open the chat", systemImage: "bubble.left") { dismiss(); open(session.id) } }
            Button("Forget", systemImage: "trash", role: .destructive) { forgetting = item }
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Text(item.body).foregroundStyle(Dial.ink.opacity(0.92)).multilineTextAlignment(.leading)
                Spacer(minLength: 8)
                if let date = item.date { Text(Self.day(date)).font(Dial.text(.footnote)).foregroundStyle(Clean.dim) }
            }
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .disabled(busy)
        .accessibilityHint("Correct or forget")
    }

    private func learning(_ memory: AlfredMemory) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Toggle("Alfred learns about you", isOn: Binding { !memory.paused } set: { on in run { try await $0.alfredMemory("pause", paused: !on) } })
                .tint(Dial.raised).disabled(busy).frame(minHeight: 44)
            Text("Saved only on your Mac. What he needs for an answer goes to the AI that answers you.")
                .font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
        }
    }

    private static func day(_ date: String) -> String {
        (try? Date(date + "T12:00:00Z", strategy: .iso8601))?.formatted(.dateTime.day().month(.abbreviated)) ?? date
    }

    private func change(_ action: String, _ item: AlfredMemory.Item, body: String? = nil) {
        if let body, body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return }
        run { try await $0.alfredMemory(action, id: item.id, body: body) }
    }

    private func run(_ work: @escaping (GatewayClient) async throws -> AlfredMemory) {
        guard !model.demo else { return }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                guard let client = CrewStore.shared.client else { throw CrewError(message: "Not paired with your Mac.") }
                memory = try await work(client)
            } catch {
                self.error = error.localizedDescription
                // The entry may have changed under us.
                if let client = CrewStore.shared.client, let now = try? await client.alfredMemory() { memory = now }
            }
        }
    }

    private func load() async {
        #if DEBUG
        if model.demo {
            memory = AlfredMemory(paused: false, profile: "", items: [
                .init(id: "1", kind: "rule", body: "Never use long words", date: "2026-12-28"),
                .init(id: "2", kind: "preference", body: "Likes thin lines and soft boxes", date: "2026-12-30"),
                .init(id: "3", kind: "preference", body: "Short answers, bad news first", date: "2026-12-29"),
                .init(id: "4", kind: "fact", body: "Renders on the Windows laptop", date: "2026-12-30"),
            ], pending: [.init(id: "5", kind: "skill", body: "Before a release: run the tests, take photos, then upload")])
            return
        }
        #endif
        do {
            guard let client = CrewStore.shared.client else { throw CrewError(message: "Not paired with your Mac.") }
            memory = try await client.alfredMemory()
        } catch { self.error = error.localizedDescription }
    }
}
