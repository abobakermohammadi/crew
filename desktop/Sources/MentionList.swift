import Observation
import SwiftUI

enum MentionKeyResult: Equatable { case ignored, moved, closed, take(MentionFile) }

/// What the field asks after "@", what is on show and which row is picked. Pure, so the keyboard can be tested.
struct MentionState: Equatable {
  static let maxVisible = 8, rowHeight: CGFloat = SlashState.rowHeight, pad: CGFloat = SlashState.pad

  var all: [MentionFile] = []
  var text = ""
  var selected = 0
  var closed = false

  /// The ask at the end of the field: the words after "@", and how many characters the whole ask takes.
  /// A plain ask runs to the next whitespace; `@"…` holds spaces until its closing quote.
  static func ask(in text: String) -> (query: String, length: Int)? {
    var mode = 0 // 0 none, 1 plain, 2 quoted
    var query = "", length = 0
    var word = false
    for c in text {
      switch mode {
      case 0:
        if c == "@" && !word { mode = 1; query = ""; length = 1 }
      case 1:
        if c.isWhitespace { mode = 0; query = ""; length = 0 }
        else if c == "\"" && query.isEmpty { mode = 2; length += 1 }
        else { query.append(c); length += 1 }
      case 2:
        if c == "\"" { mode = 0; query = ""; length = 0 }
        else { query.append(c); length += 1 }
      default: break
      }
      word = c.isLetter || c.isNumber || c == "_"
    }
    return mode == 0 ? nil : (query, length)
  }

  static func query(in text: String) -> String? { ask(in: text)?.query }

  /// Best match first by score; a tie keeps the server's order (recently changed first).
  static func filter(_ all: [MentionFile], _ query: String) -> [MentionFile] {
    let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !needle.isEmpty else { return all }
    return all.enumerated().compactMap { index, file -> (Int, Int, MentionFile)? in
      rank(file, needle).map { ($0, index, file) }
    }.sorted { $0.0 != $1.0 ? $0.0 > $1.0 : $0.1 < $1.1 }.map(\.2)
  }

  /// Higher is a better match. nil when the query is not in the path at all.
  static func rank(_ file: MentionFile, _ query: String) -> Int? {
    let q = query.lowercased()
    let path = file.path.lowercased()
    let name = file.name.lowercased()
    if name == q { return 2000 }
    if name.hasPrefix(q) { return 1800 - min(100, name.count - q.count) }
    if path.split(separator: "/").contains(where: { $0.hasPrefix(q) }) { return 1600 }
    if name.contains(q) { return 1400 - min(100, name.count - q.count) }
    if path.hasPrefix(q) { return 1200 - min(100, path.count - q.count) }
    if path.contains(q) { return 1000 - min(100, path.count - q.count) }
    if let bonus = fuzzy(name, q) { return 700 + bonus }
    if let bonus = fuzzy(path, q) { return 400 + bonus }
    return nil
  }

  /// Every letter of `needle` in order inside `hay`. Consecutive letters and word starts score higher.
  static func fuzzy(_ hay: String, _ needle: String) -> Int? {
    let h = Array(hay), n = Array(needle)
    var at = 0, last = -2, run = 0, score = 0
    for c in n {
      var found = -1
      while at < h.count {
        if h[at] == c { found = at; break }
        at += 1
      }
      if found < 0 { return nil }
      if found == last + 1 { run += 1; score += 4 + run } else { run = 0; score += 1 }
      if found == 0 || h[found - 1] == "/" || h[found - 1] == "_" || h[found - 1] == "-" || h[found - 1] == "." { score += 6 }
      last = found
      at = found + 1
    }
    return min(score, 99)
  }

