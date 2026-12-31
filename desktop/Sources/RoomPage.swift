import SwiftUI

/// The room's page: setting one up, or the room itself.
struct RoomsPage: View {
  @Environment(Desk.self) var d
  let route: String
  var body: some View {
    if route == "new" { RoomSetupPage() }
    else { RoomDesk(session: RoomsModel.shared.session(route)).id(route) }
  }
}

/// Chat in the middle with the crew above it, the board at the right.
struct RoomDesk: View {
  @Environment(Desk.self) var d
  @Environment(\.sheetOutside) private var outside
  let session: RoomSession

  var body: some View {
    @Bindable var desk = d
    GeometryReader { geo in
      let narrow = geo.size.width < 700
      let live = outside && d.roomLive && geo.size.width >= 560
      HStack(spacing: 0) {
        if d.showingPlan {
          RoomPlanView(session: session, initialDrawerNodeID: d.planDrawerNode)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if live { RoomLiveBoard(session: session) }
        else if outside || !(narrow && d.roomBoard) {
          RoomChatPane(session: session).frame(maxWidth: .infinity)
        }
        if !d.showingPlan && !outside && d.roomBoard {
          RoomBoardPane(session: session)
            .frame(width: narrow ? geo.size.width : min(360, max(280, geo.size.width * 0.34)))
            .background(Theme.paper.opacity(0.025))
        }
      }
    }
    .onAppear { d.roomsReady() }
    .whileSeen(session.id) { await session.watch() }
    .sheet(isPresented: $desk.roomClosing) { RoomOpenCards(session: session) }
  }
}

extension Desk {
  /// Ends the room, or first asks about the cards still open.
  func finishRoom(_ session: RoomSession) {
    if session.openCards.isEmpty { ask("Finish this room?\nWorkers finish or stop, then you get the summary.") { Task { await session.control("done") } } }
    else { roomClosing = true }
  }
}

/// The room's quiet icons at the top right.
struct RoomControls: View {
  @Environment(Desk.self) var d
  @Environment(\.openWindow) private var openWindow
  let session: RoomSession
  var body: some View {
    HStack(spacing: 6) {
      if session.room?.plan != nil {
        HStack(spacing: 2) {
          segment("Plan", active: d.roomView == "plan") { d.roomView = "plan" }
          segment("Board", active: d.roomView == "board") {
            d.roomView = "board"
            d.roomLive = true
          }
        }
        .padding(2)
        .background(Theme.cardFill, in: Capsule())
        .overlay(Capsule().strokeBorder(Theme.cardLine, lineWidth: 1))
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Room view")

        icon("macwindow.badge.plus", "Open in its own window") {
          openWindow(id: "room-plan", value: session.id)
        }
      }
      if let room = session.room, !room.state.ended {
        if room.state == .setup { icon("play.fill", "Start") { send("start") } }
        else if room.state == .paused || room.state == .failed { icon("play.fill", "Go on") { send("resume") } }
        else if room.state != .finishing { icon("pause.fill", "Pause") { send("pause") } }
      }
      if d.dialLook && session.room?.plan == nil {
        icon("rectangle.3.group", d.roomLive ? "Chat in the middle" : "Living board", on: d.roomLive) { d.roomLive.toggle(); d.roomPanel = true }
      }
    }
  }
  private func segment(_ title: String, active: Bool, _ action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(title)
        .font(.ui(size: 11.5, weight: active ? .medium : .regular))
        .foregroundStyle(active ? Theme.paper : Theme.dim)
        .padding(.horizontal, 10)
        .frame(height: 20)
        .background(active ? Dial.raised : .clear, in: Capsule())
        .contentShape(Capsule())
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(active ? .isSelected : [])
  }
  private func icon(_ name: String, _ label: String, on: Bool = false, _ action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Image(systemName: name).foregroundStyle(on ? Theme.paper : Theme.dim).frame(width: 28, height: 24).contentShape(Rectangle())
    }.help(label).accessibilityLabel(label)
  }
  private func send(_ action: String) { Task { await session.control(action) } }
}

