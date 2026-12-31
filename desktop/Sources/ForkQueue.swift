import SwiftUI

extension Desk {
  /// From any message, or only from the end, as the tool allows.
  nonisolated static func canFork(_ a: Agent, last: Bool) -> Bool { a.canFork == "any" || (a.canFork == "end" && last) }

  /// A second chat from here. It opens as soon as the server names it; the first one goes on.
  func fork(_ a: Agent, from message: String? = nil) {
    guard forking == nil else { return }
    forking = a.id
    let request = UUID()
    Task {
      defer { forking = nil }
      do {
        if demo {
          var copy = a
          copy.id = UUID().uuidString; copy.forkedFrom = a.id; copy.state = .idle; copy.approvalId = nil
          state.agents.append(copy)
          chats[copy.id] = chats[a.id].map { Chat(agent: copy.id, messages: $0.messages) }
          open(copy.id)
          return
        }
        guard let client else { throw CrewError(message: "Not connected to Crew.") }
        let job = try await client.fork(agent: a.id, messageId: message, requestId: request)
        var since = "0"
        for _ in 0..<120 {
          let result = try await client.job(id: job, since: since, wait: 10)
          if result.state == "failed" { throw CrewError(message: result.error ?? "It could not be forked.") }
          if let id = result.agentId, !id.isEmpty {
            if route.last == a.id { open(id) }
            return
          }
          if result.state == "done" { throw CrewError(message: "The fork shows up under its project in a moment.") }
          since = result.rev ?? String(result.lines.count)
          try await Task.sleep(for: .milliseconds(500))
        }
      } catch { self.error = error.localizedDescription }
    }
  }

  /// The long poll may already have shown this id before the send reply arrived.
  func showWaiting(_ message: OutgoingMessage) {
    var chat = chats[message.chat] ?? Chat(agent: message.chat, messages: [])
    var rows = chat.queued ?? []
    let id = message.id.uuidString
    if let index = rows.firstIndex(where: { $0.id == id }) {
      if rows[index].names == nil { rows[index].localFiles = message.files }
    } else {
      rows.append(QueuedMessage(id: id, text: message.text, at: Int(message.at.timeIntervalSince1970 * 1000),
                                files: message.files.count, localFiles: message.files))
      chat.rev = nil
    }
    chat.queued = rows
    chats[message.chat] = chat
  }

  func sendNow(_ waiting: QueuedMessage, in a: Agent) async throws {
    guard let client else { throw CrewError(message: "Not connected to Crew.") }
    let _: SendResult = try await client.post("v1/queue", json: QueueSend(agent: a.id, id: waiting.id, interrupt: a.canSteer != true), timeout: 180)
    chats[a.id]?.queued?.removeAll { $0.id == waiting.id }
  }

  func unqueue(_ waiting: QueuedMessage, in a: Agent, change: Bool) async throws {
    guard let client else { throw CrewError(message: "Not connected to Crew.") }
    // Fetch every original before withdrawing anything. A failed fetch leaves the row intact.
    let originals = change ? try await waiting.originals { index in
      try await client.get("v1/queue/file", query: [
        .init(name: "agent", value: a.id), .init(name: "id", value: waiting.id), .init(name: "index", value: String(index))
      ], timeout: 90)
    } : []
    let combined = (files[a.id] ?? []) + originals
    guard !change || (combined.count <= Attachment.maxCount && combined.reduce(0, { $0 + $1.data.count }) <= Attachment.maxBytes)
    else { throw CrewError(message: "Make room in the draft first. It can hold four files up to 20 MB total.") }
    try await client.queue(agent: a.id, id: waiting.id, remove: true, edit: change)
    chats[a.id]?.queued?.removeAll { $0.id == waiting.id }
    if change { restore(waiting, originals: originals, in: a) }
  }

  func restore(_ waiting: QueuedMessage, originals: [Attachment], in a: Agent) {
    files[a.id, default: []].append(contentsOf: originals)
    again(waiting.text, in: a, send: false)
  }
}

/// What waits on the server for the answer to end.
struct QueuedList: View {
  @Environment(Desk.self) private var d
  let a: Agent

  var body: some View {
    ForEach(d.chats[a.id]?.queued ?? []) { q in
      WaitingRow(a: a, q: q)
    }
  }
}

/// Where this chat came from, and the way back.
struct ForkedLine: View {
  @Environment(Desk.self) private var d
  let from: String
  var body: some View {
    Button { d.open(from) } label: {
      Text("Forked from " + (d.state.agents.first { $0.id == from }?.title ?? "an earlier chat") + " ›")
        .font(.ui(size: 12)).foregroundStyle(Theme.dim).frame(maxWidth: .infinity).contentShape(Rectangle())
    }
  }
}