  var query: String? { closed ? nil : Self.query(in: text) }
  private var found: [MentionFile] { query.map { Self.filter(all, $0) } ?? [] }
  /// At most eight rows, in the order the arrows walk them.
  var results: [MentionFile] { Array(found.prefix(Self.maxVisible)) }
  var visible: Bool { !results.isEmpty }
  var height: CGFloat { Self.pad * 2 + Self.rowHeight * CGFloat(results.count) }

  mutating func type(_ newText: String) {
    guard newText != text else { return }
    let reopened = Self.query(in: text) == nil && Self.query(in: newText) != nil
    text = newText
    selected = 0
    if reopened { closed = false }
  }

  mutating func use(_ names: [MentionFile]) {
    all = names
    selected = min(selected, max(0, results.count - 1))
  }

  mutating func key(_ key: SlashKey) -> MentionKeyResult {
    let list = results
    guard !list.isEmpty else { return .ignored }
    let index = min(max(0, selected), list.count - 1)
    switch key {
    case .up:
      selected = index == 0 ? list.count - 1 : index - 1
      return .moved
    case .down:
      selected = index == list.count - 1 ? 0 : index + 1
      return .moved
    case .escape:
      closed = true
      return .closed
    case .enter, .tab:
      selected = index
      closed = true
      return .take(list[index])
    }
  }

  /// The word put in the field: the relative path, quoted when it has spaces; folders end with "/".
  static func word(_ file: MentionFile) -> String {
    let path = file.isFolder ? file.path + "/" : file.path
    return path.contains(where: \.isWhitespace) ? "@\"\(path)\"" : "@" + path
  }

  /// Replaces the open ask with the chosen word and a space after it; the rest of the words stay.
  static func inserting(_ file: MentionFile, in text: String) -> String {
    let word = Self.word(file)
    if let ask = ask(in: text) {
      return String(text.prefix(text.count - ask.length)) + word + " "
    }
    let lead = text.isEmpty || text.last?.isWhitespace == true ? "" : " "
    return text + lead + word + " "
  }
}

@MainActor @Observable final class MentionModel {
  var state = MentionState()
  private var loadedKey = ""

  var visible: Bool { state.visible }
  func sync(_ text: String) { state.type(text) }

  /// Names are read when "@" opens the list (and again each time it opens); while the server is away the list stays empty.
  func load(text: String, project: String? = nil, agent: String? = nil, client: GatewayClient?, demo: Bool = false) async {
    sync(text)
    guard !demo, let client else {
      state.all = demo ? Snapshots.files : []
      loadedKey = ""
      return
    }
    guard MentionState.query(in: text) != nil else { return }
    let agentID = agent?.isEmpty == false ? agent : nil
    let projectID = project?.isEmpty == false ? project : nil
    guard agentID != nil || projectID != nil else {
      state.all = []
      loadedKey = ""
      return
    }
    let key = [agentID ?? "", projectID ?? ""].joined(separator: "\u{1}")
    if key != loadedKey {
      loadedKey = key
      state.use([])
    }
    do {
      let reply = try await client.mentionFiles(agent: agentID, project: agentID == nil ? projectID : nil)
      try Task.checkCancellation()
      guard key == loadedKey else { return }
      state.use(reply.names)
    } catch {
      guard key == loadedKey else { return }
      state.use([])
      loadedKey = ""
    }
  }

  func choose(_ file: MentionFile, text: String, write: (String) -> Void) {
    state.closed = true
    write(MentionState.inserting(file, in: text))
  }

  @discardableResult
  func key(_ key: SlashKey, text: String, write: @escaping (String) -> Void) -> Bool {
    sync(text)
    switch state.key(key) {
    case .ignored: return false
    case .moved, .closed: return true
    case .take(let file):
      choose(file, text: text, write: write)
      return true
    }
  }

