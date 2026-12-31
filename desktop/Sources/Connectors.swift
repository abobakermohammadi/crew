import SwiftUI

/// "Add a connector": a catalogue service connects at once; anything else is asked of the agent in words
/// the owner sends himself. A proposal then shows as a card in that chat.
enum Connectors {
  /// Set by the field's plus menu, so the Plugins page opens with the question showing.
  @MainActor static var asking = false
  static func words(_ app: String) -> String {
    "Make a connector for \(app.trimmingCharacters(in: .whitespacesAndNewlines)) so that all my agents can use it. Look for its official MCP server first; if there is none, say what is possible. Propose it with plugin_propose."
  }
}

extension Desk {
  /// The words stand in the field, not sent: in the chat one is working in, else in a new chat.
  func askForConnector(_ app: String) {
    let words = Connectors.words(app)
    var key = Fresh.key
    if let a = selected, !a.isChief, takesWords(a), a.openOnMac != true { key = a.id }
    let had = drafts[key] ?? ""
    drafts[key] = had.isEmpty ? words : had + "\n" + words
    settings = nil
    if key == Fresh.key { fresh() }
  }
  func openAddConnector() {
    Connectors.asking = true
    settings = .plugins
  }
}

struct AddConnector: View {
  struct Known: Identifiable { let id, name: String }
  let known: [Known]
  let connect: (String) -> Void
  let ask: (String) -> Void
  @State private var app = ""
  @FocusState private var typing: Bool

  var body: some View {
    let typed = app.trimmingCharacters(in: .whitespacesAndNewlines)
    let found = known.filter { typed.isEmpty || $0.name.localizedCaseInsensitiveContains(typed) }
    let exact = known.first { $0.name.caseInsensitiveCompare(typed) == .orderedSame }
    VStack(alignment: .leading, spacing: 10) {
      TextField("Which app?", text: $app).textFieldStyle(.plain).focused($typing)
        .onSubmit { if let exact { connect(exact.id) } else if !typed.isEmpty { ask(typed) } }
        .padding(.horizontal, 10).frame(height: Look.s(32)).background(Theme.paper.opacity(0.06), in: RoundedRectangle(cornerRadius: 8))
      ScrollView {
        VStack(alignment: .leading, spacing: 2) {
          ForEach(found) { s in
            Button { connect(s.id) } label: {
              HStack(spacing: 10) { ServiceIcon(name: s.name); Text(verbatim: s.name); Spacer(); Text("Connect").foregroundStyle(Theme.dim) }.contentShape(Rectangle())
            }
          }
          if !typed.isEmpty && exact == nil {
            Button { ask(typed) } label: {
              Text("Ask my agent to make one for \(typed)").lineLimit(2).padding(.vertical, 8).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
            }
          }
        }
      }.frame(maxHeight: Look.s(260))
    }.padding(14).frame(width: 300).buttonStyle(.plain).onAppear { typing = true }
  }
}

/// What an agent in this chat proposed: the whole address and why, then the owner's own click.
struct ProposalCards: View {
  @Environment(Desk.self) private var d
  let a: Agent
  @State private var list = [Proposal]()
  @State private var hidden = Set<String>()

  struct Proposal: Decodable, Identifiable {
    var id, name, url: String
    var summary, chat, error: String?
    var linked, waiting, needsKey, cancelled, timedOut: Bool?
  }
  private struct Answer: Decodable { let proposals: [Proposal] }
  private struct Change: Encodable { var action, id: String }
  private struct Page: Decodable {}

  var body: some View {
    VStack(spacing: 8) {
      ForEach(list.filter { ($0.chat == nil || $0.chat == a.id) && !hidden.contains($0.id) }) { p in card(p) }
    }
    .task(id: [a.id, a.state.rawValue, d.chats[a.id]?.messages.last?.id ?? ""]) {
      repeat {
        await load()
        try? await Task.sleep(for: .seconds(list.contains { $0.waiting == true } ? 2 : 6))
      } while !Task.isCancelled && (a.state == .working || list.contains { $0.waiting == true })
    }
  }

  private func card(_ p: Proposal) -> some View {
    HStack(alignment: .top, spacing: 12) {
      ServiceIcon(name: p.name)
      VStack(alignment: .leading, spacing: 5) {
        Text(verbatim: p.name).fontWeight(.semibold)
        Text(verbatim: p.url).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
        if let why = p.summary { Text(verbatim: why).foregroundStyle(Theme.dim).fixedSize(horizontal: false, vertical: true) }
        if let problem = p.error { Text(verbatim: problem).foregroundStyle(.orange) }
        else if p.timedOut == true { Text("Timed out.").foregroundStyle(.orange) }
        else if p.cancelled == true { Text("Cancelled.").foregroundStyle(.orange) }
        HStack(spacing: 18) {
          if p.linked == true {
            Text("Connected, on for all agents")
            Button("Done") { hidden.insert(p.id) }
          } else if p.needsKey == true {
            Button("Needs a key…") { d.settings = .plugins }
          } else {
            let label = p.waiting == true ? "Cancel" : (p.cancelled == true || p.timedOut == true || p.error != nil ? "Try again" : "Connect")
            Button(label) { change(p.waiting == true ? "cancel" : "connect", p) }
            if p.waiting != true { Button("No thanks") { hidden.insert(p.id); change("dismiss", p) } }
          }
        }
      }
      Spacer(minLength: 0)
    }.font(.ui(size: 13)).buttonStyle(.plain).padding(14).card(12)
  }

  private func load() async {
    guard !d.demo, d.sameMac, let client = d.client else { return }
    let answer: Answer? = try? await client.get("v1/plugins/proposals")
    if let answer { list = answer.proposals }
  }
  private func change(_ action: String, _ p: Proposal) {
    Task {
      let _: Page? = try? await d.client?.post("v1/plugins", json: Change(action: action, id: p.id))
      await load()
      // The card follows the sign-in in the browser.
      while list.contains(where: { $0.waiting == true }), !Task.isCancelled {
        try? await Task.sleep(for: .seconds(2))
        await load()
      }
    }
  }
}