/// What is left open before the end: park it, drop it, or let them finish.
private struct RoomOpenCards: View {
  let session: RoomSession
  @Environment(\.dismiss) private var dismiss
  @State private var removing: RoomCard?
  @State private var busy = false
  var body: some View {
    let open = session.openCards
    VStack(alignment: .leading, spacing: 14) {
      Text(open.isEmpty ? "Nothing is left open" : "Still open: \(open.count)").font(.ui(size: 18, weight: .semibold, design: .rounded))
      if let error = session.error { Text(error).foregroundStyle(Theme.red) }
      ScrollView {
        LazyVStack(spacing: 8) {
          ForEach(open) { card in
            HStack(spacing: 10) {
              VStack(alignment: .leading, spacing: 2) {
                Text(card.words)
                Text(card.column.capitalized).font(.ui(size: 11)).foregroundStyle(Theme.dim)
              }.frame(maxWidth: .infinity, alignment: .leading)
              Button("Park") { Task { await session.change(RoomCardChange(id: card.id, move: .init(column: "parked"))) } }.chip()
              if removing?.id == card.id {
                Button("Drop for good") { Task { await session.change(RoomCardChange(id: card.id, remove: true)) } }.chip().foregroundStyle(Theme.red)
              } else {
                Button("Drop") { removing = card }.chip()
              }
            }.padding(11).card(12)
          }
        }
      }.frame(maxHeight: 320)
      HStack {
        Spacer()
        Button(open.isEmpty ? "Close" : "Let them finish first") { dismiss() }.chip().keyboardShortcut(.cancelAction)
        Button(open.isEmpty ? "We are done" : "Park the rest, we are done") {
          busy = true
          Task {
            defer { busy = false }
            for card in open {
              guard await session.change(RoomCardChange(id: card.id, move: .init(column: "parked"))) else { return }
            }
            await session.control("done")
            dismiss()
          }
        }.chip().disabled(busy)
      }
    }.padding(22).frame(width: 480).buttonStyle(.plain).foregroundStyle(Theme.paper).background(Look.page).environment(\.colorScheme, .dark)
  }
}

private struct RoomFarKey: PreferenceKey {
  static var defaultValue: CGFloat { 0 }
  static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

/// The crew, then everybody's short messages, then your field.
struct RoomChatPane: View {
  @Environment(Desk.self) var d
  let session: RoomSession
  /// False beside the living board, which shows the crew itself.
  var crew = true
  @State private var selected: String?
  @State private var folded = false
  @State private var text = ""
  @State private var sending = false
  @State private var voice = Voice()
  @FocusState private var focus: Bool
  private var draft: String { "room:" + session.id }

  private var members: [RoomMember] {
    var members = session.room?.members ?? []
    if !members.isEmpty, !members.contains(where: { $0.role == "owner" }) {
      members.append(RoomMember(id: "owner", role: "owner", name: "You", harness: ""))
    }
    return members
  }
  private var atWork: Set<String> {
    let now = Set(session.column("now").flatMap(\.taskIds))
    return Set(session.tasks.filter { now.contains($0.id) }.map(\.member))
  }
  private func member(_ id: String) -> RoomMember? {
    members.first { $0.id == id } ?? (["you", "owner"].contains(id) ? members.first { $0.role == "owner" } : nil)
  }
  private var shown: [RoomMessage] {
    guard let selected else { return session.messages }
    return session.messages.filter { $0.from == selected || $0.to.contains(selected) || member($0.from)?.id == selected }
  }

  var body: some View {
    VStack(spacing: 0) {
      if crew && !members.isEmpty { top }
      GeometryReader { bounds in
        Transcript(last: shown.last.map { ChatMessage(id: $0.id, role: .agent, text: $0.text) }) {
          LazyVStack(alignment: .leading, spacing: 18) {
            if session.room == nil { Text(session.error ?? "Loading the room…").foregroundStyle(Theme.dim) }
            else if shown.isEmpty { Text(selected == nil ? "Nobody has said anything yet." : "Nothing from them yet.").foregroundStyle(Theme.dim) }
            ForEach(shown) { m in
              row(m)
              if asksAboutTests(m) {
                // The server's own words: it reads exactly these.
                HStack(spacing: 8) {
                  ForEach(Self.testWords, id: \.self) { words in Button(words) { answerTests(words) }.chip().disabled(sending) }
                }.padding(.leading, 32)
              }
            }
            OutgoingBubbles(chat: draft)
            if let room = session.room, room.state == .done {
              done(room)
              if let left = room.unchecked, !left.isEmpty { unchecked(left) }
            }
            Color.clear.frame(height: 1).id("bottom")
          }
          .padding(.vertical, 18).frame(maxWidth: Look.column, alignment: .leading).padding(.horizontal, Look.air).frame(maxWidth: .infinity)
          .background {
            GeometryReader { g in
              Color.clear.preference(key: RoomFarKey.self, value: g.frame(in: .named("room")).maxY - bounds.size.height)
            }
          }
        }
        .coordinateSpace(name: "room")
        .mask { VStack(spacing: 0) { LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom).frame(height: 30); Color.black } }
        // Far apart on purpose: folding makes the chat taller, and that must not unfold it again.
        .onPreferenceChange(RoomFarKey.self) { far in
          if far > 320 { folded = true } else if far < 8 { folded = false }
        }
      }
      bottom
    }
    .onChange(of: d.drafts[draft]) { _, heard in if let heard { text = heard } }
    .onChange(of: text) { _, new in
      if voice.active && d.drafts[draft] != new { voice.stop() }
      // Kept per room, so looking into another room loses nothing.
      d.drafts[draft] = new
    }
    .onAppear { text = d.drafts[draft] ?? "" }
    .onChange(of: d.roomPick, initial: true) { _, pick in if !crew { selected = pick } }
    .onDisappear { voice.stop() }
  }