  func handle(_ press: KeyPress, text: String, write: @escaping (String) -> Void) -> KeyPress.Result {
    // Arrow keys arrive marked as number pad keys: only real modifiers count.
    guard press.modifiers.isDisjoint(with: [.command, .option, .control, .shift]) else { return .ignored }
    let key: SlashKey
    if press.key == .upArrow { key = .up }
    else if press.key == .downArrow { key = .down }
    else if press.key == .tab { key = .tab }
    else if press.key == .return { key = .enter }
    else if press.key == .escape { key = .escape }
    else { return .ignored }
    return self.key(key, text: text, write: write) ? .handled : .ignored
  }
}

private struct MentionKeys: ViewModifier {
    let mention: MentionModel
    let text: String
    let write: (String) -> Void

    func body(content: Content) -> some View {
        content.onKeyPress(keys: [.upArrow, .downArrow, .tab, .return, .escape]) { press in
            mention.handle(press, text: text, write: write)
        }
    }
}

/// Floats right above the field, attached to it, so nothing moves and the field keeps the focus.
private struct MentionOverlay: ViewModifier {
    let mention: MentionModel
    let text: String
    let project: String?
    let agent: String?
    let client: GatewayClient?
    let demo: Bool
    let write: (String) -> Void
    @Environment(\.accessibilityReduceMotion) private var still

    private var taskKey: [String] {
        [MentionState.query(in: text) != nil ? "1" : "0", project ?? "", agent ?? "", client == nil || demo ? "0" : "1"]
    }

    func body(content: Content) -> some View {
        content
            .onChange(of: text, initial: true) { _, value in mention.sync(value) }
            .task(id: taskKey) {
                await mention.load(text: text, project: project, agent: agent, client: client, demo: demo)
            }
            .aboveField(mention.visible, still: still) { MentionList(mention: mention, text: text, write: write) }
            .animation(still ? nil : .spring(duration: 0.2, bounce: 0), value: mention.visible)
    }
}

/// The list itself: same raised card, rows and highlight as the slash list. Never more than eight rows.
private struct MentionList: View {
    let mention: MentionModel
    let text: String
    let write: (String) -> Void

    var body: some View {
        let state = mention.state
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(state.results.enumerated()), id: \.element.id) { index, file in
                row(file, index: index)
            }
        }
        .padding(MentionState.pad)
        .font(.ui(size: 13))
        .frame(maxWidth: 380)
        .background(Theme.raised, in: RoundedRectangle(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(Theme.paper.opacity(0.12)))
        .shadow(color: .black.opacity(0.6), radius: 24, y: 10)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Files and folders")
    }

    private func row(_ file: MentionFile, index: Int) -> some View {
        let on = mention.state.selected == index
        return Button(action: { mention.choose(file, text: text, write: write) }) {
            HStack(spacing: 8) {
                Image(systemName: file.isFolder ? "folder" : "doc.text").font(.ui(size: 12))
                    .foregroundStyle(Theme.supporting).frame(width: 16)
                Text(file.name).lineLimit(1)
                Spacer(minLength: 8)
                if !file.parent.isEmpty {
                    Text(file.parent).foregroundStyle(Theme.supporting).lineLimit(1).layoutPriority(-1)
                }
            }
            .padding(.horizontal, 10).frame(height: MentionState.rowHeight)
            .background(Theme.paper.opacity(on ? 0.12 : 0), in: RoundedRectangle(cornerRadius: 8))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .focusable(false)
        .onHover { over in if over { mention.state.selected = index } }
        .accessibilityLabel(file.label)
        .accessibilityHint("Puts the path in the message field")
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

extension View {
    func mentionKeys(_ mention: MentionModel, _ text: String, write: @escaping (String) -> Void) -> some View {
        modifier(MentionKeys(mention: mention, text: text, write: write))
    }
    func mentionList(_ mention: MentionModel, text: String, project: String? = nil, agent: String? = nil, client: GatewayClient?, demo: Bool = false, write: @escaping (String) -> Void) -> some View {
        modifier(MentionOverlay(mention: mention, text: text, project: project, agent: agent, client: client, demo: demo, write: write))
    }
}
