// On top of the changes: all of them or one turn's, and the one Commit button. Commit only ever happens on
// the owner's click, with the listed files; nothing is pushed.
import SwiftUI

struct TurnChanges: Decodable, Identifiable, Hashable, Sendable { var id: String; var at: Int; var text: String; var files: Int }
struct CommitFile: Decodable, Hashable, Sendable { var path: String; var status: String; var why: String? = nil }
struct CommitPlan: Decodable, Sendable { var files: [CommitFile]; var message: String }

extension GatewayClient {
  func turns(agent: String) async throws -> [TurnChanges] {
    struct Reply: Decodable { var turns: [TurnChanges] }
    let r: Reply = try await get("v1/chat/turns", query: [.init(name: "agent", value: agent)], timeout: 30)
    return r.turns
  }
  func turnChanges(agent: String, turn: String) async throws -> Changes {
    try await get("v1/chat/turn", query: [.init(name: "agent", value: agent), .init(name: "turn", value: turn)], timeout: 30)
  }
  func commitPlan(agent: String) async throws -> CommitPlan {
    try await get("v1/chat/commit", query: [.init(name: "agent", value: agent)], timeout: 60)
  }
  func commit(agent: String, message: String, files: [String]) async throws -> String {
    struct Body: Encodable { var agent, message: String; var files: [String] }
    struct Reply: Decodable { var commit: String }
    let r: Reply = try await post("v1/chat/commit", json: Body(agent: agent, message: message, files: files), timeout: 120)
    return r.commit
  }
}

struct ChangesBar: View {
  @Environment(Desk.self) private var d
  let agent: String
  @Binding var changes: Changes
  /// Reads everything again (after "All" or a commit).
  let reload: () -> Void
  @State private var turns = [TurnChanges]()
  @State private var turn: TurnChanges?
  @State private var committing = false

  var body: some View {
    HStack(spacing: 8) {
      if !turns.isEmpty {
        Menu {
          Button("All changes") { turn = nil; reload() }
          ForEach(turns) { t in Button("\(t.text.prefix(40))  ·  \(t.files) \(t.files == 1 ? "file" : "files")") { pick(t) } }
        } label: {
          Text(turn.map { String($0.text.prefix(28)) } ?? "All changes").lineLimit(1)
        }.menuStyle(.button).buttonStyle(.plain).fixedSize().accessibilityLabel("Which changes")
      }
      Spacer(minLength: 0)
      if turn == nil && !changes.files.isEmpty {
        Button("Commit…") { committing = true }.chip().popover(isPresented: $committing) { CommitForm(agent: agent) { committing = false; reload() } }
      }
    }.task(id: agent) { turn = nil; turns = (try? await d.client?.turns(agent: agent)) ?? [] }
  }

  private func pick(_ t: TurnChanges) {
    turn = t
    d.run { c in
      if let c { changes = try await c.turnChanges(agent: agent, turn: t.id) }
    }
  }
}

struct CommitForm: View {
  @Environment(Desk.self) private var d
  let agent: String
  let done: () -> Void
  @State private var plan: CommitPlan?
  @State private var message = ""
  @State private var left = Set<String>()
  @State private var trouble = ""
  @State private var made = ""
  @State private var working = false

  private var chosen: [String] { plan?.files.filter { $0.why == nil && !left.contains($0.path) }.map(\.path) ?? [] }

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      if !made.isEmpty {
        Text("Committed \(made)").font(.ui(size: 14, weight: .medium))
        Text("Nothing was pushed.").foregroundStyle(Theme.dim)
      } else if let plan {
        TextField("What the commit is for", text: $message, axis: .vertical).lineLimit(1...5).textFieldStyle(.plain).padding(8).card()
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 4) {
            ForEach(plan.files, id: \.path) { f in
              Toggle(isOn: Binding(get: { f.why == nil && !left.contains(f.path) }, set: { if $0 { left.remove(f.path) } else { left.insert(f.path) } })) {
                VStack(alignment: .leading, spacing: 1) {
                  Text(f.path).lineLimit(1).truncationMode(.middle)
                  if let why = f.why { Text(why).foregroundStyle(Theme.orange) }
                }
              }.toggleStyle(.checkbox).disabled(f.why != nil)
            }
          }
        }.frame(maxHeight: 240)
      } else if trouble.isEmpty {
        ProgressView().controlSize(.small)
      }
      if !trouble.isEmpty { Text(trouble).foregroundStyle(Theme.orange) }
      HStack {
        Spacer()
        Button("Close") { done() }.keyboardShortcut(.cancelAction)
        if made.isEmpty {
          Button("Commit \(chosen.count) \(chosen.count == 1 ? "file" : "files")") { Task { await go() } }
            .disabled(working || chosen.isEmpty || message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
      }
    }.font(.ui(size: 13)).padding(16).frame(width: 380)
      .task {
        if d.snapshot == "commit" {
          plan = CommitPlan(files: [.init(path: "Reader/Photos.swift", status: "modified"), .init(path: "Art/Cover.png", status: "added"), .init(path: ".env", status: "added", why: "Looks like a secret, left out")], message: "Save photos with each story")
          message = plan?.message ?? ""
          return
        }
        do {
          plan = try await d.client?.commitPlan(agent: agent)
          message = plan?.message ?? ""
        } catch { trouble = error.localizedDescription }
      }
  }

  private func go() async {
    working = true
    defer { working = false }
    trouble = ""
    do { made = try await d.client?.commit(agent: agent, message: message, files: chosen) ?? "" }
    catch { trouble = error.localizedDescription }
  }
}
