import SwiftUI

@MainActor enum Clipboard {
  /// The text as it was written: clean Markdown, nothing added.
  static func copy(_ text: String) {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
  }
}

/// Copies at once and shows a tick for a second.
struct CopyButton: View {
  let text: String
  var label = "Copy"
  @State private var done = false
  var body: some View {
    Button {
      Clipboard.copy(text)
      done = true
    } label: {
      Image(systemName: done ? "checkmark" : "doc.on.doc").font(.system(size: Look.s(12))).frame(width: Look.s(24), height: Look.s(22)).contentShape(Rectangle())
    }.help(done ? "Copied" : label).accessibilityLabel(done ? "Copied" : label)
      .task(id: done) {
        guard done else { return }
        try? await Task.sleep(for: .seconds(1))
        if !Task.isCancelled { done = false }
      }
  }
}

/// What can be done with one message: a quiet row below it on hover, and the same on a right click.
struct MessageActions: ViewModifier {
  @Environment(Desk.self) private var d
  let m: ChatMessage
  let chat: Agent?
  /// The person's words this answer replied to.
  let asked: String?
  @State private var hover = false
  @State private var below = false
  @FocusState private var focus: Bool

  private var mine: Bool { m.role == .you }
  private var forkable: Agent? { chat.flatMap { Desk.canFork($0, last: d.chats[$0.id]?.messages.last?.id == m.id) ? $0 : nil } }
  private var writable: Agent? { chat.flatMap { d.takesWords($0) && $0.openOnMac != true && !d.locked.contains($0.id) ? $0 : nil } }

  func body(content: Content) -> some View {
    content.onHover { hover = $0 }
      .contextMenu {
        Button("Copy") { Clipboard.copy(m.text) }
        if let a = writable {
          if mine { Button("Edit and send again") { d.again(m.text, in: a, send: false) } }
          else if let asked { Button("Try again") { d.again(asked, in: a, send: true) } }
        }
        if let a = forkable { Button("Fork from here") { d.fork(a, from: m.id) } }
      }
      .overlay(alignment: mine ? .bottomTrailing : .bottomLeading) {
        HStack(spacing: 2) {
          CopyButton(text: m.text).focused($focus)
          if let a = forkable { icon("arrow.triangle.branch", "Fork from here") { d.fork(a, from: m.id) } }
          if mine, let a = chat, !a.isChief { UndoTurn(m: m, agent: a.id, near: hover || below) }
          if let a = writable {
            if mine { icon("pencil", "Edit and send again") { d.again(m.text, in: a, send: false) } }
            else if let asked { icon("arrow.clockwise", "Try again") { d.again(asked, in: a, send: true) } }
          }
        }.foregroundStyle(Theme.dim).opacity(hover || below || focus ? 1 : 0.011).onHover { below = $0 }
          .alignmentGuide(.bottom) { $0[.top] }
      }
  }
  private func icon(_ name: String, _ label: String, _ go: @escaping () -> Void) -> some View {
    Button(action: go) { Image(systemName: name).font(.system(size: Look.s(12))).frame(width: Look.s(24), height: Look.s(22)).contentShape(Rectangle()) }
      .help(label).accessibilityLabel(label)
  }
}

extension Desk {
  /// The same words once more: straight away, or into the field to be changed.
  func again(_ text: String, in a: Agent, send: Bool) {
    if send { outgoing.send(text, to: a.id, seen: userTexts(a.id)) }
    else {
      drafts[a.id] = [drafts[a.id] ?? "", text].filter { !$0.isEmpty }.joined(separator: "\n")
      focusField += 1
    }
  }

  func pin(_ id: String) {
    if pinned.contains(id) { pinned.remove(id) } else { pinned.insert(id) }
  }

  /// The line that opens this very chat in a terminal, when its tool has one.
  func copyTerminalCommand(_ id: String) {
    run { [self] c in
      guard let way = try await c?.ways(agent: id).terminal, let line = Ways.line(way) else {
        throw CrewError(message: "This tool gives no command for this chat.")
      }
      Clipboard.copy(line)
    }
  }
}
