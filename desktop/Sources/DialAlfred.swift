import SwiftUI

/// While you were out, and what he knows about you.
struct AlfredSheet: View {
  @Environment(Desk.self) private var d
  @State private var memory: AlfredMemory?
  @State private var error = ""
  @State private var editing: AlfredMemory.Item?
  @State private var forgetting: AlfredMemory.Item?
  @State private var text = ""

  var body: some View {
    SidePane {
      happened
      if let memory {
        Text("What \(d.bot) knows").font(Dial.font(20, .bold)).padding(.top, 30).padding(.bottom, 12).accessibilityAddTraits(.isHeader)
        ForEach((memory.pending + memory.items).prefix(4)) { item in row(item, pending: memory.pending.contains(item)) }
        let rest = memory.pending.count + memory.items.count - 4
        Button { d.panel = .memory } label: {
          SheetRow { Text(rest > 0 ? "\(rest) more" : "Everything").foregroundStyle(Dial.ink); Spacer() }.contentShape(Rectangle())
        }
      }
      if !error.isEmpty { Text(error).font(Dial.font(13)).foregroundStyle(Dial.ink).padding(.top, 8) }
    } foot: {
      Button("Correct or forget something") { d.panel = .memory }.buttonStyle(DarkPill(height: 50))
    }.task { await load() }
      .alert("Correct this", isPresented: Binding { editing != nil } set: { if !$0 { editing = nil } }, presenting: editing) { item in
        TextField("What is right?", text: $text)
        Button("Cancel", role: .cancel) {}
        Button("Save") {
          let body = text.trimmingCharacters(in: .whitespacesAndNewlines)
          if !body.isEmpty { run { try await $0.alfredMemory("correct", id: item.id, body: body) } }
        }
      }
      .alert("Forget this?", isPresented: Binding { forgetting != nil } set: { if !$0 { forgetting = nil } }, presenting: forgetting) { item in
        Button("Keep", role: .cancel) {}
        Button("Forget", role: .destructive) { run { try await $0.alfredMemory("forget", id: item.id) } }
      } message: { item in
        Text("“\(item.body)” is gone for good, and \(d.bot) won't learn it again.")
      }
  }

  @ViewBuilder private var happened: some View {
    let done = d.state.agents.filter { d.finished.ids.contains($0.id) }
    let requests = d.shelf.visible(d.state.approvals)
    let resting = (RoomsModel.shared.list ?? []).filter { $0.state == .resting }
    Text("While you were out").font(Dial.font(22, .bold)).padding(.bottom, 16).accessibilityAddTraits(.isHeader)
    if done.isEmpty && requests.isEmpty && resting.isEmpty {
      SheetRow { Text("Nothing new. All quiet.").foregroundStyle(Dial.ink) }
    }
    ForEach(done.prefix(4)) { a in
      Button { d.open(a.id) } label: {
        event(a.kind, a.title + " is done", a.project)
      }
    }
    ForEach(requests.prefix(3)) { r in
      let agent = d.state.agents.first { $0.id == r.agentId }
      Button { d.expandedRequest = r.id; if let id = r.agentId { d.open(id) } } label: {
        event(agent?.kind ?? .other, (agent?.tool ?? r.project) + " needs a yes", r.title)
      }
    }
    ForEach(resting.prefix(2)) { room in
      Button { d.openRoom(room.id) } label: {
        event(.claude, room.title + " is resting", room.resumes.map { "Goes on at " + $0.formatted(date: .omitted, time: .shortened) } ?? "Goes on by itself")
      }
    }
  }

  private func event(_ kind: AgentKind, _ title: String, _ detail: String) -> some View {
    SheetRow(height: 68) {
      Face(kind: kind, color: Dial.cream).frame(width: 28, height: 22)
      VStack(alignment: .leading, spacing: 1) {
        Text(title).font(Dial.font(15.5, .semibold)).lineLimit(1)
        Text(detail).font(Dial.font(13.5)).foregroundStyle(Dial.ink).lineLimit(1)
      }
      Spacer(minLength: 0)
    }.contentShape(Rectangle())
  }

  private func row(_ item: AlfredMemory.Item, pending: Bool) -> some View {
    SheetRow {
      Text(item.body).fixedSize(horizontal: false, vertical: true)
      Spacer(minLength: 0)
      if pending {
        Button("Yes") { run { try await $0.alfredMemory("accept", id: item.id) } }.font(Dial.font(13.5, .semibold))
      } else if let date = item.date {
        Text(MemoryPage.day(date)).font(Dial.font(13)).foregroundStyle(Dial.ink)
      }
      Menu {
        if !pending { Button("Correct") { text = item.body; editing = item } }
        Button(pending ? "Dismiss" : "Forget", role: .destructive) { if pending { run { try await $0.alfredMemory("forget", id: item.id) } } else { forgetting = item } }
      } label: { Image(systemName: "ellipsis").foregroundStyle(Dial.ink).frame(width: 22, height: 22).contentShape(Rectangle()) }
        .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize().accessibilityLabel("Correct or forget: " + item.body)
    }
  }

  private func run(_ work: @escaping (GatewayClient) async throws -> AlfredMemory) {
    guard !d.demo, let client = d.client else { return }
    error = ""
    Task {
      do { memory = try await work(client) } catch {
        self.error = error.localizedDescription
        if let now = try? await client.alfredMemory() { memory = now }
      }
    }
  }
  private func load() async {
    if d.demo { memory = MemoryPage.sample; return }
    guard let client = d.client else { return }
    do { memory = try await client.alfredMemory() } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
  }
}
