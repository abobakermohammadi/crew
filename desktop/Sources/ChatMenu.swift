import SwiftUI

/// The three dots beside a chat's name. An entry the tool cannot do is simply not there.
struct ChatMenu: View {
  @Environment(Desk.self) private var d
  let a: Agent
  @State private var ways: ChatWays?

  var body: some View {
    Group {
      if ways != nil || d.demo {
        Menu {
          let w = ways ?? ChatWays()
          if let app = w.app, Ways.usable(app, here: d.sameMac) { Button("Continue in the \(a.kind == .codex ? "Codex" : "Claude") app") { go(app) } }
          if let terminal = w.terminal, Ways.usable(terminal, here: d.sameMac) { Button("Continue in the terminal") { go(terminal) } }
          if let cloud = w.cloud, Ways.usable(cloud, here: d.sameMac) { Button("Continue in the cloud") { go(cloud) } }
          if let remote = w.remote, Ways.usable(remote, here: d.sameMac) { Divider(); Button("Remote control") { go(remote) } }
          Divider()
          if d.canMakeRoom(a) { Button("Make room") { d.makeRoom(a) } }
          Button("Rename") { d.renaming = Renaming(id: a.id, inSide: false) }
          Button("Archive") { d.archive(a.id, true) }
        } label: {
          Image(systemName: "ellipsis").frame(width: 28, height: 24).contentShape(Rectangle())
        }.menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize().foregroundStyle(Theme.dim).accessibilityLabel("Chat actions")
      }
    }
    // A hidden view still has to look for what it can offer.
    .frame(minWidth: 1, minHeight: 1)
    .task(id: a.id + a.state.rawValue) { await look() }
  }

  /// An older server has no such answer: then there are no dots.
  private func look() async {
    guard !d.demo, let c = d.client else { return }
    let found = try? await c.ways(agent: a.id)
    if !Task.isCancelled { ways = found }
  }

  /// A chat that is running is not opened twice: it is stopped here first. Asked again at the click.
  private func go(_ way: ChatWay) {
    d.run { c in
      let now = try await c?.ways(agent: a.id)
      let open = { do { try Ways.open(way) } catch { d.error = error.localizedDescription } }
      guard now?.running == true else { open(); return }
      guard d.canStop(a) else { d.error = "It is still working or open somewhere. Finish or close it there first."; return }
      d.ask("Stop it here first?\n\(a.title) is still working. It is not opened twice.") {
        d.run { c in
          try await c?.stop(agent: a.id)
          open()
        }
      }
    }
  }
}
