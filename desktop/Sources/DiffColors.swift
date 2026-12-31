// Changes that read like code: quiet colours by file type, the words that differ inside a line marked, and
// several lines picked to ask about. No packages; only what is on screen is coloured.
import SwiftUI

enum CodeColors {
  enum Kind { case word, string, comment, number }
  private static let words: Set<String> = [
    "func", "let", "var", "if", "else", "guard", "return", "struct", "class", "enum", "protocol", "extension", "import", "for", "while", "in",
    "switch", "case", "break", "continue", "default", "try", "catch", "throw", "throws", "async", "await", "static", "private", "public", "self",
    "function", "const", "export", "from", "new", "this", "typeof", "interface", "type", "of", "def", "elif", "with", "as", "None", "True", "False",
    "nil", "true", "false", "null", "undefined", "fn", "impl", "use", "pub", "mut", "match", "package", "go", "defer", "then", "fi", "do", "done",
  ]
  private static let hashed: Set<String> = ["py", "sh", "bash", "zsh", "rb", "yml", "yaml", "toml"]
  private static let plain: Set<String> = ["md", "txt", "csv", "log", ""]

  /// The coloured stretches of one line, as offsets in characters.
  static func spans(_ line: String, file: String) -> [(Range<Int>, Kind)] {
    let ext = (file as NSString).pathExtension.lowercased()
    guard !plain.contains(ext), line.count < 500 else { return [] }
    let c = Array(line)
    var out = [(Range<Int>, Kind)]()
    var i = 0
    while i < c.count {
      let start = i
      if (hashed.contains(ext) && c[i] == "#") || (!hashed.contains(ext) && c[i] == "/" && i + 1 < c.count && c[i + 1] == "/") {
        out.append((i..<c.count, .comment))
        break
      }
      if c[i] == "\"" || c[i] == "'" || c[i] == "`" {
        let quote = c[i]
        i += 1
        while i < c.count, c[i] != quote { i += c[i] == "\\" ? 2 : 1 }
        i = min(i + 1, c.count)
        out.append((start..<i, .string))
      } else if c[i].isLetter || c[i] == "_" {
        while i < c.count, c[i].isLetter || c[i].isNumber || c[i] == "_" { i += 1 }
        if words.contains(String(c[start..<i])) { out.append((start..<i, .word)) }
      } else if c[i].isNumber {
        while i < c.count, c[i].isNumber || c[i] == "." { i += 1 }
        out.append((start..<i, .number))
      } else {
        i += 1
      }
    }
    return out
  }

  /// What differs between an old and a new line, by whole words: the stretch in each, or nil when too unlike.
  static func changed(_ old: String, _ new: String) -> (old: Range<Int>, new: Range<Int>)? {
    func pieces(_ s: String) -> [String] {
      var out = [String]()
      for ch in s {
        if let last = out.last?.last, (ch.isLetter || ch.isNumber || ch == "_") && (last.isLetter || last.isNumber || last == "_") { out[out.count - 1].append(ch) }
        else { out.append(String(ch)) }
      }
      return out
    }
    let a = pieces(old), b = pieces(new)
    var head = 0
    while head < a.count, head < b.count, a[head] == b[head] { head += 1 }
    var tail = 0
    while tail < a.count - head, tail < b.count - head, a[a.count - 1 - tail] == b[b.count - 1 - tail] { tail += 1 }
    let same = a[0..<head].joined().count + a[(a.count - tail)...].joined().count
    // Two unlike lines are not marked: everything would be.
    guard old != new, same * 3 >= max(old.count, new.count) else { return nil }
    let from = a[0..<head].joined().count
    return (from..<(old.count - a[(a.count - tail)...].joined().count), from..<(new.count - b[(b.count - tail)...].joined().count))
  }

  /// The changed stretch of every line that has a partner: runs of removed lines against the added ones after.
  static func marks(_ lines: [DiffLine]) -> [Int: Range<Int>] {
    var out = [Int: Range<Int>]()
    var i = 0
    while i < lines.count {
      var minus = [Int](), plus = [Int]()
      while i < lines.count, lines[i].sign == "-" { minus.append(i); i += 1 }
      while i < lines.count, lines[i].sign == "+" { plus.append(i); i += 1 }
      for (m, p) in zip(minus, plus) {
        if let r = changed(lines[m].text, lines[p].text) { out[m] = r.old; out[p] = r.new }
      }
      if minus.isEmpty && plus.isEmpty { i += 1 }
    }
    return out
  }

