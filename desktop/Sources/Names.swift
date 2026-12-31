import Foundation

/// A chat started from a task file is named after the task, not after the instruction.
/// Plain sentences and the tool's own titles stay as they are.
enum ShortName {
  private static let pointer = try! NSRegularExpression(
    pattern: #"^\s*(?:please\s+)?(?:read|follow|open|do|execute)\s+["'`]?([^\s"'`]+?\.md)\b["'`]?(?:\s+in\s+(?:this|the)\s+repo(?:sitory)?\b)?\s*(?:[.!…]*\s*$|,?\s*(?:and|then)\s+(?:then\s+)?(?:do|follow|carry\s+out|execute|build|implement)\b.*$)"#,
    options: [.caseInsensitive, .dotMatchesLineSeparators])

  static func of(_ title: String) -> String {
    let all = NSRange(title.startIndex..., in: title)
    guard let hit = pointer.firstMatch(in: title, range: all), let range = Range(hit.range(at: 1), in: title) else { return title }
    let stem = ((String(title[range]) as NSString).lastPathComponent as NSString).deletingPathExtension
    var words = stem.split { $0 == "-" || $0 == "_" || $0 == "." }.map { $0.lowercased() }
    words.removeAll { $0 == "task" }
    guard let first = words.first else { return title }
    words[0] = first.prefix(1).uppercased() + first.dropFirst()
    return words.joined(separator: " ")
  }
}
