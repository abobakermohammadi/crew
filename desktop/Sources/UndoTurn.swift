// "Undo from here" under one's own message: the files that turn and the ones after it changed, listed first,
// put back on a yes, and that can be taken back too. Shown only where the server has something to undo.
import SwiftUI

struct UndoFile: Decodable, Hashable, Sendable { var path: String; var action: String }
struct UndoLook: Decodable, Sendable { var available: Bool; var turn: String? = nil; var files: [UndoFile]? = nil; var kept: [String]? = nil }
struct UndoDone: Decodable, Sendable { var restored: [String]; var kept: [String]; var undo: String }

extension GatewayClient {
  func undoLook(agent: String, text: String, at: Int?) async throws -> UndoLook {
    var query = [URLQueryItem(name: "agent", value: agent), URLQueryItem(name: "text", value: String(text.prefix(300)))]
    if let at { query.append(.init(name: "at", value: String(at))) }
    return try await get("v1/chat/undo", query: query, timeout: 60)
  }
  func undo(agent: String, turn: String) async throws -> UndoDone {
    struct Body: Encodable { var agent, turn: String }
    return try await post("v1/chat/undo", json: Body(agent: agent, turn: turn), timeout: 60)
  }
}

struct UndoTurn: View {
  @Environment(Desk.self) private var d
  let m: ChatMessage
  let agent: String
  /// The pointer is on the message: only then is the server asked.
  let near: Bool
  @State private var look: UndoLook?
  @State private var done: UndoDone?
  @State private var shown = false
  @State private var working = false
  @State private var trouble = ""

  var body: some View {
    Group {
      if look?.available == true || done != nil {
        Button { shown = true } label: {
          Image(systemName: "arrow.uturn.backward").font(.system(size: Look.s(12))).frame(width: Look.s(24), height: Look.s(22)).contentShape(Rectangle())
        }.help("Undo from here").accessibilityLabel("Undo from here")
          .popover(isPresented: $shown) { panel }
      } else if d.snapshot == "undo" {
        panel
      } else {
        // Something must stand here or the question below is never asked.
        Color.clear.frame(width: 0, height: 0)
      }
    }.task(id: near) {
      if d.snapshot == "undo" {
        look = UndoLook(available: false, turn: "t", files: [.init(path: "Reader/Photos.swift", action: "put back"), .init(path: "Art/Cover.png", action: "removed")], kept: ["Reader/StoryView.swift"])
        return
      }
      if near && look == nil && done == nil { await ask() }
    }
  }

  private var panel: some View {
    VStack(alignment: .leading, spacing: 10) {
      if let done {
        Text("\(done.restored.count) \(done.restored.count == 1 ? "file" : "files") put back").font(.ui(size: 14, weight: .medium))
        names(done.kept, "Left as they are, changed since:")
      } else {
        Text("Undo from here?").font(.ui(size: 14, weight: .medium))
        ScrollView {
          VStack(alignment: .leading, spacing: 4) {
            ForEach(look?.files ?? [], id: \.self) { f in
              HStack(spacing: 8) {
                Text(f.path).lineLimit(1).truncationMode(.middle)
                Spacer(minLength: 8)
                Text(f.action).foregroundStyle(Theme.dim)
              }.accessibilityElement(children: .combine)
            }
          }
        }.frame(maxHeight: 220)
        names(look?.kept ?? [], "Stay as they are, changed since:")
      }
      if !trouble.isEmpty { Text(trouble).foregroundStyle(Theme.orange) }
      HStack {
        Spacer()
        Button("Close") { shown = false }.keyboardShortcut(.cancelAction)
        Button(done == nil ? "Undo" : "Put back") { Task { await go() } }.disabled(working)
      }
    }.font(.ui(size: 13)).padding(16).frame(width: 360)
  }

  @ViewBuilder private func names(_ paths: [String], _ title: String) -> some View {
    if !paths.isEmpty {
      VStack(alignment: .leading, spacing: 2) {
        Text(title).foregroundStyle(Theme.dim)
        ForEach(paths.prefix(8), id: \.self) { Text($0).lineLimit(1).truncationMode(.middle) }
        if paths.count > 8 { Text("and \(paths.count - 8) more").foregroundStyle(Theme.dim) }
      }
    }
  }

  private func ask() async {
    look = try? await d.client?.undoLook(agent: agent, text: m.text, at: m.at)
  }

  private func go() async {
    guard let client = d.client, let turn = done?.undo ?? look?.turn else { return }
    working = true
    defer { working = false }
    trouble = ""
    do {
      if done == nil { done = try await client.undo(agent: agent, turn: turn) }
      else { _ = try await client.undo(agent: agent, turn: turn); done = nil; await ask() }
    } catch {
      trouble = error.localizedDescription
      if done == nil { await ask() }
    }
  }
}