  static func text(_ line: String, file: String, mark: Range<Int>?, tone: Color) -> AttributedString {
    var a = AttributedString(line)
    func range(_ r: Range<Int>) -> Range<AttributedString.Index>? {
      guard r.lowerBound >= 0, r.upperBound <= a.characters.count, !r.isEmpty else { return nil }
      let from = a.characters.index(a.startIndex, offsetBy: r.lowerBound)
      return from..<a.characters.index(from, offsetBy: r.count)
    }
    for (r, kind) in spans(line, file: file) {
      if let r = range(r) {
        a[r].foregroundColor = switch kind {
        case .word: Color(red: 0.78, green: 0.62, blue: 0.9)
        case .string: Color(red: 0.62, green: 0.79, blue: 0.56)
        case .comment: Color(white: 0.52)
        case .number: Color(red: 0.9, green: 0.7, blue: 0.45)
        }
      }
    }
    if let mark, let r = range(mark) { a[r].backgroundColor = tone.opacity(0.28) }
    return a
  }
}

/// One file's lines. A click picks a line, a shift click the stretch to it; then "Ask about this".
struct DiffLines: View {
  @Environment(Desk.self) private var d
  let agent: String?
  let path: String
  let lines: [DiffLine]
  @State private var picked: ClosedRange<Int>?

  var body: some View {
    let marks = CodeColors.marks(lines)
    LazyVStack(alignment: .leading, spacing: 1) {
      ForEach(Array(lines.enumerated()), id: \.offset) { i, line in row(i, line, marks[i]) }
    }
    if let picked, let agent, picked.upperBound < lines.count {
      HStack(spacing: 8) {
        Button("Ask about this") { ask(agent, picked) }.chip().disabled(d.busy)
        Text(picked.count == 1 ? "1 line" : "\(picked.count) lines").foregroundStyle(Theme.dim).font(.ui(size: 12))
      }
    }
  }

  private func row(_ i: Int, _ line: DiffLine, _ mark: Range<Int>?) -> some View {
    let tone = line.sign == "+" ? Theme.green : line.sign == "-" ? Theme.red : Theme.paper
    let selection = picked.flatMap { $0.contains(i) && $0.upperBound < lines.count ? $0 : nil }
    let on = selection != nil
    return HStack(alignment: .firstTextBaseline, spacing: 8) {
      Text(line.sign == "-" ? "−" : line.sign).foregroundStyle(tone)
      Text(CodeColors.text(line.text, file: path, mark: mark, tone: tone)).foregroundStyle(Theme.paper)
    }.font(.ui(size: 12, design: .monospaced)).padding(.horizontal, 8).padding(.vertical, 3).frame(maxWidth: .infinity, alignment: .leading)
      .background(tone.opacity(on ? 0.22 : line.sign == " " ? 0 : 0.08)).contentShape(Rectangle())
      .onTapGesture {
        if NSEvent.modifierFlags.contains(.shift), let p = picked { picked = min(p.lowerBound, i)...max(p.upperBound, i) }
        else { picked = picked == i...i ? nil : i...i }
      }
      .contextMenu {
        Button("Copy line") { Clipboard.copy(line.text) }
        if let agent { Button("Ask about this") { ask(agent, selection ?? i...i) }.disabled(d.busy) }
      }
      .accessibilityElement(children: .combine).accessibilityAddTraits(on ? .isSelected : [])
      .accessibilityAction(named: "Ask about this") { if let agent, !d.busy { ask(agent, i...i) } }
  }

  /// One line goes as the field's own line card; several as a quoted block to write under.
  private func ask(_ agent: String, _ r: ClosedRange<Int>) {
    if r.count == 1 { d.draftLines[agent] = DraftLine(path: path, line: lines[r.lowerBound]) }
    else {
      let quote = lines[r].map { $0.sign + " " + $0.text }.joined(separator: "\n")
      d.drafts[agent] = [d.drafts[agent] ?? "", "About \(path):\n```diff\n\(quote)\n```\n"].filter { !$0.isEmpty }.joined(separator: "\n")
      d.focusField += 1
    }
    picked = nil
    d.inspector = nil
  }
}
