import SwiftUI

/// One entry per account, wherever limits are shown: four Codex accounts are four entries. A tool that has no
/// accounts of its own in Crew is one entry with what the tool itself says.
struct AccountLimit: Identifiable, Equatable {
  let id: String, tool: String, label: String
  var windows: [LimitWindow] = []
  var why: String?
  /// "Codex" alone, or "Codex, name" when there is an account to name.
  var title: String { label.isEmpty ? tool.capitalized : tool.capitalized + ", " + label }
  var worst: Double { windows.map(\.used).max() ?? 0 }

  static func all(_ limits: [ToolLimit], _ logins: [LoginAccount]) -> [AccountLimit] {
    ["claude", "codex", "antigravity"].flatMap { tool -> [AccountLimit] in
      let limit = limits.first { $0.id.lowercased() == tool }
      let own = logins.filter { $0.tool == tool }
      guard !own.isEmpty else { return [AccountLimit(id: tool, tool: tool, label: "", windows: limit?.windows ?? [], why: limit?.why)] }
      return own.enumerated().map { i, a in
        // Shortened addresses can look the same: then the number tells them apart.
        let twin = own.filter { $0.label == a.label }.count > 1
        return AccountLimit(id: a.id, tool: tool, label: twin ? "\(a.label) \(i + 1)" : a.label, windows: a.windows, why: a.signedIn ? "Limits not read yet" : "Signed out")
      }
    }
  }
}

/// Starts a sign-in right away and shows it on the accounts page, wherever the button stands.
struct AddAccountButton: View {
  @Environment(Desk.self) private var d
  @State private var busy = false
  @State private var error = ""
  var body: some View {
    HStack(spacing: 10) {
      if !error.isEmpty { Text(error).font(.ui(size: 12)).foregroundStyle(Theme.orange).lineLimit(2) }
      Menu {
        ForEach(Logins.tools, id: \.0) { tool, title in Button(title) { add(tool) } }
      } label: {
        Label("Add account", systemImage: "plus")
      }.menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize().chip().disabled(busy)
        .help("Sign in to one more account in the browser")
    }
  }
  private func add(_ tool: String) {
    guard !d.demo, let client = d.client else { return }
    busy = true
    error = ""
    Task {
      defer { busy = false }
      do {
        d.logins = try await client.logins(LoginChange(what: "add", tool: tool)).accounts
        d.settings = .accounts
      } catch { self.error = error.localizedDescription }
    }
  }
}
