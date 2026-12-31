import SwiftUI

/// The toolbar button that opens the accounts. `AccountsButton()` is all another view needs.
struct AccountsButton: View {
  @Environment(Desk.self) private var d
  @State private var open = false
  var body: some View {
    Button { open = true } label: { Image(systemName: "person.2").foregroundStyle(Theme.dim).padding(6) }
      .buttonStyle(.plain).help("Codex and Claude accounts").accessibilityLabel("Accounts")
      .sheet(isPresented: $open) {
        VStack(spacing: 0) {
          ScrollView { AccountsPage().padding(28) }
          HStack { Spacer(); Button("Done") { open = false }.keyboardShortcut(.cancelAction) }.padding(16)
        }.frame(width: 520, height: 560).background(Theme.raised).environment(d)
      }
  }
}

/// Every Codex and Claude account in one calm list. Signing in happens in the browser, never in here.
struct AccountsPage: View {
  @Environment(Desk.self) private var d
  @Environment(\.accessibilityReduceMotion) private var still
  @State private var list: Logins?
  @State private var error = ""
  @State private var busy = false
  @State private var renaming: LoginAccount?
  @State private var removing: LoginAccount?
  @State private var name = ""

  static let sample = Logins(accounts: [
    LoginAccount(id: "1", tool: "codex", label: "Team Berlin", name: "Team Berlin", state: "ok", signedIn: true, email: "an…@team.com", color: "orange",
      windows: [.init(name: "5h", used: 34), .init(name: "week", used: 61)]),
    LoginAccount(id: "2", tool: "claude", label: "bo…@studio.com", name: "", state: "low", signedIn: true, color: "blue",
      windows: [.init(name: "5h", used: 88), .init(name: "week", used: 20)]),
    LoginAccount(id: "3", tool: "codex", label: "ali…@gmail.com", name: "", state: "out", signedIn: true, color: "green",
      windows: [.init(name: "5h", used: 97), .init(name: "week", used: 40)], source: "orca", resumeAt: Int(Date.now.timeIntervalSince1970 * 1000) + 3_600_000),
  ], pending: [], defaults: .init(codex: "auto", claude: "auto"))

  var body: some View {
    VStack(alignment: .leading, spacing: 24) {
      Text("Accounts").font(.ui(size: 22, weight: .semibold, design: d.cli ? .monospaced : .rounded))
      if let list {
        ForEach(Logins.tools, id: \.0) { tool, title in
          let accounts = list.accounts.filter { $0.tool == tool }
          let pending = list.pending.filter { $0.tool == tool && $0.state != "signed_in" }
          if !accounts.isEmpty || !pending.isEmpty || list.gone(tool) {
            VStack(alignment: .leading, spacing: 0) {
              Text(title).fontWeight(.semibold).padding(.bottom, 6).accessibilityAddTraits(.isHeader)
              if list.gone(tool) {
                HStack {
                  Text("The account you fixed is gone.").foregroundStyle(Theme.orange)
                  Button("Use automatic") { change(LoginChange(what: "default", tool: tool, account: "auto")) }.buttonStyle(.plain).chip()
                }.padding(.bottom, 8)
              }
              ForEach(accounts) { a in
                Rectangle().fill(Theme.paper.opacity(0.08)).frame(height: 1)
                row(a, fixed: list.fixed(a))
              }
              ForEach(pending) { p in
                Rectangle().fill(Theme.paper.opacity(0.08)).frame(height: 1)
                waiting(p)
              }
            }
          }
        }
        if list.accounts.isEmpty && list.pending.isEmpty {
          Text("No accounts yet. Add one, sign in in the browser, done.").foregroundStyle(Theme.dim)
        }
        if let hidden = list.hidden, !hidden.isEmpty {
          VStack(alignment: .leading, spacing: 0) {
            Text("Hidden").fontWeight(.semibold).padding(.bottom, 6)
            ForEach(hidden) { a in
              HStack {
                Text(a.label).foregroundStyle(Theme.dim)
                Spacer()
                Button("Show again") { change(LoginChange(what: "show", id: a.id)) }.buttonStyle(.plain).chip().disabled(busy)
              }.padding(.vertical, 6).overlay(alignment: .top) { Rectangle().fill(Theme.paper.opacity(0.08)).frame(height: 1) }
            }
          }
        }
        MoveFromOrca(left: list.accounts.contains { $0.source == "orca" }, reload: load)
        Menu {
          ForEach(Logins.tools, id: \.0) { tool, title in
            Button(title) { change(LoginChange(what: "add", tool: tool)) }
          }
        } label: {
          Label("Add account", systemImage: "plus")
        }.menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize().chip().disabled(busy || list.waiting)
      } else if error.isEmpty {
        ProgressView().controlSize(.small).frame(maxWidth: .infinity)
      }
      if !error.isEmpty { Text(error).foregroundStyle(Theme.orange) }
    }.font(.ui(size: 13.5)).frame(maxWidth: .infinity, alignment: .leading)
      .animation(still ? nil : .spring(duration: 0.2, bounce: 0), value: list?.accounts.map(\.id))
      .whileSeen("accounts") {
        if d.demo { list = Self.sample; return }
        while !Task.isCancelled {
          await load()
          try? await Task.sleep(for: list?.pause ?? .seconds(5))
        }
      }
      .alert("Name this account", isPresented: Binding { renaming != nil } set: { if !$0 { renaming = nil } }, presenting: renaming) { a in
        TextField("Team Berlin", text: $name)
        Button("Cancel", role: .cancel) {}
        Button("Save") { change(LoginChange(what: "rename", id: a.id, name: name)) }
      }
      .alert("Remove this account?", isPresented: Binding { removing != nil } set: { if !$0 { removing = nil } }, presenting: removing) { a in
        Button("Keep", role: .cancel) {}
        Button("Remove", role: .destructive) { change(LoginChange(what: "remove", id: a.id, confirm: true)) }
      } message: { a in
        Text("\(a.label) is signed out on this Mac. Chats made on this account are removed with it.")
      }
  }

