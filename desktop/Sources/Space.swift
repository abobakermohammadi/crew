import SwiftUI

/// What fills a chat's space, part by part: `GET /v1/chat/space`. The server measures it; `estimated` says so.
struct SpaceParts: Decodable, Equatable, Sendable {
  struct Part: Decodable, Equatable, Sendable { var name: String; var tokens: Double }
  var total: Double
  var max: Double? = nil
  var parts: [Part] = []
  var estimated: Bool? = nil
  var at: Double? = nil

  struct Row: Equatable, Identifiable { var name: String; var tokens: Double; var share: Double?; var id: String { name } }
  /// The server's word "Setup" says little by itself.
  static func shown(_ name: String) -> String { name == "Setup" ? "Tools and setup" : name }
  /// The server's parts, and what is left over as "Free" when the size is known.
  var rows: [Row] {
    let size = max.flatMap { $0 > 0 ? $0 : nil }
    var rows = parts.map { part in Row(name: Self.shown(part.name), tokens: part.tokens, share: size.map { s in part.tokens / s }) }
    if let size, !rows.isEmpty, !parts.contains(where: { $0.name.lowercased().hasPrefix("free") }) {
      let used = Swift.max(total, parts.filter { !Self.held($0.name) }.map(\.tokens).reduce(0, +))
      let left = Swift.max(0, size - used - reserved)
      rows.append(Row(name: "Free", tokens: left, share: left / size))
    }
    return rows
  }
  static func held(_ name: String) -> Bool { name.lowercased().hasPrefix("reserved") }
  var reserved: Double { parts.filter { Self.held($0.name) }.map(\.tokens).reduce(0, +) }
  /// Only when the server says what is held back is it known where the cleanup starts.
  var untilCleanup: Double? {
    guard let max, reserved > 0 else { return nil }
    return Swift.max(0, max - total - reserved)
  }

  /// By the server's name; grey for one it has not named before.
  static func color(_ name: String) -> Color {
    switch name.lowercased() {
    case "files and commands": Color(red: 0.20, green: 0.55, blue: 0.93)
    case "answers": Color(red: 0.03, green: 0.66, blue: 0.53)
    case "your messages": Color(red: 0.84, green: 0.57, blue: 0.04)
    case "tools and plugins", "tools and setup": Color(red: 0.91, green: 0.40, blue: 0.14)
    case "reserved": Color(white: 0.36)
    case "free": Color(white: 0.26)
    default: Color(white: 0.60)
    }
  }
}

extension GatewayClient {
  // Named apart, so a shared `space(agent:)` can arrive beside it.
  func chatSpace(agent: String) async throws -> SpaceParts {
    try await get("v1/chat/space", query: [.init(name: "agent", value: agent)])
  }
}

extension Desk {
  /// Asked when the card opens, also in the middle of an answer, and again after it.
  func loadSpace(_ a: Agent) async {
    if demo {
      if a.id == "0" { spaces[a.id] = Desk.sampleSpace }
      return
    }
    guard let client else { return }
    if let found = try? await client.chatSpace(agent: a.id), !Task.isCancelled { spaces[a.id] = found }
  }
  static let sampleSpace = SpaceParts(total: 531_000, max: 1_000_000, parts: [
    .init(name: "Setup", tokens: 141_000), .init(name: "Files and commands", tokens: 266_000),
    .init(name: "Answers", tokens: 38_000), .init(name: "Your messages", tokens: 86_000),
  ], estimated: true)
}

/// The card: how full, and the parts in their colours.
struct SpaceCard: View {
  @Environment(Desk.self) private var d
  @Environment(\.accessibilityReduceMotion) private var still
  let a: Agent
  var size = CardSize.normal
  @State private var asked = false

  var body: some View {
    let space = d.spaces[a.id]
    let total = space?.total ?? a.context?.used ?? 0
    let most = (space?.max ?? a.context?.max).flatMap { $0 > 0 ? $0 : nil }
    let rows = space?.rows ?? []
    let about = space?.estimated == true ? "About " : ""
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        if let most {
          Text(about + "\(Int(min(1, total / most) * 100))% used")
          Spacer()
          Text("\(Self.short(total)) of \(Self.short(most))").foregroundStyle(Theme.dim)
        } else {
          Text(about + "\(Self.short(total)) used")
          Spacer()
        }
      }.monospacedDigit()
      if let most {
        GeometryReader { g in
          HStack(spacing: 1) {
            // Without parts it is one bar.
            ForEach(rows.isEmpty ? [SpaceParts.Row(name: "Files and commands", tokens: total, share: total / most)] : rows.filter { $0.name != "Free" }) { row in
              SpaceParts.color(row.name).frame(width: max(2, g.size.width * min(1, row.share ?? 0)))
            }
            Spacer(minLength: 0)
          }.background(Theme.paper.opacity(0.1)).clipShape(Capsule())
        }.frame(height: Look.s(5)).accessibilityHidden(true)
      }
      // Claude's parts take a moment: their room is held, so the card never jumps.
      if !rows.isEmpty || (a.kind == .claude && !asked) {
        VStack(spacing: 0) {
          ForEach(rows) { row in
            HStack(spacing: 8) {
              RoundedRectangle(cornerRadius: 3).fill(SpaceParts.color(row.name)).frame(width: Look.s(9), height: Look.s(9)).accessibilityHidden(true)
              Text(row.name).lineLimit(1)
              Spacer(minLength: 6)
              Text(Self.short(row.tokens)).foregroundStyle(Theme.dim)
              if let share = row.share { Text(String(format: "%.1f%%", share * 100)).frame(width: Look.s(46), alignment: .trailing) }
            }.monospacedDigit().frame(height: Look.s(24)).accessibilityElement(children: .combine)
          }
        }.frame(maxWidth: .infinity, minHeight: Look.s(24) * 5, alignment: .top)
          .animation(still ? nil : .easeOut(duration: 0.2), value: rows)
      }
      if let left = space?.untilCleanup { Text("\(Self.short(left)) until cleanup").foregroundStyle(Theme.dim) }
      if size == .big && space?.estimated == true { Text("The parts are estimated.").foregroundStyle(Theme.dim) }
      if d.canMakeRoom(a) { Button("Make room") { d.makeRoom(a) }.help("Shortens the chat so far and goes on with a summary") }
    }
    .task(id: [a.id, a.state == .working ? "working" : d.chats[a.id]?.messages.last?.id ?? ""]) {
      await d.loadSpace(a)
      asked = true
      // A long answer fills the chat while it runs.
      while a.state == .working, !Task.isCancelled {
        try? await Task.sleep(for: .seconds(90))
        if !Task.isCancelled { await d.loadSpace(a) }
      }
    }
  }

  static func short(_ n: Double) -> String {
    n >= 1_000_000 ? "\((n / 100_000).rounded() / 10)M".replacingOccurrences(of: ".0M", with: "M") : n >= 1000 ? "\(Int(n / 1000))K" : "\(Int(n))"
  }
}
