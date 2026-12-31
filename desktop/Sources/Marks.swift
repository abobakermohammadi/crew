import SwiftUI

/// Which name is being typed, and where.
struct Renaming: Equatable { var id: String; var inSide: Bool }

extension Desk {
  func rename(_ id: String, _ name: String) {
    renaming = nil
    let name = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(100))
    guard let i = state.agents.firstIndex(where: { $0.id == id }), name != state.agents[i].title else { return }
    run { [self] c in
      try await c?.mark(agent: id, name: name)
      // Empty gives the tool's own title back, which the next state brings.
      if !name.isEmpty, let i = state.agents.firstIndex(where: { $0.id == id }) { state.agents[i].title = name }
    }
  }

  func archive(_ id: String, _ on: Bool) {
    run { [self] c in
      try await c?.mark(agent: id, archived: on)
      if let i = state.agents.firstIndex(where: { $0.id == id }) { state.agents[i].archived = on ? true : nil }
      if on && route.last == id { fresh() }
    }
  }

  func archivedSessions(_ p: CrewProject) -> [Agent] { allSessions(p).filter { $0.archived == true } }
}

/// A name typed where it stands. Return keeps it, Escape or clicking away leaves it.
struct NameField: View {
  @Environment(Desk.self) private var d
  let a: Agent
  @State private var name = ""
  @FocusState private var focus: Bool
  var body: some View {
    TextField("Name", text: $name).textFieldStyle(.plain).focused($focus)
      .onSubmit { d.rename(a.id, name) }
      .onExitCommand { d.renaming = nil }
      .onAppear { name = a.title; focus = true }
      .onChange(of: focus) { was, now in if was && !now { d.renaming = nil } }
      .accessibilityLabel("New name for " + a.title)
  }
}
