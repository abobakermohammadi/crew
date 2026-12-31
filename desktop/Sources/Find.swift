// Command-F in a chat: a small bar, next and previous, how many, the words marked, and folded steps opened
// when the hit is inside. Command-K uses the server to find words in every chat.
import SwiftUI

@MainActor @Observable final class ChatFind {
  static let shared = ChatFind()
  /// The chat the bar is open on.
  var chat: String?
  var word = ""
  var index = 0

  func open(_ chat: String?, word: String = "") {
    self.chat = chat
    self.word = word
    index = 0
  }
  func close() { open(nil) }

  /// The messages holding the word, oldest first.
  nonisolated static func hits(_ word: String, in messages: [ChatMessage]) -> [String] {
    let w = word.trimmingCharacters(in: .whitespaces)
    guard w.count > 1 else { return [] }
    return messages.filter { $0.text.localizedCaseInsensitiveContains(w) }.map(\.id)
  }
  /// The hit shown: 0 is the newest, so typing lands near where one is reading.
  nonisolated static func shown(_ hits: [String], _ index: Int) -> String? {
    hits.isEmpty ? nil : hits[hits.count - 1 - ((index % hits.count) + hits.count) % hits.count]
  }

  /// The found words get a soft ground.
  func mark(_ a: inout AttributedString) {
    let w = word.trimmingCharacters(in: .whitespaces)
    guard chat != nil, w.count > 1 else { return }
    var from = a.startIndex
    while from < a.endIndex, let r = a[from...].range(of: w, options: [.caseInsensitive, .diacriticInsensitive]) {
      a[r].backgroundColor = Theme.orange.opacity(0.35)
      from = r.upperBound
    }
  }
}

struct FindBar: View {
  let hits: [String]
  @Bindable private var find = ChatFind.shared
  @FocusState private var focus: Bool

  var body: some View {
    HStack(spacing: 8) {
      Image(systemName: "magnifyingglass").foregroundStyle(Theme.dim)
      TextField("Find in chat", text: $find.word).textFieldStyle(.plain).focused($focus)
        .onSubmit { find.index += 1 }.onChange(of: find.word) { find.index = 0 }
      Text(hits.isEmpty ? (find.word.count > 1 ? "Nothing" : "") : "\(((find.index % hits.count) + hits.count) % hits.count + 1) of \(hits.count)")
        .foregroundStyle(Theme.dim).monospacedDigit().fixedSize()
      step("chevron.up", "Previous match", 1)
      step("chevron.down", "Next match", -1)
      Button { find.close() } label: { Image(systemName: "xmark").frame(width: 24, height: 22).contentShape(Rectangle()) }
        .keyboardShortcut(.cancelAction).accessibilityLabel("Close find")
    }.font(.ui(size: 13)).padding(.horizontal, 12).frame(maxWidth: 360, minHeight: 34).card()
      .onAppear { focus = true }
  }
  private func step(_ icon: String, _ label: String, _ by: Int) -> some View {
    Button { find.index += by } label: { Image(systemName: icon).frame(width: 24, height: 22).contentShape(Rectangle()) }
      .disabled(hits.count < 2).accessibilityLabel(label).help(label)
  }
}

struct SearchHit: Decodable, Identifiable, Hashable, Sendable {
  var agent: String, title: String, role: String, line: String
  var project: String? = nil, message: String? = nil
  var id: String { agent + (message ?? "") + line }
}

extension GatewayClient {
  /// Words inside chats; a newer search ends the one before it.
  func search(_ q: String) async throws -> [SearchHit] {
    struct Reply: Decodable { var hits: [SearchHit] }
    let reply: Reply = try await get("v1/search", query: [.init(name: "q", value: q)], timeout: 30)
    return reply.hits
  }
}

/// The words found inside chats, under the names in Command-K.
struct FoundInChats: View {
  @Environment(Desk.self) private var d
  let q: String
  @State private var found: [SearchHit] = []
  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      if !found.isEmpty { Text("In chats").foregroundStyle(Theme.dim).font(.ui(size: 12)) }
      ForEach(found) { h in
        Button {
          d.open(h.agent)
          ChatFind.shared.open(h.agent, word: q)
        } label: {
          VStack(alignment: .leading, spacing: 2) {
            Text(h.title).lineLimit(1)
            Text(h.line).lineLimit(1).foregroundStyle(Theme.dim).font(.ui(size: 12))
          }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
        }.buttonStyle(.plain)
      }
    }.task(id: q) {
      guard q.count > 1 else { found = []; return }
      try? await Task.sleep(for: .milliseconds(300))
      guard !Task.isCancelled, let hits = try? await d.client?.search(q), !Task.isCancelled else { return }
      found = hits
    }
  }
}
