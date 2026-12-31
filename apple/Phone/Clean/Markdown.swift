import SwiftUI

/// Agent text as it is meant to look: headings, lists, code, tables, quotes. The Mac app's renderer (desktop/Sources/Markdown.swift), with type that follows the text size.
struct Markdown: View {
  let text: String
  /// A new answer comes in line by line; history just stands there.
  var arriving = false
  enum Block: Equatable {
    case text(String), heading(Int, String), item(Int, String, String), code(String), quote(String), table([[String]]), line
  }
  /// Added between lines, so 16 point text sits about 23 points apart.
  @ScaledMetric(relativeTo: .callout) private var leading: CGFloat = 4
  var body: some View {
    let blocks = Self.parse(text)
    VStack(alignment: .leading, spacing: 0) {
      // One view per block: while a reply grows, only the unfinished tail has anything new to draw.
      ForEach(Array(blocks.enumerated()), id: \.offset) { i, b in
        Piece(block: b).padding(.top, i == 0 ? 0 : Self.gap(blocks[i - 1], b))
          .modifier(Arrive(on: arriving, delay: Double(min(i, 12)) * 0.06))
      }
    }
    .font(Dial.text(.body))
    .lineSpacing(leading)
  }
  /// Clear gaps between paragraphs, close list items, more air after a list and before a heading.
  private static func gap(_ a: Block, _ b: Block) -> CGFloat {
    if case .heading = b { return 24 }
    if case .heading = a { return 8 }
    if case .item = a { if case .item = b { return 7 }; return 20 }
    if case .text(let s) = b, s.hasPrefix("**") { return 20 }
    return 12
  }
  private struct Piece: View {
    let block: Block
    var body: some View {
        switch block {
        case .text(let s): Markdown.inline(s).fixedSize(horizontal: false, vertical: true)
        case .heading(let n, let s): Markdown.inline(s).font(n == 1 ? .title2.weight(.semibold) : n == 2 ? .title3.weight(.semibold) : .headline)
        case .item(let depth, let mark, let s):
          HStack(alignment: .firstTextBaseline, spacing: 9) {
            if mark == "•" {
              // A real round bullet, as large as the Mac's.
              Circle().fill(Dial.ink).frame(width: 6, height: 6).alignmentGuide(.firstTextBaseline) { $0.height + 3 }.accessibilityHidden(true)
            } else {
              Text(mark).foregroundStyle(Clean.dim).monospacedDigit()
            }
            Markdown.inline(s).fixedSize(horizontal: false, vertical: true)
          }.padding(.leading, 4 + CGFloat(depth) * 20)
        case .code(let s):
          ScrollView(.horizontal) { Text(verbatim: s).font(.system(.footnote, design: .monospaced)).padding(12).textSelection(.enabled) }
            .scrollIndicators(.never).frame(maxWidth: .infinity, alignment: .leading).background(Dial.ink.opacity(0.06), in: RoundedRectangle(cornerRadius: 10))
            .overlay(alignment: .topTrailing) {
              Button { UIPasteboard.general.string = s } label: {
                Image(systemName: "doc.on.doc").font(Dial.text(.footnote)).foregroundStyle(Clean.dim).frame(width: 36, height: 36)
              }.accessibilityLabel("Copy code")
            }
        case .quote(let s):
          Markdown.inline(s).foregroundStyle(Clean.dim).padding(.leading, 12).overlay(alignment: .leading) { Rectangle().fill(Dial.ink.opacity(0.2)).frame(width: 2) }
        case .line: Rectangle().fill(Dial.line).frame(height: 1)
        case .table(let rows):
          ScrollView(.horizontal) {
            Grid(alignment: .leading, horizontalSpacing: 22, verticalSpacing: 9) {
              ForEach(Array(rows.enumerated()), id: \.offset) { i, row in
                GridRow { ForEach(Array(row.enumerated()), id: \.offset) { _, cell in Markdown.inline(cell).fontWeight(i == 0 ? .semibold : .regular) } }
                if i < rows.count - 1 { Divider().gridCellUnsizedAxes(.horizontal) }
              }
            }.font(Dial.text(.subheadline)).padding(12)
          }.scrollIndicators(.never)
        }
    }
  }
  /// Bold, italics, code and links. Links open only when tapped, and only web ones.
  static func inline(_ s: String) -> Text {
    guard var a = try? AttributedString(markdown: s, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)) else { return Text(verbatim: s) }
    for run in a.runs {
      if let link = run.link { if ["http", "https"].contains(link.scheme?.lowercased()) { a[run.range].underlineStyle = .single } else { a[run.range].link = nil } }
      if run.inlinePresentationIntent?.contains(.code) == true { a[run.range].font = .system(.subheadline, design: .monospaced); a[run.range].backgroundColor = Dial.ink.opacity(0.09) }
    }
    return Text(a)
  }
  static func parse(_ text: String) -> [Block] {
    var out = [Block](), para = [String](), code: [String]?, rows = [[String]]()
    func flush() {
      if !para.isEmpty { out.append(.text(para.joined(separator: "\n"))); para = [] }
      if !rows.isEmpty { out.append(.table(rows)); rows = [] }
    }
    for line in text.components(separatedBy: "\n") {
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
      if t.isEmpty { flush() }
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

private struct Arrive: ViewModifier {
  var on: Bool
  var delay: Double
  @Environment(\.accessibilityReduceMotion) private var still
  @State private var shown = false
  func body(content: Content) -> some View {
    content
      .opacity(!on || shown ? 1 : 0)
      .offset(y: !on || shown || still ? 0 : 6)
      .onAppear {
        guard on, !shown else { return }
        withAnimation(.timingCurve(0.23, 1, 0.32, 1, duration: 0.25).delay(delay)) { shown = true }
      }
  }
}
