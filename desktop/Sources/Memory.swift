import SwiftUI

/// What Alfred knows about you: read it, correct it, forget it, or make him stop learning.
struct MemoryPage: View {
  @Environment(Desk.self) private var d
  @Environment(\.accessibilityReduceMotion) private var still
  @State private var memory: AlfredMemory?
  @State private var error = ""
  @State private var busy = false
  @State private var editing: AlfredMemory.Item?
  @State private var text = ""
  @State private var forgetting: AlfredMemory.Item?

  static let groups = [("rule", "Always and never"), ("preference", "What you like"), ("fact", "About you"), ("skill", "How you like things done")]
  static let sample = AlfredMemory(paused: false, profile: "", items: [
    .init(id: "1", kind: "rule", body: "Never use long words", date: "2026-12-28"),
    .init(id: "2", kind: "preference", body: "Likes thin lines and soft boxes", date: "2026-12-30"),
    .init(id: "3", kind: "preference", body: "Short answers, bad news first", date: "2026-12-29"),
    .init(id: "4", kind: "fact", body: "Renders on the Windows laptop", date: "2026-12-30"),
  ], pending: [.init(id: "5", kind: "skill", body: "Before a release: run the tests, take photos, then upload")])

  var body: some View {
    VStack(alignment: .leading, spacing: 24) {
      HStack {
        Text("What \(d.bot) knows").font(.ui(size: 22, weight: .semibold, design: d.cli ? .monospaced : .rounded))
        Spacer()
        Button("Show me around again") { d.openWelcomeTour() }.buttonStyle(.plain).chip()
      }
      if let memory {
        if !memory.pending.isEmpty { pending(memory.pending) }
        ForEach(Self.groups, id: \.0) { kind, title in
          let list = memory.items.filter { $0.kind == kind }
          if !list.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
              Text(title).fontWeight(.semibold).padding(.bottom, 6).accessibilityAddTraits(.isHeader)
              ForEach(list) { item in
                Rectangle().fill(Theme.paper.opacity(0.08)).frame(height: 1)
                row(item)
              }
            }
          }
        }
        if memory.items.isEmpty && memory.pending.isEmpty {
          Text("Nothing yet. \(d.bot) learns from what you type to him, or say “Remember …”.").foregroundStyle(Theme.dim)
        }
        learning(memory)
      } else if error.isEmpty {
        ProgressView().controlSize(.small).frame(maxWidth: .infinity)
      }
      if !error.isEmpty { Text(error).foregroundStyle(Theme.orange) }
    }.font(.ui(size: 13.5))
      .animation(still ? nil : .spring(duration: 0.2, bounce: 0), value: (memory?.items ?? []) + (memory?.pending ?? []))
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
        Text("“\(item.body)” is gone for good, and \(d.bot) won't learn it again.")
      }
  }

  private func pending(_ list: [AlfredMemory.Item]) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      Text("Is this right?").fontWeight(.semibold).accessibilityAddTraits(.isHeader)
      ForEach(list) { item in
        VStack(alignment: .leading, spacing: 12) {
          Text(item.body).fixedSize(horizontal: false, vertical: true)
          HStack(spacing: 8) {
            Spacer()
            Button("Dismiss") { change("forget", item) }.chip()
            Button("Yes") { change("accept", item) }.foregroundStyle(Theme.onPaper).chip().background(Theme.paper, in: Capsule())
          }.disabled(busy)
        }.padding(16).card(16)
      }
    }
  }

  private func row(_ item: AlfredMemory.Item) -> some View {
    let chat = item.chat.flatMap { id in id == "chief" || id == "editor" ? nil : d.state.agents.first { $0.id == id } }
    return HStack(alignment: .firstTextBaseline, spacing: 12) {
      Text(item.body).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
      Spacer(minLength: 8)
      if let date = item.date { Text(Self.day(date)).font(.ui(size: 11.5)).foregroundStyle(Theme.dim) }
      Menu {
        Button("Correct") { text = item.body; editing = item }
        if let chat { Button("Open the chat") { d.open(chat.id) } }
        Button("Forget", role: .destructive) { forgetting = item }
      } label: {
        Image(systemName: "ellipsis").foregroundStyle(Theme.dim).frame(width: 30, height: 24).contentShape(Rectangle())
      }.menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize().disabled(busy)
        .accessibilityLabel("Correct or forget: " + item.body)
    }.padding(.vertical, 8)
  }

  private func learning(_ memory: AlfredMemory) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Toggle("\(d.bot) learns about you", isOn: Binding { !memory.paused } set: { on in run { try await $0.alfredMemory("pause", paused: !on) } })
        .toggleStyle(.switch).controlSize(.small).tint(Theme.orange).disabled(busy)
      Text("Saved only on your Mac. What he needs for an answer goes to the AI that answers you.")
        .font(.ui(size: 12)).foregroundStyle(Theme.dim)
    }
  }

  static func day(_ date: String) -> String {
    (try? Date(date + "T12:00:00Z", strategy: .iso8601))?.formatted(.dateTime.day().month(.abbreviated)) ?? date
  }

  private func change(_ action: String, _ item: AlfredMemory.Item, body: String? = nil) {
    if let body, body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return }
    run { try await $0.alfredMemory(action, id: item.id, body: body) }
  }

  private func run(_ work: @escaping (GatewayClient) async throws -> AlfredMemory) {
    guard !d.demo, let client = d.client else { return }
    busy = true
    error = ""
    Task {
      defer { busy = false }
      do { memory = try await work(client) } catch {
        self.error = error.localizedDescription
        // The entry may have changed under us.
        if let now = try? await client.alfredMemory() { memory = now }
      }
    }
  }

  private func load() async {
    if d.demo { memory = Self.sample; return }
    guard let client = d.client else { return }
    do { memory = try await client.alfredMemory() } catch {
      if !Task.isCancelled { self.error = error.localizedDescription }
    }
  }
}
