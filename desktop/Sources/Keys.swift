import SwiftUI

/// What the field's keys remember, apart from the words themselves.
@MainActor @Observable final class KeyState {
  /// The quiet line in a chat that says what a key just did.
  private(set) var notes = [String: String]()
  @ObservationIgnored var stopping = Set<String>()
  /// The mode each chat had before it was told to plan.
  @ObservationIgnored var planFrom = [String: String]()
  @ObservationIgnored var escaped: (chat: String, at: Date)?
  /// How far back Up has gone, per chat: 0 is the newest.
  @ObservationIgnored var back = [String: Int]()
  @ObservationIgnored private var fading = [String: Task<Void, Never>]()

  func say(_ words: String, in chat: String) {
    notes[chat] = words
    AccessibilityNotification.Announcement(words).post()
    fading[chat]?.cancel()
    fading[chat] = Task { [weak self] in
      try? await Task.sleep(for: .seconds(4))
      if !Task.isCancelled { self?.notes[chat] = nil }
    }
  }
}

/// Where Command-Return sends the words.
enum FieldWay: Equatable {
  case send, steer, interrupt, queue
  static func choose(running: Bool, canSteer: Bool, canStop: Bool, hasFiles: Bool) -> FieldWay {
    if !running { return .send }
    // Files cannot go into a running turn, and stopping it would lose them.
    if hasFiles { return .queue }
    return canSteer ? .steer : canStop ? .interrupt : .queue
  }
}

/// Up and Down through what was said before.
enum Recall {
  /// nil: the arrow is not ours and moves the caret as ever.
  static func step(_ history: [String], at: Int?, field: String, up: Bool) -> (at: Int?, text: String)? {
    let said = history.reduce(into: [String]()) { if $0.last != $1 { $0.append($1) } }
    let here = at.flatMap { $0 < said.count && said[said.count - 1 - $0] == field ? $0 : nil }
    if here == nil && !field.isEmpty { return nil }
    if up {
      let next = (here ?? -1) + 1
      return next < said.count ? (next, said[said.count - 1 - next]) : nil
    }
    guard let here else { return nil }
    return here == 0 ? (nil, "") : (here - 1, said[said.count - here])
  }

  /// The characters of a key press that belong in the field; nil for commands and arrows.
  static func typed(_ characters: String?, command: Bool) -> String? {
    guard !command, let characters, let first = characters.unicodeScalars.first, !CharacterSet.whitespacesAndNewlines.contains(first),
      characters.unicodeScalars.allSatisfy({ !CharacterSet.controlCharacters.contains($0) && !(0xF700...0xF8FF).contains($0.value) })
    else { return nil }
    return characters
  }
}

extension Desk {
  func commandReturn(_ a: Agent) {
    let now = state.agents.first { $0.id == a.id } ?? a
    let text = draftText(a.id)
    let hasFiles = !(files[a.id] ?? []).isEmpty
    guard hasFiles || !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
    let way = FieldWay.choose(running: now.state == .working && now.openOnMac != true && !locked.contains(a.id),
                              canSteer: now.canSteer == true, canStop: canStop(now), hasFiles: hasFiles)
    if way == .send { return send(a) }
    if way == .queue || (client == nil && !demo) {
      send(a)
      return keys.say("Lined up for after this answer.", in: a.id)
    }
    justSent = (a.id, drafts[a.id] ?? "", Date())
    drafts[a.id] = ""
    draftLines[a.id] = nil
    let request = UUID()
    chats[a.id, default: Chat(agent: a.id, messages: [])].messages.append(.init(id: request.uuidString, role: .you, text: text))
    keys.say(way == .steer ? "Put into the running answer." : "Stopped the answer to send this now.", in: a.id)
    if demo { return }
    Task {
      do {
        let result = try await client?.send(agent: a.id, text: text, requestId: request, steer: way == .steer, interrupt: way == .interrupt)
        // The server has the last word on which way it went.
        if result?.queued == true {
          chats[a.id]?.messages.removeAll { $0.id == request.uuidString }
          keys.say("Lined up for after this answer.", in: a.id)
        } else if result?.interrupted == true {
          keys.say("Stopped the answer to send this now.", in: a.id)
        }
      } catch {
        // Never lost: the words go back into the field.
        chats[a.id]?.messages.removeAll { $0.id == request.uuidString }
        drafts[a.id] = [text, drafts[a.id] ?? ""].filter { !$0.isEmpty }.joined(separator: "\n")
        keys.say("Not sent. Your words are back in the field.", in: a.id)
        self.error = error.localizedDescription
      }
    }
  }

  /// At once, without a question.
  func stopNow(_ a: Agent) {
    guard let now = state.agents.first(where: { $0.id == a.id }), canStop(now), keys.stopping.insert(a.id).inserted else { return }
    keys.say("Stopping…", in: a.id)
    if demo, let i = state.agents.firstIndex(where: { $0.id == a.id }) {
      state.agents[i].canStop = false
      state.agents[i].state = .idle
      keys.stopping.remove(a.id)
      return
    }
    Task {
      defer { keys.stopping.remove(a.id) }
      do {
        guard let client else { throw CrewError(message: "Not connected to Crew.") }
        try await client.stop(agent: a.id)
      } catch { self.error = error.localizedDescription }
    }
  }

