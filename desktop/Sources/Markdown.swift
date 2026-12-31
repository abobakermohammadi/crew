import SwiftUI

/// Agent text as it is meant to look: headings, lists, code, tables, quotes. Small on purpose.
struct Markdown: View {
  let text: String
  enum Block: Equatable {
    case text(String), heading(Int, String), item(Int, String, String), code(String), quote(String), table([[String]]), line
  }
  // The memo belongs to this turn. A blank line outside a fence commits the prefix.
  @State private var cache = Cache()
  final class Cache {
    private var source: String?
    private var blocks = [Block]()
    private var prefix = [Block]()
    private var offset = 0

    func render(_ text: String) -> [Block] {
      if source == text { return blocks }
      if let source, !text.utf8.starts(with: source.utf8) {
        prefix = []
        offset = 0
      }
      source = text
      let start = text.utf8.index(text.startIndex, offsetBy: offset)
      var boundary = 0, count = 0
      let tail = Markdown.parse(String(text[start...])) { bytes, n in
        boundary = bytes
        count = n
      }
      blocks = prefix + tail
      prefix.append(contentsOf: tail.prefix(count))
      offset += boundary
      return blocks
    }
  }

  var body: some View {
    let blocks = cache.render(text)
    VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(blocks.enumerated()), id: \.offset) { i, block in
        Rendered(b: block).equatable().padding(.top, Look.s(Self.gap(after: i == 0 ? nil : blocks[i - 1], before: block)))
      }
    }.font(Look.chat)
  }

  /// The air between two blocks.
  nonisolated static func gap(after: Block?, before: Block) -> CGFloat {
    guard let after else { return 0 }
    if case .heading = before { return 24 }
    if case .heading = after { return 8 }
    if case .item = after { if case .item = before { return 6 } else { return 20 } }
    // A line that opens in bold starts a section.
    if case .text(let line) = before, line.hasPrefix("**") { return 20 }
    return 11
  }

  private struct Rendered: View, Equatable {
    let b: Block
    var body: some View {
        switch b {
        case .text(let s): Markdown.inline(s).lineSpacing(Look.leading).fixedSize(horizontal: false, vertical: true)
        case .heading(let n, let s): Markdown.inline(s).font(.ui(size: n == 1 ? 18 : n == 2 ? 16 : 14, weight: .semibold))
        case .item(let depth, let mark, let s):
          HStack(alignment: .firstTextBaseline, spacing: 0) {
            Group {
              if mark == "•" { Circle().fill(Theme.paper.opacity(0.7)).frame(width: Look.s(5), height: Look.s(5)).offset(y: -Look.s(2)) }
              else { Text(mark).foregroundStyle(Theme.dim).monospacedDigit() }
            }.frame(minWidth: Look.s(28) - Look.s(10), alignment: .leading).padding(.leading, Look.s(10))
            Markdown.inline(s).lineSpacing(Look.leading).fixedSize(horizontal: false, vertical: true)
          }.padding(.leading, CGFloat(depth) * Look.s(28))
        case .code(let s):
          ScrollView(.horizontal) { Text(verbatim: s).font(.ui(size: 13, design: .monospaced)).padding(12) }
            .scrollIndicators(.never).frame(maxWidth: .infinity, alignment: .leading).background(Theme.paper.opacity(0.06), in: RoundedRectangle(cornerRadius: 10))
            .overlay(alignment: .topTrailing) { CopyButton(text: s, label: "Copy code").buttonStyle(.plain).foregroundStyle(Theme.dim).padding(6) }
        case .quote(let s):
          Markdown.inline(s).foregroundStyle(Theme.dim).padding(.leading, 12).overlay(alignment: .leading) { Rectangle().fill(Theme.paper.opacity(0.2)).frame(width: 2) }
        case .line: Divider()
        case .table(let rows):
          // Cells wrap. Only a table with many columns is wider than the page, and scrolls.
          if (rows.map(\.count).max() ?? 0) > 4 {
            ScrollView(.horizontal) { table(rows, widest: 220) }.scrollIndicators(.never)
          } else { table(rows, widest: nil) }
        }
      }
    private func table(_ rows: [[String]], widest: CGFloat?) -> some View {
      Grid(alignment: .topLeading, horizontalSpacing: 24, verticalSpacing: 10) {
        ForEach(Array(rows.enumerated()), id: \.offset) { i, row in
          GridRow {
            ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
              Markdown.inline(cell).fontWeight(i == 0 ? .semibold : .regular).lineSpacing(Look.leading)
                .fixedSize(horizontal: false, vertical: true).frame(maxWidth: widest, alignment: .leading)
            }
          }
          if i < rows.count - 1 { Divider().gridCellUnsizedAxes(.horizontal) }
        }
      }.font(.system(size: Look.s(13))).padding(.vertical, 4)
    }
  }
  /// Bold, italics, code and links. Links open only when clicked, and only web ones.
  static func inline(_ s: String) -> Text {
    guard var a = try? AttributedString(markdown: s, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)) else { return Text(verbatim: s) }
    for run in a.runs {
      if let link = run.link { if ["http", "https"].contains(link.scheme?.lowercased()) { a[run.range].underlineStyle = .single } else { a[run.range].link = nil } }
      if run.inlinePresentationIntent?.contains(.code) == true { a[run.range].font = .ui(size: 14, design: .monospaced); a[run.range].backgroundColor = Theme.paper.opacity(0.09) }
    }
    MainActor.assumeIsolated { ChatFind.shared.mark(&a) }
    return Text(a)
  }
  nonisolated static func parse(_ text: String, commit: ((Int, Int) -> Void)? = nil) -> [Block] {
    var out = [Block](), para = [String](), code: [String]?, rows = [[String]]()
    func flush() {
      if !para.isEmpty { out.append(.text(para.joined(separator: "\n"))); para = [] }
      if !rows.isEmpty { out.append(.table(rows)); rows = [] }
    }
    var consumed = 0
    for line in text.components(separatedBy: "\n") {
      consumed += line.utf8.count + 1
      let t = line.trimmingCharacters(in: .whitespaces)
      if t.hasPrefix("```") {
        if let c = code { out.append(.code(c.joined(separator: "\n"))); code = nil } else { flush(); code = [] }
        continue
      }
      if code != nil { code!.append(line); continue }
      if t.hasPrefix("|"), t.dropFirst().contains("|") {
        if !para.isEmpty { flush() }
        let cells = t.trimmingCharacters(in: CharacterSet(charactersIn: "|")).components(separatedBy: "|").map { $0.trimmingCharacters(in: .whitespaces) }
        if !cells.allSatisfy({ !$0.isEmpty && $0.allSatisfy { "-: ".contains($0) } }) { rows.append(cells) }
        continue
      }
      if !rows.isEmpty { flush() }
      let depth = min(4, line.prefix { $0 == " " || $0 == "\t" }.count / 2)
      if t.isEmpty {
        flush()
        if consumed <= text.utf8.count { commit?(consumed, out.count) }
      }
      else if ["---", "***", "___"].contains(t) { flush(); out.append(.line) }
      else if let r = t.range(of: "^#{1,6} +", options: .regularExpression) { flush(); out.append(.heading(t[r].filter { $0 == "#" }.count, String(t[r.upperBound...]))) }
      else if let r = t.range(of: "^[-*+•] +", options: .regularExpression) { flush(); out.append(.item(depth, "•", String(t[r.upperBound...]))) }
      else if let r = t.range(of: "^[0-9]{1,3}[.)] +", options: .regularExpression) { flush(); out.append(.item(depth, t[r].trimmingCharacters(in: .whitespaces), String(t[r.upperBound...]))) }
      else if t.hasPrefix(">") { flush(); out.append(.quote(t.drop { $0 == ">" || $0 == " " }.description)) }
      else { para.append(t) }
    }
    // Still being written: show what is there.
    if let c = code { out.append(.code(c.joined(separator: "\n"))) }
    flush()
    return out
  }
}