  private func row(_ a: LoginAccount, fixed: Bool) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        Circle().fill(Self.color(a.color)).frame(width: 7, height: 7).accessibilityHidden(true)
        Text(a.label)
        if let email = a.email, !a.name.isEmpty { Text(email).font(.ui(size: 11.5)).foregroundStyle(Theme.dim) }
        Spacer(minLength: 8)
        if fixed { Text("Always").font(.ui(size: 11.5)).foregroundStyle(Theme.orange) }
        if !a.signedIn {
          Text("Signed out").font(.ui(size: 11.5)).foregroundStyle(Theme.orange)
        } else if let back = Self.backAt(a.resumeAt) {
          Text(back).font(.ui(size: 11.5)).foregroundStyle(Theme.orange)
        }
        Menu {
          if a.source != nil {
            Button(fixed ? "Back to automatic" : "Use") { change(LoginChange(what: "default", tool: a.tool, account: fixed ? "auto" : a.id)) }
            Button("Name") { name = a.name; renaming = a }
            Button("Hide") { change(LoginChange(what: "hide", id: a.id)) }
          } else {
          Button("Name") { name = a.name; renaming = a }
          Menu("Colour") {
            ForEach(["orange", "blue", "green", "purple", "pink", "gray"], id: \.self) { c in
              Button(c.capitalized) { change(LoginChange(what: "rename", id: a.id, color: c)) }
            }
          }
          Button(fixed ? "Back to automatic" : "Always use this one") {
            change(LoginChange(what: "default", tool: a.tool, account: fixed ? "auto" : a.id))
          }
          if !a.signedIn { Button("Sign in again") { change(LoginChange(what: "add", tool: a.tool, id: a.id)) } }
          Button("Remove", role: .destructive) { removing = a }
          }
        } label: {
          Image(systemName: "ellipsis").foregroundStyle(Theme.dim).frame(width: 30, height: 24).contentShape(Rectangle())
        }.menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize().disabled(busy)
          .accessibilityLabel("Options for " + a.label)
      }
      if let source = a.source { Text(Self.owner(source)).font(.ui(size: 11.5)).foregroundStyle(Theme.dim) }
      ForEach(a.lines, id: \.name) { line in
        HStack(spacing: 10) {
          Text(line.name).frame(width: 74, alignment: .leading)
          Capsule().fill(Theme.paper.opacity(0.09)).frame(height: 3)
            .overlay(alignment: .leading) {
              GeometryReader { g in
                Capsule().fill(line.used >= 95 ? Theme.red : line.used >= 80 ? Theme.orange : Theme.paper.opacity(0.7))
                  .frame(width: g.size.width * min(1, max(0, line.used / 100)))
              }
            }
          Text("\(Int(line.used))%").monospacedDigit().frame(width: 40, alignment: .trailing)
        }.font(.ui(size: 11.5)).foregroundStyle(Theme.dim).accessibilityElement(children: .combine)
      }
      if a.windows.isEmpty && a.signedIn { Text("Limits not read yet").font(.ui(size: 11.5)).foregroundStyle(Theme.dim) }
      if let left = a.left { Text(left).font(.ui(size: 11.5)).foregroundStyle(Theme.dim) }
    }.padding(.vertical, 10)
  }

  private func waiting(_ p: LoginPending) -> some View {
    HStack(spacing: 10) {
      if p.state == "waiting" { ProgressView().controlSize(.small) }
      Text(p.text).foregroundStyle(p.state == "waiting" || p.state == "confirm" ? Theme.paper : Theme.dim)
      if let code = p.code { Text(code).font(.ui(size: 13.5, design: .monospaced)).textSelection(.enabled) }
      Spacer()
      if p.state == "confirm" { Button("Use it") { change(LoginChange(what: "confirm", id: p.id)) }.buttonStyle(.plain).chip() }
      if p.state == "waiting" || p.state == "confirm" { Button("Cancel") { change(LoginChange(what: "cancel", id: p.id)) }.buttonStyle(.plain).chip() }
    }.padding(.vertical, 10)
  }

  static func owner(_ source: String) -> String { source == "orca" ? "Managed by Orca" : "This Mac's own login" }
  /// "Back at 20:16", with the day when it is not today.
  static func backAt(_ ms: Int?, now: Date = .now) -> String? {
    guard let ms else { return nil }
    let at = Date(timeIntervalSince1970: Double(ms) / 1000)
    guard at > now else { return nil }
    let time = at.formatted(date: .omitted, time: .shortened)
    return Calendar.current.isDate(at, inSameDayAs: now) ? "Back at " + time : "Back " + at.formatted(.dateTime.weekday(.abbreviated)) + " at " + time
  }
  static func color(_ name: String?) -> Color {
    switch name {
    case "blue": Theme.blue
    case "green": Theme.green
    case "purple": Color(red: 0.72, green: 0.62, blue: 0.93)
    case "pink": Color(red: 0.93, green: 0.6, blue: 0.75)
    case "gray": Theme.dim
    default: Theme.orange
    }
  }

  private func load() async {
    guard let client = d.client else { return }
    do {
      list = try await client.logins()
      if !busy { error = "" }
    } catch is CancellationError {
    } catch {
      if list == nil { self.error = error.localizedDescription }
    }
  }

  private func change(_ change: LoginChange) {
    guard !d.demo, let client = d.client else { return }
    busy = true
    error = ""
    Task {
      defer { busy = false }
      do { list = try await client.logins(change) } catch { self.error = error.localizedDescription }
    }
  }
}
