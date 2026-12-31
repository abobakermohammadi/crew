import SwiftUI

@MainActor struct Conversation: View {
  @Environment(Desk.self) var d
  let a: Agent
  @State private var voice = Voice()
  @State private var changed = [ChangedFile]()
  @State private var picker: PickerModel
  @State private var controls = ""
  @State private var slash = SlashModel()
  @State private var mention = MentionModel()
  @Environment(\.accessibilityReduceMotion) private var still
  @State private var reply = false
  @State private var revealed = false
  @Environment(\.windowSeen) private var visible
  init(a:Agent) {
    self.a = a
    _picker = State(initialValue:PickerModel(agent:a))
  }
  var pose: AlfredState {
    if let sample = AlfredState(rawValue:d.snapshot) { return sample }
    if voice.listening { return .listening }
    if reply { return .replying }
    if a.state == .working {
      return (d.chats[a.id]?.live?.verb ?? a.doing).localizedCaseInsensitiveContains("read") ? .reading : .thinking
    }
    return .idle
  }
  var valid: Bool { d.draftLines[a.id] != nil || !(d.drafts[a.id] ?? "").trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || !(d.files[a.id] ?? []).isEmpty }
  var modes: [HarnessMode] {
    guard !a.isChief, picker.startHarness == picker.pick.harness else { return [] }
    return picker.harness?.modes ?? []
  }
  @FocusState var focus: Bool
  var body: some View {
    let chat = d.chats[a.id]
    let workers = d.state.workers(of: a.id)
    let entering = !revealed && visible && !still && d.revealChat == a.id
    GeometryReader { geo in
    // The cards only where they leave the words their room.
    let cardRoom = geo.size.width - 560 - 16
    let fits = cardRoom >= CardLayout.widths.lowerBound
    let cards = d.activityOpen && !a.isChief && !d.panelOpen && fits && !ActivityCards.showing(a, d).isEmpty
    HStack(alignment: .top, spacing: 0) {
    VStack(spacing: 14) {
      if ChatFind.shared.chat == a.id { FindBar(hits: found).frame(maxWidth: .infinity, alignment: .trailing).padding(.horizontal, Look.air).padding(.top, 8) }
      Transcript(last: d.outgoing.messages(a.id).last.map { ChatMessage(id: $0.id.uuidString, role: .you, text: $0.text) } ?? chat?.messages.last,
                 show: foundRow) {
        LazyVStack(alignment: .leading, spacing: d.cli ? 12 : 32) {
          if let chat {
            if chat.messages.isEmpty && d.outgoing.messages(a.id).isEmpty {
              if a.isChief { AlfredStartCards() }
              else { Text("No messages yet").foregroundStyle(Theme.supporting) }
            }
            let runs = Steps.runs(chat.messages)
            if let from = a.forkedFrom { ForkedLine(from: from) }
            ForEach(Array(runs.enumerated()), id: \.element.first!.id) { i, run in
              if let time = ChatTime.line(after: runs[..<i].reversed().lazy.compactMap({ $0.last?.at }).first, at: run.first?.at) {
                Text(time).font(.ui(size: 11.5)).foregroundStyle(Theme.supporting).frame(maxWidth: .infinity)
              }
              let prior = i > 0 ? runs[i - 1] : []
              row(run, asked: asked(before: i, in: runs), prior: prior,
                  newestAnswer: run.first?.role == .agent && !runs[(i + 1)...].contains { $0.first?.role == .agent })
            }
          } else if d.outgoing.messages(a.id).isEmpty {
            Text("Loading messages…").foregroundStyle(Theme.supporting)
          }
          OutgoingBubbles(chat: a.id)
          LimitLine(a: a, last: chat?.messages.last?.id)
          QueuedList(a: a)
          if d.forking == a.id { HStack(spacing: 8) { Text("Forking…"); Dots() }.font(.ui(size: 13)).foregroundStyle(Theme.dim) }
          if a.state == .working || canStop { workingLine }
          if a.state == .done {
            Label("Your turn", systemImage: "checkmark").font(.ui(size: 13))
          }
          if !changed.isEmpty && a.state != .working { ChangedCard(agent: a.id, files: changed) }
          if !workers.isEmpty { HelpersLine(workers: workers) }
          Color.clear.frame(height: 1).id("bottom")
        }.padding(.top, a.isChief ? (d.dialLook ? 152 : 128) : 22).frame(maxWidth: Look.column, alignment: .leading).frame(maxWidth: .infinity)
          .padding(.horizontal, Look.air)
      }.opacity(entering ? 0 : 1).offset(y: entering ? 4 : 0)
        .onAppear {
          if entering { withAnimation(.reveal) { revealed = true } }
          if d.revealChat == a.id { d.revealChat = nil }
        }
        .overlay { if !controls.isEmpty { Color.clear.contentShape(Rectangle()).onTapGesture { closePicker() } } }
        // What he said fades away under him, up to the top edge of the window.
        .mask {
          if a.isChief {
            VStack(spacing: 0) {
              LinearGradient(stops: [.init(color: .clear, location: 0), .init(color: .black.opacity(0.3), location: 0.5), .init(color: .black, location: 1)],
                             startPoint: .top, endPoint: .bottom).frame(height: 140)
              Color.black
            }
          } else { Color.black }
        }
        // His face floats on the chat, with nothing behind it.
        .overlay(alignment: .top) {
          if a.isChief {
            VStack(spacing: d.dialLook ? -12 : 2) {
              Bot(size: 74, pose: pose)
              Text(d.bot).font(.ui(size: 13, weight: .medium)).padding(.horizontal, 16).frame(height: 26).background(d.dialLook ? Dial.raised : Theme.raised, in: Capsule())
            }.padding(.top, 14).allowsHitTesting(false)
          }
        }
      if !d.chatError.isEmpty { Text(d.chatError).foregroundStyle(Theme.orange) }
      VStack(alignment: .leading, spacing: 8) {
        Requests(requests: d.state.approvals.filter { $0.agentId == a.id || $0.id == a.approvalId }, stacked: true)
        ProposalCards(a: a)
        composer
        footer
      }.overlay(alignment: .bottomTrailing) {
        if !controls.isEmpty { ModelPopup(picker: picker, chatAccount: a.isChief ? nil : a).padding(.bottom, 34).transition(.scale(scale: 0.97, anchor: .bottomTrailing).combined(with: .opacity)) }
      }.frame(maxWidth: Look.field).padding(.horizontal, Look.air - 18).padding(.bottom, 18)
        .animation(still ? nil : .spring(duration: 0.22, bounce: 0), value: controls)
    }
    if cards { ActivityCards(a: a, room: cardRoom) }
    }.onChange(of: fits, initial: true) { _, value in d.cardsFit = value; if value { d.cardsOver = false } }
    }.task(id: [chat?.messages.last?.id ?? "", a.state.rawValue]) { await load() }
    .task(id: [a.harness,a.model,a.effort]) {
      let next = PickerModel(agent:a)
      if d.demo { next.use(Desk.tools) } else { await next.load(client:d.client) }
      guard !Task.isCancelled else { return }
      picker = next
      controls = ["effort", "model"].contains(d.snapshot) ? d.snapshot : ""
    }.onDisappear { voice.stop(); if a.isChief { d.alfredPose = nil } }
    .onChange(of: pose, initial: true) { _, value in if a.isChief { d.alfredPose = value } }
    .onChange(of: d.draftLines[a.id]?.id) { _, id in if id != nil { focus = true } }
    .onChange(of: d.focusField) { focus = true }
    // A hit inside folded steps opens them.
    .onChange(of: foundHit) { _, id in
      if let id, chat?.messages.first(where: { $0.id == id })?.role == .tool { d.expandedTool = id }
    }
    .task(id:chat?.messages.last?.id) {
      guard a.isChief, let last = chat?.messages.last, last.role == .agent else { return }
      try? await Task.sleep(for:.seconds(2))
      if !Task.isCancelled { reply = false }
    }.onChange(of:chat?.messages.last?.id) { old,new in
      reply = old != nil && new != nil && chat?.messages.last?.role == .agent
    }
  }
  /// The person's words an answer replied to.
  private func asked(before i: Int, in runs: [[ChatMessage]]) -> String? {
    for run in runs[..<i].reversed() {
      if let mine = run.last(where: { $0.role == .you }) { return mine.text }
    }
    return nil
  }
  @ViewBuilder private func row(_ run: [ChatMessage], asked: String?, prior: [ChatMessage] = [], newestAnswer: Bool = false) -> some View {
    let m = run[0]
    if m.role == .tool && m.card == "met" {
      Text(m.text).font(.ui(size: 12)).foregroundStyle(Theme.supporting).frame(maxWidth: .infinity)
    } else if m.role == .tool { Steps(steps: run) }
    else {
      VStack(alignment: .leading, spacing: 6) {
        Message(m: m).modifier(MessageActions(m: m, chat: a, asked: m.role == .you ? nil : asked))
        if a.isChief && m.role == .agent && newestAnswer && prior.first?.role == .tool && prior.first?.card != "met" {
          AlfredWorkedLine(steps: prior)
        }
      }
    }
  }
  /// What it changed. Read when something new was said.
  private func load() async {
    guard !a.isChief else { return }
    if d.demo { if a.id == "0" { changed = Desk.sampleChanges.files }; return }
    if Outgoing.isProvisional(a.id) { return }
    guard let client = d.client else { return }
    if a.state != .working, let changes = try? await client.changes(agent: a.id), !Task.isCancelled { changed = changes.files }
  }
  /// What was picked counts as soon as the window closes.
  private func closePicker() {
    controls = ""
    guard picker.changed else { return }
    let go = {
      d.run { c in
        if let c {
          let change = try await picker.apply(client: c)
          if let job = change.job { try await d.follow(c, job) } else if let id = change.agentId, id != a.id { d.open(id) }
        } else if let i = d.state.agents.firstIndex(where: { $0.id == a.id }) {
          d.state.agents[i].effort = picker.pick.effort
          d.state.agents[i].model = picker.model?.name
        }
      }
    }
    if picker.handsOff { d.ask("Continue this chat with \(picker.line)?\nIt starts a new chat there with a summary of this one.", go) } else { go() }
  }
  // Command-F, worked out here so the page's own expression stays small for the compiler.
  private var found: [String] {
    ChatFind.shared.chat == a.id ? ChatFind.hits(ChatFind.shared.word, in: d.chats[a.id]?.messages ?? []) : []
  }
  private var foundHit: String? { ChatFind.shown(found, ChatFind.shared.index) }
  private var foundRow: String? {
    guard let hit = foundHit else { return nil }
    return Steps.runs(d.chats[a.id]?.messages ?? []).first { run in run.contains { $0.id == hit } }?.first?.id
  }
  private var canStop: Bool { d.canStop(a) }
  private var workingLine: some View {
    HStack(spacing: 10) {
      if a.isChief { Bot(size: 16, pose: pose) }
      Text(d.chats[a.id]?.live?.verb ?? (a.doing.isEmpty ? a.state.label : a.doing)).lineLimit(1)
      if a.state == .working { Dots() }
      KeyNote(chat: a.id)
      if canStop {
        Spacer(minLength: 0)
        Button { d.stopNow(a) } label: {
          Label("Stop work", systemImage: "stop.fill").font(.ui(size: 12.5)).fixedSize()
        }.help("Stop work")
      }
    }.foregroundStyle(Theme.supporting)
  }

