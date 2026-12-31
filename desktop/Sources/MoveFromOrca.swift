// Accounts that still live in Orca can be copied into Crew, one at a time and only on the owner's click.
// The server does the copy and leaves Orca's own as it is; only names and sizes come here.
import SwiftUI

struct AdoptPlan: Decodable, Sendable {
  struct Account: Decodable, Identifiable, Sendable {
    var id: String, label: String
    var bytes: Int? = nil
    var moved: Bool, can: Bool
    var why: String? = nil
    var size: String? { bytes.map { Int64($0).formatted(.byteCount(style: .file)) } }
  }
  var note: String
  var accounts: [Account]
  /// What is still in Orca.
  var offered: [Account] { accounts.filter { !$0.moved } }

  static let sample = AdoptPlan(note: "This copies the account into Crew. The copy in Orca stays as it is. After the move, do not use this account in Orca: two copies of one sign-in can sign each other out.",
    accounts: [.init(id: "3", label: "Studio", bytes: 48_300_000, moved: false, can: true),
               .init(id: "9", label: "Side work", bytes: 1_200_000, moved: false, can: false, why: "A chat of this account is running. Stop it first.")])
}

extension GatewayClient {
  func adoptPlan() async throws -> AdoptPlan { try await get("v1/logins/adopt", timeout: 60) }
  /// A copy of a big folder takes a while.
  func adopt(account: String) async throws {
    struct Body: Encodable { var account: String; var confirm = true }
    struct Reply: Decodable {}
    let _: Reply = try await post("v1/logins/adopt", json: Body(account: account), timeout: 600)
  }
}

struct MoveFromOrca: View {
  @Environment(Desk.self) private var d
  /// An account in the list still belongs to Orca.
  let left: Bool
  let reload: () async -> Void
  @State private var open = false
  @State private var plan: AdoptPlan?
  @State private var trouble = ""
  @State private var errors = [String: String]()
  @State private var moving = Set<String>()
  /// Moved while this page is open: said once more under the list.
  @State private var moved = [String]()
  @State private var asking: AdoptPlan.Account?

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      if left {
        Button { open.toggle() } label: {
          HStack(spacing: 6) {
            Text("Move into Crew")
            Image(systemName: open ? "chevron.down" : "chevron.right").font(.ui(size: 10))
          }.foregroundStyle(Theme.dim).contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityValue(open ? "Open" : "Closed")
        if open { inside }
      }
      ForEach(moved, id: \.self) { Text("\($0): Moved. Open a new chat on it to check.").fixedSize(horizontal: false, vertical: true) }
    }
    .task(id: open) { if open { await load() } }
    .onAppear { if d.snapshot == "accounts-move" { open = true } }
    .alert("Move \(asking?.label ?? "this account") into Crew?", isPresented: Binding { asking != nil } set: { if !$0 { asking = nil } }, presenting: asking) { a in
      Button("Cancel", role: .cancel) {}
      Button("Move") { move(a) }
    } message: { a in
      Text("\(a.label) is copied into Crew. The copy in Orca stays as it is.")
    }
  }

  @ViewBuilder private var inside: some View {
    if let plan {
      ForEach(plan.offered) { a in
        VStack(alignment: .leading, spacing: 4) {
          HStack(spacing: 8) {
            Text(a.label).lineLimit(1)
            if let size = a.size { Text(size).font(.ui(size: 11.5)).foregroundStyle(Theme.dim).monospacedDigit().fixedSize() }
            Spacer(minLength: 8)
            if moving.contains(a.id) { ProgressView().controlSize(.small).accessibilityLabel("Moving " + a.label) }
            else {
              Button("Move") { asking = a }.buttonStyle(.plain).chip().disabled(!a.can).accessibilityLabel("Move " + a.label + " into Crew")
            }
          }
          if let words = errors[a.id] ?? a.why {
            Text(words).font(.ui(size: 11.5)).foregroundStyle(Theme.orange).frame(maxWidth: .infinity, alignment: .trailing).fixedSize(horizontal: false, vertical: true)
          }
        }
      }
      Text(plan.note).font(.ui(size: 11.5)).foregroundStyle(Theme.dim).fixedSize(horizontal: false, vertical: true)
    } else if trouble.isEmpty {
      ProgressView().controlSize(.small)
    }
    if !trouble.isEmpty { Text(trouble).foregroundStyle(Theme.orange).fixedSize(horizontal: false, vertical: true) }
  }

  private func load() async {
    trouble = ""
    if d.demo { plan = .sample; return }
    guard let client = d.client else { trouble = "Not connected to Crew."; return }
    do { plan = try await client.adoptPlan() }
    catch is CancellationError {}
    catch { trouble = error.localizedDescription }
  }

  private func move(_ a: AdoptPlan.Account) {
    guard !d.demo, let client = d.client, !moving.contains(a.id) else { return }
    moving.insert(a.id)
    errors[a.id] = nil
    Task {
      do {
        try await client.adopt(account: a.id)
        moved.append(a.label)
        plan?.accounts.removeAll { $0.id == a.id }
        await reload()
      } catch { errors[a.id] = error.localizedDescription }
      moving.remove(a.id)
    }
  }
}
