import SwiftUI

/// The Mac's way of sending, behind the shared outgoing state.
extension Desk: OutgoingRoute {
  func deliver(_ message: OutgoingMessage) async throws -> Bool {
    if message.chat.hasPrefix(Self.roomRoutePrefix) {
      let session = RoomsModel.shared.session(String(message.chat.dropFirst(Self.roomRoutePrefix.count)))
      let words = try await client?.notePrompt(message) ?? message.text
      guard await session.say(words, to: message.to) else { throw CrewError(message: session.error ?? "The room did not take it.") }
      return true
    }
    if demo {
      chats[message.chat, default: Chat(agent: message.chat, messages: [])].messages.append(
        .init(id: message.id.uuidString, role: .you, text: ([message.text] + message.files.map(\.name)).joined(separator: "\n")))
      return true
    }
    guard let client else { throw CrewError(message: "Not connected to Crew.") }
    guard let a = state.agents.first(where: { $0.id == message.chat }), a.canQueue == true || a.canSend || a.state != .working else { throw OutgoingNotYet() }
    do {
      if message.chat == "chief", !message.files.isEmpty { try await client.noteToAlfred(message); return true }
      let result: SendResult
      if message.files.isEmpty {
        result = try await client.send(agent: message.chat, text: message.text, requestId: message.id, steer: false, interrupt: false)
      } else {
        result = try await client.send(agent: message.chat, text: message.text, requestId: message.id, attachments: message.files)
      }
      if result.queued == true { showWaiting(message); return true }
    } catch {
      if error.localizedDescription.contains("open on your Mac") { locked.insert(message.chat) }
      throw error
    }
    return false
  }

  func begin(_ new: NewChat, message: OutgoingMessage, report: @escaping @MainActor (String?, String?) -> Void) async throws -> String? {
    if demo { return demoChat(new, message.text) }
    guard let client else { throw CrewError(message: "Not connected to Crew.") }
    let job: String
    do {
      job = try await client.startSession(project: new.project, place: new.place, pick: new.pick, task: client.notePrompt(message),
                                          confirmCloud: new.confirmCloud, requestId: message.id, mode: new.mode, account: new.account, folder: new.folder)
    } catch let e as CrewError where e.code == "account_out" && e.better != nil {
      offers[message.id] = e.better
      throw e
    }
    var since = "0"
    for _ in 0..<120 {
      let result = try await client.job(id: job, since: since, wait: 10)
      report(result.lines.last?.text, result.agentId)
      if result.state == "failed" { throw CrewError(message: result.error ?? "It did not start.") }
      if result.state == "done" {
        let named = result.agentId.flatMap { $0.isEmpty ? nil : $0 }
        if let mode = new.mode, let named { modes[named] = mode }
        if named == nil { report(new.place == "cloud" ? "Started in the cloud. It shows up under the project." : "Reading…", nil) }
        // So it shows under its project at once.
        if let list = try? await client.projects() { projects = list.projects.filter { Self.isProject($0.name) } }
        return named
      }
      since = result.rev ?? String(result.lines.count)
      try await Task.sleep(for: .milliseconds(500))
    }
    throw CrewError(message: "Still starting. It shows up under the project when it answers.")
  }

  private func demoChat(_ new: NewChat, _ task: String) -> String {
    var a = state.agents[0]
    a.id = UUID().uuidString
    a.harness = new.pick.harness; a.tool = new.tool; a.kind = AgentKind(rawValue: new.pick.harness) ?? .other
    a.model = new.pick.model; a.effort = new.pick.effort
    a.project = new.projectName; a.title = String(task.prefix(45)); a.doing = ""; a.state = .idle; a.canStop = false; a.approvalId = nil
    state.agents.append(a)
    chats[a.id] = Chat(agent: a.id, messages: [ChatMessage(id: "1", role: .you, text: task)])
    return a.id
  }

  /// The new chat's page, at once, with the words in it.
  func startChat(_ new: NewChat, text: String, projectID: String) {
    guard let id = outgoing.start(new, text: text, files: files[Fresh.key] ?? [], known: Set(state.agents.map(\.id))) else { return }
    justSent = (Fresh.key, text, Date())
    drafts[Fresh.key] = ""; files[Fresh.key] = []
    newProject = projectID
    dialOpen.insert(projectID)
    open(id)
  }