  private var top: some View {
    VStack(spacing: 0) {
      if folded {
        HStack(spacing: 4) {
          ForEach(members) { m in
            Button { selected = selected == m.id ? nil : m.id } label: {
              HStack(spacing: 5) {
                RoomFaceMac(member: m).frame(width: 16, height: 13)
                if selected == m.id || session.spoke?.from == m.id { Text(m.name).font(.ui(size: 11)) }
                if m.busy { Motion(.ring) }
              }.padding(.horizontal, 8).frame(height: 26)
                .background(Theme.paper.opacity(selected == m.id ? 0.12 : 0), in: Capsule()).contentShape(Rectangle())
            }.help(m.name + " · " + m.roleName).accessibilityLabel("\(m.name), \(m.roleName), \(m.stateWords)")
          }
          Button { folded = false } label: { Image(systemName: "chevron.down").font(.ui(size: 10)).foregroundStyle(Theme.dim).padding(7).contentShape(Rectangle()) }
            .accessibilityLabel("Show the crew")
        }.padding(.vertical, 6)
      } else {
        RoomGraphView(members: members, spoke: session.spoke, serial: session.spokeSerial, selected: $selected, active: atWork)
          .padding(.horizontal, 20).padding(.top, 16).padding(.bottom, 28)
      }
      Rectangle().fill(Theme.paper.opacity(0.07)).frame(height: 1)
    }
  }

