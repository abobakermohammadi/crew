import Foundation

/// Geometry and the message it describes arrive together. Decide using the distance
/// before the new message was laid out, even when the reply fills a whole screen.
struct ReadingPosition {
  private var last: ChatMessage?
  private var nearBottom = true
  private(set) var unread = false

  static func near(_ distance: CGFloat) -> Bool { distance <= 60 }

  mutating func update(last message: ChatMessage?, distance: CGFloat) -> Bool {
    let arrived = message.map { current in
      guard let last, current.id == last.id else { return true }
      return current.text.utf8.count > last.text.utf8.count
        || (current.output?.utf8.count ?? 0) > (last.output?.utf8.count ?? 0)
        || (current.diff?.count ?? 0) > (last.diff?.count ?? 0)
    } ?? false
    last = message
    if arrived && nearBottom {
      resume()
      return true
    }
    nearBottom = Self.near(distance)
    unread = !nearBottom && (unread || arrived)
    return false
  }

  mutating func resume() {
    nearBottom = true
    unread = false
  }
}

/// A local display choice, independent of whether the agent is still waiting.
struct RequestShelf {
  private var ids = Set<String>()
  mutating func putAside(_ id: String) { ids.insert(id) }
  mutating func retain(_ requests: [Approval]) { ids.formIntersection(requests.map(\.id)) }
  mutating func show(_ requests: [Approval]) { ids.subtract(requests.map(\.id)) }
  func visible(_ requests: [Approval]) -> [Approval] { requests.filter { !ids.contains($0.id) } }
}

enum Activity {
  static func summary(_ steps: [ChatMessage]) -> String {
    let fallback = "View activity"
    var read = Set<String>(), edited = Set<String>()
    var commands = 0, tested = false
    var order = [String]()
    let note = { (kind: String) in if !order.contains(kind) { order.append(kind) } }
    for step in steps {
      guard step.role == .tool, step.status == "ok" || step.status == "completed" else { return fallback }
      let text = step.text.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !text.isEmpty else { return fallback }
      let name = step.name?.lowercased()
      switch name {
      case "bash", "shell", "exec_command":
        // Only a known test runner counts as tests.
        if ["swift test", "npm test", "node --test", "pytest", "xcodebuild test", "cargo test", "go test"].contains(where: text.contains) { tested = true; note("test") }
        else { commands += 1; note("run") }
      case "read", "write", "edit", "update", "multiedit":
        let paths = name == "update" ? text.components(separatedBy: ", ") : [text]
        for path in paths {
          guard !path.isEmpty, !path.contains("\n"), !path.hasSuffix("…"), !path.hasSuffix("...") else { return fallback }
          if name == "read" { read.insert(path); note("read") } else { edited.insert(path); note("edit") }
        }
      default: return fallback
      }
    }
    let count = { (n: Int, noun: String) in "\(n) \(noun)" + (n == 1 ? "" : "s") }
    let parts = order.map { kind in
      switch kind {
      case "read": "Read " + count(read.count, "file")
      case "edit": "Edited " + count(edited.count, "file")
      case "run": "Ran " + count(commands, "command")
      default: "Ran the tests"
      }
    }
    guard let first = parts.first else { return fallback }
    return ([first] + parts.dropFirst().map { $0.prefix(1).lowercased() + $0.dropFirst() }).joined(separator: ", ")
  }
}

struct DraftLine: Identifiable, Equatable {
  let id = UUID()
  let path: String
  let line: DiffLine
  var excerpt: String { line.sign + " " + line.text }
  var reference: String { path + "\n" + excerpt }
}