  /// The real chat takes over under the same page: nothing jumps, what was typed comes along.
  func took(over provisional: String, by real: String) {
    origins[real] = provisional
    if let words = drafts.removeValue(forKey: provisional) { drafts[real] = words }
    if let added = files.removeValue(forKey: provisional) { files[real] = added }
    route = route.map { $0 == provisional ? real : $0 }
  }
  func noteTakers() { takers.formUnion(state.agents.filter(\.canSend).map(\.id)); takers.formUnion(outgoing.starting.compactMap(\.real)) }
  /// The field never goes away because an answer is on its way.
  func takesWords(_ a: Agent) -> Bool {
    a.canSend || a.parentId == nil && a.state == .working && (takers.contains(a.id) || a.requestId != nil || a.harness == "opencode" || a.tool == "OpenCode")
  }
  /// Every field writes here. A field that goes away (or loses its chat's first id) hands its last words in
  /// once more, after they were sent: those must not come back.
  func type(_ words: String, in chat: String) {
    let key = Outgoing.isProvisional(chat) ? origins.first { $0.value == chat }?.key ?? chat : chat
    if let gone = justSent, gone.chat == key, !words.isEmpty, words == gone.words, (drafts[key] ?? "").isEmpty, Date().timeIntervalSince(gone.at) < 1.5 { return }
    drafts[key] = words
  }
  /// What the page is known by, before and after the id changes.
  func pageID(_ id: String) -> String { origins[id] ?? id }

  /// A chat that is still starting, as every list and page sees it.
  func placeholder(_ id: String) -> Agent? {
    guard let chat = outgoing.starting(id) else { return nil }
    return Agent(id: chat.real ?? chat.id, kind: AgentKind(rawValue: chat.new.pick.harness) ?? .other, tool: chat.new.tool,
                 title: ShortName.of(chat.title), doing: "", project: chat.new.projectName, machine: "", state: .idle,
                 at: Int(chat.at.timeIntervalSince1970 * 1000), canSend: true, canStop: false, approvalId: nil,
                 model: chat.new.pick.model, effort: chat.new.pick.effort, harness: chat.new.pick.harness)
  }

  func userTexts(_ id: String) -> [String] { chats[id]?.messages.filter { $0.role == .you }.map(\.text) ?? [] }

  /// Back into the field, to be changed.
  func edit(_ message: OutgoingMessage) {
    let project = outgoing.starting(message.chat)?.new.project
    guard let back = outgoing.edit(message.id) else { return }
    let key = Outgoing.isProvisional(back.chat) ? Fresh.key : back.chat
    if key == Fresh.key { fresh(projects.first { $0.id == project }) }
    drafts[key] = [back.text, drafts[key] ?? ""].filter { !$0.isEmpty }.joined(separator: "\n")
    if !back.files.isEmpty { files[key] = back.files + (files[key] ?? []) }
  }

  /// Work copies of rooms and Crew's own test folders are not projects.
  nonisolated static func isProject(_ name: String) -> Bool {
    name != "crew-room-test" && !name.hasPrefix("crew-check-")
      && name.range(of: "^r[0-9]+(-(t[0-9]+|read|v[0-9]+|taken-.*))?$", options: .regularExpression) == nil
  }
}

/// What was said and is on its way: in the chat at once, with what is going on below it.
struct OutgoingBubbles: View {
  @Environment(Desk.self) private var d
  let chat: String

  var body: some View {
    // What the server holds in its line is shown there, not twice.
    let held = Set((d.chats[chat]?.queued ?? []).map(\.id))
    let list = d.outgoing.messages(chat).filter { !held.contains($0.id.uuidString) }
    ForEach(Array(list.enumerated()), id: \.element.id) { i, m in
      VStack(alignment: .trailing, spacing: 5) {
        MacLocalPictures(files: m.files, chat: chat, height: 106)
        Text(([m.text] + m.files.filter { !$0.isPicture }.map(\.name)).filter { !$0.isEmpty }.joined(separator: "\n"))
          .font(Look.chat).lineSpacing(Look.leading).textSelection(.enabled).padding(.horizontal, 15).padding(.vertical, 11)
          .background(d.dialLook ? Dial.bubble : Theme.paper.opacity(0.105), in: RoundedRectangle(cornerRadius: 18))
        if case .failed(let why) = m.state {
          HStack(spacing: 10) {
            Text(why).foregroundStyle(Theme.red).fixedSize(horizontal: false, vertical: true)
            if let better = d.offers[m.id], var new = m.new {
              Button("Use \(better.label) (\(better.left)% left)") { new.account = better.id; d.outgoing.retry(m.id, with: new) }
            }
            Button("Try again") { d.outgoing.retry(m.id) }
            Button("Edit") { d.edit(m) }
          }.font(.ui(size: 12))
        } else if m.state == .waiting && i > 0 || m.state == .sending && m.new == nil && d.state.agents.contains(where: { $0.id == chat && !$0.canSend && $0.state == .working }) {
          Text("Goes out after this answer").font(.ui(size: 11)).foregroundStyle(Theme.dim)
        }
      }.padding(.leading, 75).frame(maxWidth: .infinity, alignment: .trailing)
        .accessibilityElement(children: .contain)
    }
    if let starting = d.outgoing.starting(chat), d.chats[chat]?.messages.contains(where: { $0.role != .you }) != true,
       !list.contains(where: { if case .failed = $0.state { true } else { false } }) {
      HStack(spacing: 8) {
        Text(starting.line).lineLimit(1)
        Dots()
      }.font(.system(size: Look.s(14))).foregroundStyle(Theme.dim)
    }
  }
}