  @ViewBuilder private func row(_ m: RoomMessage) -> some View {
    let who = member(m.from)
    if m.kind == "system" {
      Text(m.text).font(.ui(size: 11.5)).foregroundStyle(Theme.dim).frame(maxWidth: .infinity)
    } else if who?.role == "owner" {
      Text(m.text).foregroundStyle(Theme.paper).textSelection(.enabled).padding(.horizontal, 15).padding(.vertical, 11)
        .background(d.dialLook ? Dial.bubble : Theme.paper.opacity(0.105), in: RoundedRectangle(cornerRadius: 18))
        .padding(.leading, 75).frame(maxWidth: .infinity, alignment: .trailing)
    } else if who?.role == "lead" && m.text.hasPrefix("Added ") && m.text.contains("to the board") {
      Label(m.text, systemImage: "rectangle.stack.badge.plus").font(.ui(size: 12)).foregroundStyle(Theme.dim).frame(maxWidth: .infinity)
    } else {
      HStack(alignment: .top, spacing: 10) {
        RoomFaceMac(member: who).frame(width: 22, height: 18).padding(.top, 2)
        VStack(alignment: .leading, spacing: 5) {
          HStack(spacing: 6) {
            Text(who?.name ?? m.from).fontWeight(.semibold)
            if ["plan", "advice", "find", "result", "question"].contains(m.kind) {
              Text(m.kind == "find" ? "found" : m.kind == "question" ? "asks you" : m.kind).foregroundStyle(m.kind == "question" ? Theme.orange : Theme.dim)
            }
          }.font(.ui(size: 12))
          Markdown(text: m.text).textSelection(.enabled)
          ForEach(m.attachments, id: \.self) { item in
            if let url = URL(string: item.ref), ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
              Link(destination: url) { Label(item.title, systemImage: "link") }.font(.ui(size: 12)).foregroundStyle(Theme.blue)
            } else {
              Label(item.title, systemImage: item.kind == "image" ? "photo" : "doc").font(.ui(size: 12)).foregroundStyle(Theme.dim)
            }
          }
        }.frame(maxWidth: .infinity, alignment: .leading)
      }.padding(.trailing, 45).accessibilityElement(children: .combine)
    }
  }

  static let testWords = ["accept tests", "keep my tests"]
  /// The question about changed tests, while it is the newest one and not answered.
  static func openTestQuestion(_ m: RoomMessage, in messages: [RoomMessage], ended: Bool, isOwner: (String) -> Bool) -> Bool {
    let asks = { (x: RoomMessage) in x.kind == "question" && testWords.allSatisfy { x.text.localizedCaseInsensitiveContains("\"\($0)\"") } }
    guard !ended, asks(m), messages.last(where: asks)?.id == m.id else { return false }
    return !messages.contains { later in
      later.at >= m.at && isOwner(later.from)
        && testWords.contains(later.text.trimmingCharacters(in: .whitespacesAndNewlines.union(.punctuationCharacters)).lowercased())
    }
  }
  private func asksAboutTests(_ m: RoomMessage) -> Bool {
    Self.openTestQuestion(m, in: session.messages, ended: session.room?.state.ended != false) { member($0)?.role == "owner" || ["you", "owner"].contains($0) }
  }
  private func answerTests(_ words: String) {
    guard !sending else { return }
    sending = true
    Task {
      _ = await session.say(words, to: nil)
      sending = false
    }
  }

  private func unchecked(_ left: [RoomUnchecked]) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      Text("Finished, but not checked").fontWeight(.semibold)
      ForEach(left, id: \.self) { item in
        Text(item.title).foregroundStyle(Theme.dim).help("On branch " + item.branch).fixedSize(horizontal: false, vertical: true)
      }
      HStack(spacing: 8) {
        Button("Take it anyway") {
          d.ask("Take unchecked work?\nNobody has tested it. It joins your project anyway.") { Task { await session.control("take") } }
        }.chip()
        Button("Leave it") { Task { await session.control("leave") } }.chip()
      }
    }.padding(16).frame(maxWidth: .infinity, alignment: .leading).card(16)
  }

  private func done(_ room: Room) -> some View {
    VStack(spacing: 8) {
      Image(systemName: "checkmark").font(.ui(size: 16, weight: .bold)).foregroundStyle(Theme.onPaper).frame(width: 40, height: 40).background(Theme.paper, in: Circle())
      Text("We are done").font(.ui(size: 20, weight: .semibold, design: .rounded))
      Text("\(room.round) rounds · \(session.results.count) results · \(session.reused.count) reused").font(.ui(size: 12)).foregroundStyle(Theme.dim).monospacedDigit()
    }.frame(maxWidth: .infinity).padding(20).card()
  }

  private var note: String? {
    guard let room = session.room else { return nil }
    switch room.state {
    case .setup: return "Ready. Nothing runs yet."
    case .resting: return "\(room.restingWhy ?? "A limit or the computer needs a break.") It goes on by itself. Nothing is lost."
    case .asking: return "They want your direction. Say which way to go."
    case .paused: return "Paused. Nothing runs until you go on."
    case .finishing: return "Wrapping up. The summary comes next."
    case .failed: return "This room stopped with a problem."
    case .running, .done: return nil
    }
  }

  private var bottom: some View {
    let target = selected.flatMap(member).flatMap { $0.role == "owner" ? nil : $0 }
    return VStack(alignment: .leading, spacing: 7) {
      if let room = session.room, room.state == .resting, let until = room.resumes {
        HStack(spacing: 4) {
          RoomWait(until: until)
          if let account = room.waitsFor { Text("· \(account)") }
        }.font(.ui(size: 13, weight: .medium))
      }
      if let note { Text(note).font(.ui(size: 12.5)).foregroundStyle(session.room?.state == .asking ? Theme.orange : Theme.dim) }
      if session.room != nil, let error = session.error { Text(error).font(.ui(size: 12.5)).foregroundStyle(Theme.orange) }
      if session.room?.state.ended == false {
        FieldBox {
          if voice.listening { VoiceMound(voice: voice) }
        } words: {
          TextField(target.map { "Say to \($0.name)" } ?? "Say to everyone", text: $text, axis: .vertical)
            .lineLimit(1...8).textFieldStyle(.plain).focused($focus).onSubmit { send(target) }.frame(maxWidth: .infinity, alignment: .topLeading)
        } plus: {
          if d.sameMac { PlusButton(help: "Add a file or folder to the message") { d.addPaths(draft); focus = true } }
        } actions: {
          MicButton(voice: voice, id: draft)
          Button { send(target) } label: { SendArrow(ready: !words.isEmpty) }
            .disabled(words.isEmpty).keyboardShortcut(.return, modifiers: .command).accessibilityLabel("Send")
        }.card(18)
        HStack(spacing: 4) {
          if let project = session.room?.project, !project.isEmpty { FootLabel(icon: "folder", text: d.projects.first { $0.id == session.room?.projectId }?.name ?? project) }
          Spacer(minLength: 0)
        }.frame(minHeight: 32)
      }
    }.frame(maxWidth: Look.field).padding(.horizontal, Look.air - 18).padding(.bottom, 18).frame(maxWidth: .infinity)
  }

  private var words: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
  private func send(_ target: RoomMember?) {
    let line = words
    guard !line.isEmpty else { return }
    voice.stop()
    text = ""
    d.drafts[draft] = ""
    d.outgoing.send(line, to: draft, recipients: target.map { [$0.id] })
  }
}