  /// The arrow turned into this button: the second half of a double click on Send does not stop.
  func stopClicked(_ a: Agent, now: Date = .init()) {
    if let sent = justSent?.at, now.timeIntervalSince(sent) < 0.5 { return }
    stopNow(a)
  }

  /// Escape closes what is open; twice within a second it stops the running answer.
  func escape(now: Date = .init()) {
    if alfredFloatingOpen { alfredFloatingOpen = false; return }
    // The search bar lies on top: it goes first.
    if let on = ChatFind.shared.chat, on == route.last { return ChatFind.shared.close() }
    guard let chat = route.last.flatMap({ id in state.agents.first { $0.id == id } }), canStop(chat) else { return back() }
    if settings != nil || renaming != nil || pictures != nil || panel != nil || panelOpen {
      keys.escaped = (chat.id, now)
      back()
    } else if let last = keys.escaped, last.chat == chat.id, now.timeIntervalSince(last.at) < 1 {
      keys.escaped = nil
      stopNow(chat)
    } else {
      keys.escaped = (chat.id, now)
      keys.say("Press Esc again to stop.", in: chat.id)
    }
  }
}

/// Send, or Stop while an answer runs and nothing is written. Command-Return lives here too.
struct SendOrStop: View {
  @Environment(Desk.self) private var d
  let a: Agent
  let ready: Bool
  let send: () -> Void
  let steer: () -> Void

  var body: some View {
    let stop = !ready && d.canStop(a)
    Button { if stop { d.stopClicked(a) } else { send() } } label: {
      if stop {
        Image(systemName: "stop.fill").font(.ui(size: 11, weight: .semibold)).foregroundStyle(Theme.onPaper)
          .frame(width: Look.s(28), height: Look.s(28)).background(Theme.orange, in: Circle())
      } else {
        SendArrow(ready: ready)
      }
    }
    .help(stop ? "Stop (Esc twice)" : "Send (↩)").accessibilityLabel(stop ? "Stop the answer" : "Send").disabled(!stop && !ready)
    .background {
      Button("Send into the running answer", action: steer).keyboardShortcut(.return, modifiers: .command)
        .disabled(!ready).opacity(0).accessibilityHidden(true)
    }
  }
}

struct KeyNote: View {
  @Environment(Desk.self) private var d
  let chat: String
  var body: some View {
    if let words = d.keys.notes[chat] {
      Text(words).font(.ui(size: 12)).foregroundStyle(Theme.dim).lineLimit(1)
    }
  }
}

/// Up and Down bring back earlier words, and typing with nothing focused lands in the field.
struct FieldKeys: ViewModifier {
  @Environment(Desk.self) private var d
  let chat: String
  let focus: FocusState<Bool>.Binding
  @State private var monitor: Any?

  func body(content: Content) -> some View {
    content
      .onKeyPress(keys: [.upArrow, .downArrow]) { press in
        recall(up: press.key == .upArrow, held: !press.modifiers.isDisjoint(with: [.command, .option, .control, .shift]))
      }
      .onAppear { listen() }
      .onDisappear { quiet() }
      // The page stays when a new chat gets its real name: listen for the new one.
      .onChange(of: chat) { quiet(); listen() }
  }

  private func listen() {
    guard monitor == nil else { return }
    monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
      MainActor.assumeIsolated { take(event) } ? nil : event
    }
  }

  private func quiet() {
    if let monitor { NSEvent.removeMonitor(monitor) }
    monitor = nil
  }

  private func recall(up: Bool, held: Bool) -> KeyPress.Result {
    guard !held else { return .ignored }
    let field = d.drafts[chat] ?? ""
    // Inside several lines the arrows move the caret until it is on the outer line.
    if let editor = NSApp.keyWindow?.firstResponder as? NSTextView {
      let caret = editor.selectedRange(), words = editor.string as NSString
      guard caret.length == 0, caret.location <= words.length else { return .ignored }
      if (up ? words.substring(to: caret.location) : words.substring(from: caret.location)).contains("\n") { return .ignored }
    }
    guard let step = Recall.step(d.userTexts(chat), at: d.keys.back[chat], field: field, up: up) else { return .ignored }
    d.keys.back[chat] = step.at
    d.type(step.text, in: chat)
    caretToEnd()
    return .handled
  }

  private func take(_ event: NSEvent) -> Bool {
    guard d.route.last == chat, d.panel == nil, d.settings == nil, d.renaming == nil, d.pictures == nil, d.pending == nil,
      let window = event.window, window === NSApp.mainWindow,
      // A field, a terminal and the far screen keep their own keys.
      let holder = window.firstResponder, !(holder is NSTextInputClient), !(holder is PCSurfaceView),
      let words = Recall.typed(event.characters, command: !event.modifierFlags.isDisjoint(with: [.command, .control])),
      !(d.questionWaits(chat) && Int(words) != nil)
    else { return false }
    d.type((d.drafts[chat] ?? "") + words, in: chat)
    focus.wrappedValue = true
    caretToEnd()
    return true
  }

  /// Focusing selects everything; the next letter must not replace it.
  private func caretToEnd() {
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.02) {
      guard let editor = NSApp.keyWindow?.firstResponder as? NSTextView else { return }
      editor.setSelectedRange(NSRange(location: (editor.string as NSString).length, length: 0))
    }
  }
}