  @ViewBuilder var composer: some View {
    let mac = a.openOnMac == true || d.locked.contains(a.id)
    let text = d.draftText(a.id)
    let typed = d.drafts[a.id] ?? ""
    if mac || !d.takesWords(a) {
      HStack(spacing: 10) {
        Text(mac ? "This chat is open on your Mac." : "You can only read this chat here.").foregroundStyle(Theme.dim)
        Spacer(minLength: 8)
        if !text.isEmpty {
          small("Copy your words") {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
          }
        }
        if let p = d.project(a) {
          small("Start a new chat here") {
            if !text.isEmpty { d.drafts[Fresh.key] = text }
            d.fresh(p)
          }
        }
      }.font(.ui(size: 12)).padding(.horizontal, 8)
    } else {
      FieldBox {
        DraftItems(chat: a.id)
        if voice.listening || d.snapshot == "listening" { VoiceMound(voice: voice) }
      } words: {
        TextField("Message " + (a.isChief ? d.bot : a.tool),
                  text: Binding(get: { d.drafts[a.id] ?? "" }, set: { d.type($0, in: a.id) }), axis: .vertical)
          .lineLimit(1...8).textFieldStyle(.plain).focused($focus)
          .onSubmit { voice.stop(); d.send(a) }.onAppear { focus = true }
          // The first modifier hears a key first: Up and Down through what was said, then whichever list is open.
          .modifier(FieldKeys(chat: a.id, focus: $focus))
          .slashKeys(slash, typed, write: { d.type($0, in: a.id); focus = true }, send: { voice.stop(); d.send(a) })
          .mentionKeys(mention, typed, write: { d.type($0, in: a.id); focus = true })
      } plus: {
        if !a.isChief && a.kind != .antigravity { PlusButton(connector: d.sameMac ? { d.openAddConnector() } : nil) { d.attach(a.id) }.disabled(d.busy) }
        else if d.sameMac { PlusButton(help: "Add a file or folder to the message", connector: { d.openAddConnector() }, createFile: { d.createFile(a.id) }) { d.addPaths(a.id); focus = true }.disabled(d.busy) }
      } actions: {
        MicButton(voice: voice, id: a.id)
        SendOrStop(a: a, ready: valid, send: { voice.stop(); d.send(a) }, steer: { voice.stop(); d.commandReturn(a) })
      }.card(18).slashList(slash, text: typed, agent: a.id, client: d.client, demo: d.demo, write: { d.type($0, in: a.id); focus = true }, send: { voice.stop(); d.send(a) }).mentionList(mention, text: typed, agent: a.id, client: d.client, demo: d.demo, write: { d.type($0, in: a.id); focus = true }).modifier(PictureInput(chat: a.id))
    }
  }
  private func small(_ title: String, _ go: @escaping () -> Void) -> some View {
    Button(action: go) {
      Text(title).padding(.horizontal, 10).frame(height: Look.s(24)).background(Theme.paper.opacity(0.08), in: Capsule()).contentShape(Capsule())
    }
  }
  /// The same row as in an empty chat: where it is, what it may do, who answers.
  var footer: some View {
    let locked = a.openOnMac == true || d.locked.contains(a.id) || !d.takesWords(a) || d.outgoing.starting(a.id) != nil && !d.state.agents.contains { $0.id == a.id }
    return ComposerFooter { compact in
      if !a.isChief {
        FootLabel(icon: "folder", text: d.project(a)?.name ?? a.project, iconOnly: compact)
        if !a.machine.isEmpty { FootLabel(icon: "laptopcomputer", text: a.machine, iconOnly: compact) }
      }
    } permissions: {
      if !locked {
        ModeButton(modes: modes, selected: a.mode == "full" ? "full" : d.modes[a.id], choose: { id in
          if id == "plan" { d.startPlanning(a) }
          d.run { c in
            try await c?.setMode(agent: a.id, mode: id, confirmFull: id == "full")
            d.modes[a.id] = id
          }
        }, bypass: a.requestId != nil || a.mode == "full")
      }
    } model: {
      Button { if controls.isEmpty { controls = "model" } else { closePicker() } } label: {
        FootLabel(icon: nil, text: [Desk.nice(a.model) ?? (a.isChief ? "Model" : a.tool), Look.dial ? a.effort : a.effort?.capitalized].compactMap(\.self).joined(separator: Look.dial ? ", " : " · "), bright: true, kind: a.isChief ? nil : a.kind)
      }.disabled(d.busy || a.offline == true || Outgoing.isProvisional(a.id)).help("Model and thinking effort")
    }.disabled(d.busy)
  }
}
struct Message: View {
  @Environment(Desk.self) var d
  let m: ChatMessage
  @State var detail = false
  @Environment(\.accessibilityReduceMotion) private var still
  var body: some View {
    if m.role == .tool {
      VStack(alignment: .leading, spacing: 8) {
        Button {
          disclose(open: detail, still: still) { detail.toggle() }
        } label: {
          HStack {
            Image(systemName: "chevron.right").rotationEffect(.degrees(detail ? 90 : 0)).font(.ui(size: 11))
            Text(Activity.summary([m]))
            if ["error", "failed"].contains(m.status ?? "") {
              Label("Failed", systemImage: "exclamationmark.circle").foregroundStyle(Theme.red)
            }
          }.frame(minHeight: 32).contentShape(Rectangle()).foregroundStyle(Theme.supporting)
        }
        if detail {
          Text(
            [
              m.name,
              m.text.isEmpty ? nil : m.text, m.status, m.output,
            ].compactMap { $0 }.joined(separator: "\n")
          ).textSelection(
            .enabled)
          ForEach(Array((m.diff ?? []).enumerated()), id: \.offset) { _, l in
            Text(l.sign + " " + l.text).foregroundStyle(
              l.sign == "+" ? Theme.green : l.sign == "-" ? Theme.red : Theme.supporting
            ).textSelection(.enabled)
          }
        }
      }.font(.ui(size: 14, design: detail || d.cli ? .monospaced : .default))
    } else {
      let mine = m.role == .you, bubble = mine
      VStack(alignment: mine ? .trailing : .leading, spacing: 8) {
        if let images = m.images, !images.isEmpty { MacPictures(files: images, height: mine ? 106 : 190, mine: mine) }
        if d.cli {
          Text(mine ? "YOU" : "AGENT").foregroundStyle(mine ? Theme.orange : Theme.green).font(
            Theme.mono(.callout))
        }
        Group { if mine { Text(m.text.components(separatedBy: "\n\nAttached files (open them):").first ?? m.text).font(Look.chat).lineSpacing(Look.leading).foregroundStyle(Theme.paper) } else { Markdown(text: m.text) } }.textSelection(.enabled).padding(.horizontal, bubble && !d.cli ? 15 : 0).padding(.vertical, bubble && !d.cli ? 11 : 0)
          .background(
            bubble && !d.cli ? (mine && d.dialLook ? Dial.bubble : mine && d.route.last == "chief" ? Theme.orange.opacity(0.85) : Theme.paper.opacity(d.dialLook ? 0.06 : 0.105)) : .clear,
            in: RoundedRectangle(cornerRadius: 18))
        if let status = m.status { Text(status).font(.ui(size: 11)).foregroundStyle(Theme.supporting) }
        if d.dialLook, let actions = m.actions, !actions.isEmpty {
          HStack(spacing: 8) {
            ForEach(Array(actions.enumerated()), id: \.element.id) { i, action in
              Button(action.label) { d.ask(action.label + "?") { d.run { c in try await c?.chiefAction(id: action.id) } } }
                .font(.ui(size: 13.5, weight: i == 0 ? .semibold : .medium)).foregroundStyle(i == 0 ? Theme.onPaper : Theme.paper)
                .padding(.horizontal, 18).frame(height: 36).background(i == 0 ? Theme.paper : Theme.paper.opacity(0.08), in: Capsule()).disabled(d.busy)
            }
          }
        } else {
        ForEach(m.actions ?? []) { action in
          Button(action.label) {
            d.ask(action.label + "?") { d.run { c in try await c?.chiefAction(id: action.id) } }
          }.padding(.horizontal, 14).frame(width: 320, height: 36, alignment: .leading).background(Theme.paper.opacity(0.13), in: RoundedRectangle(cornerRadius: 10)).disabled(d.busy)
        }
        }
      }.padding(.leading, mine && !d.cli ? 75 : 0).frame(
        maxWidth: .infinity, alignment: mine && !d.cli ? .trailing : .leading)
    }
  }
}
