import SwiftUI

/// Where a "room:…" link on the path leads.
enum RoomRoute {
    static let prefix = "room:"
    static let new = "room:new"
    static let all = "room:all"
    static func open(_ id: String) -> String { prefix + id }
}

struct RoomDestination: View {
    var route: String
    @Binding var path: [String]
    var body: some View {
        switch route {
        case RoomRoute.new: RoomSetup(path: $path)
        case RoomRoute.all: RoomList(path: $path)
        default:
            let id = String(route.dropFirst(RoomRoute.prefix.count))
            RoomView(session: RoomsModel.shared.session(id))
        }
    }
}

/// The room: the chat, and one swipe away its board.
struct RoomView: View {
    var session: RoomSession
    @State private var page = AppModel.shared.screen == "room-board" ? 1 : 0
    @State private var said: RoomMessage?
    @State private var askDone = false
    @State private var showOpen = false
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        TabView(selection: $page) {
            RoomChat(session: session) { withAnimation(still ? nil : Clean.panel) { page = 1 } }.tag(0)
            RoomBoard(session: session, said: said).environment(\.roomID, session.room?.id).topLine().padding(.top, 8).tag(1)
        }
        .tabViewStyle(.page(indexDisplayMode: .never))
        .background(Dial.page.ignoresSafeArea())
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
        .toolbar {
            ToolbarItem(placement: .principal) { title }
            ToolbarItem(placement: .topBarTrailing) {
                Button(page == 0 ? "Board" : "Chat", systemImage: page == 0 ? "rectangle.grid.1x2" : "bubble.left.and.bubble.right") {
                    withAnimation(still ? nil : Clean.panel) { page = 1 - page }
                }
            }
            if let room = session.room, !room.state.ended, room.state != .finishing {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        if room.state == .setup {
                            Button("Start", systemImage: "play") { send("start") }
                        } else if room.state == .paused {
                            Button("Go on", systemImage: "play") { send("resume") }
                        } else {
                            Button("Pause", systemImage: "pause") { send("pause") }
                        }
                        Button("We are done", systemImage: "checkmark.circle") { if session.openCards.isEmpty { askDone = true } else { showOpen = true } }
                    } label: {
                        Label("Room controls", systemImage: "ellipsis.circle")
                    }
                }
            }
        }
        .confirmationDialog("Finish this room?", isPresented: $askDone, titleVisibility: .visible) {
            Button("We are done") { send("done") }
            Button("Keep going", role: .cancel) {}
        } message: {
            Text("Workers finish or stop, then you get the summary.")
        }
        .sheet(isPresented: $showOpen) { RoomOpenCards(session: session) { send("done") } }
        .task(id: session.spokeSerial) {
            said = nil
            guard let message = session.spoke, message.kind != "system",
                  let member = session.member(message.from), member.role != "owner" else { return }
            let remaining = min(6, message.at / 1000 + 6 - Date.now.timeIntervalSince1970)
            guard remaining > 0 else { return }
            said = message
            try? await Task.sleep(for: .seconds(remaining))
            if !Task.isCancelled { said = nil }
        }
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await session.watch()
        }
    }

    private var title: some View {
        VStack(spacing: 1) {
            Text(session.room?.title ?? "Room").font(Clean.title(.subheadline)).lineLimit(1)
            if let room = session.room {
                HStack(spacing: 5) {
                    Circle().fill(room.mark).frame(width: 5, height: 5)
                    Text("Round \(room.round), \(room.stateWords)")
                }
                .font(Dial.text(.caption2)).foregroundStyle(Clean.dim)
            }
        }
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .accessibilityElement(children: .combine)
    }

    private func send(_ action: String) { Task { await session.control(action) } }
}

/// Everybody's short messages, the small live graph above them, and your field below.
private struct RoomChat: View {
    var session: RoomSession
    var openBoard: () -> Void
    @State private var selected: String?
    @State private var folded = false
    @State private var scrolling = false
    @State private var away: CGFloat = 0
    @State private var text = ""
    @State private var sending = false
    @FocusState private var typing: Bool
    @Environment(\.accessibilityReduceMotion) private var still
    @Environment(\.dynamicTypeSize) private var type
    @Environment(\.horizontalSizeClass) private var width

    private var members: [RoomMember] {
        var members = session.room?.members ?? []
        if !members.isEmpty, !members.contains(where: { $0.role == "owner" }) {
            members.append(RoomMember(id: "you", role: "owner", name: "You", harness: ""))
        }
        return members
    }

    private var shown: [RoomMessage] {
        guard let selected else { return session.messages }
        return session.messages.filter { m in
            m.from == selected || m.to.contains(selected)
                || (members.first { $0.id == selected }?.role == "owner" && member(m.from)?.role == "owner")
        }
    }

    private func member(_ id: String) -> RoomMember? {
        members.first { $0.id == id } ?? (["you", "owner"].contains(id) ? members.first { $0.role == "owner" } : nil)
    }

    var body: some View {
        VStack(spacing: 0) {
            if !members.isEmpty {
                Group {
                    if folded || typing || type.isAccessibilitySize {
                        RoomStrip(members: members, speaker: session.spoke?.from, selected: $selected)
                    } else {
                        RoomGraph(members: members, spoke: session.spoke, serial: session.spokeSerial, selected: $selected, share: share)
                            .padding(.horizontal, 10).padding(.vertical, 10)
                    }
                }
                .transition(.opacity)
            }
            VStack(spacing: 0) {
                if !session.cards.isEmpty { boardRow }
                chat.safeAreaInset(edge: .bottom, spacing: 0) { bottom }
            }
            .padding(.top, 10).padding(.horizontal, 6)
            .lightSheet()
            // The field's own ground keeps to the sheet's round corners.
            .clipShape(UnevenRoundedRectangle(topLeadingRadius: 34, bottomLeadingRadius: 46, bottomTrailingRadius: 46,
                                              topTrailingRadius: 34, style: .continuous))
            .padding(.horizontal, 8).padding(.bottom, 4)
        }
        .animation(still || typing ? nil : Clean.fold, value: folded)
    }

    /// What is on now and how many are next, always in sight.
    private var boardRow: some View {
        let now = session.column("now"), next = session.column("next").count
        return Button(action: openBoard) {
            HStack(spacing: 8) {
                if let first = now.first {
                    RoomWorking().frame(width: 9, height: 9)
                    Text(first.title.isEmpty ? first.words : first.title).lineLimit(1)
                    if now.count > 1 { Text("+\(now.count - 1)").foregroundStyle(Clean.dim) }
                } else {
                    Text("Nothing on now").foregroundStyle(Clean.dim)
                }
                Spacer(minLength: 8)
                Text("\(next) next").foregroundStyle(Clean.dim).monospacedDigit().layoutPriority(1)
                Image(systemName: "chevron.right").font(Dial.text(.caption2).weight(.semibold)).foregroundStyle(Clean.dim)
            }
            .font(Dial.text(.footnote))
            .padding(.horizontal, 18).frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens the board")
        .overlay(alignment: .bottom) { Rectangle().fill(Dial.ink.opacity(0.08)).frame(height: 0.5) }
    }

    /// Done out of this round's tasks: every tick is one of them.
    private var share: Double? {
        let tasks = session.tasks.filter { $0.round == session.room?.round }
        return tasks.isEmpty ? nil : Double(tasks.filter { $0.state == "done" }.count) / Double(tasks.count)
    }

    private var chat: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 16) {
                if session.room == nil {
                    if let error = session.error { CleanError(text: error) } else { Sleeping(text: "Waking the room…") }
                } else if shown.isEmpty {
                    Text(selected == nil ? "Nobody has said anything yet." : "Nothing from them yet.")
                        .font(Dial.text(.subheadline)).foregroundStyle(Clean.dim)
                }
                ForEach(shown) { m in
                    row(m)
                    if asksAboutTests(m) {
                        ButtonRow {
                            ForEach(["accept tests", "keep my tests"], id: \.self) { words in
                                Button(words) { answerTests(words) }.buttonStyle(DialPillStyle()).disabled(sending)
                            }
                        }
                    }
                }
                ForEach(app.outbox.messages(queue)) { message in
                    OutgoingBubble(message: message, edit: { _, words, _ in text = words })
                }
                if let room = session.room, room.state == .done {
                    RoomDone(room: room, summary: summary, results: session.results.count, reused: session.reused.count)
                    if let left = room.unchecked, !left.isEmpty { RoomUncheckedCard(session: session, left: left) }
                }
            }
            .padding(.horizontal, 18).padding(.vertical, 14)
        }
        .defaultScrollAnchor(.bottom)
        .scrollDismissesKeyboard(.interactively)
        .onChange(of: session.messages.count) { app.outbox.arrived(queue, userTexts: ownWords) }
        .onAppear { if text.isEmpty { text = app.outgoing[queue]?.text ?? "" } }
        .onChange(of: text) { app.outgoing[queue, default: .init()].text = text }
        .onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height - $0.visibleRect.maxY } action: { _, gap in
            away = gap
            if scrolling && gap > 60 { folded = true }
        }
        .onScrollPhaseChange { _, phase in
            scrolling = phase == .interacting || phase == .decelerating
            // Back at the newest line and at rest: the graph opens again.
            if phase == .idle && away < 8 { folded = false }
        }
    }

    private var summary: String? {
        session.messages.last { m in
            member(m.from)?.role == "lead" && ["result", "say", "system"].contains(m.kind)
        }?.text
    }

    /// The engine's question about changed tests, while it has not been answered. The pills say its own words.
    private func asksAboutTests(_ m: RoomMessage) -> Bool {
        let words = ["accept tests", "keep my tests"]
        guard m.kind == "question", words.allSatisfy({ m.text.localizedCaseInsensitiveContains("\"\($0)\"") }),
              session.room?.state.ended == false,
              session.messages.last(where: { $0.kind == "question" && $0.text.localizedCaseInsensitiveContains("\"accept tests\"") })?.id == m.id
        else { return false }
        return !session.messages.contains { later in
            later.at >= m.at && member(later.from)?.role == "owner"
                && words.contains(later.text.trimmingCharacters(in: .whitespacesAndNewlines.union(.punctuationCharacters)).lowercased())
        }
    }

    private func answerTests(_ words: String) {
        guard !sending else { return }
        sending = true
        Task {
            _ = await session.say(words, to: nil)
            sending = false
        }
    }

    @ViewBuilder private func row(_ m: RoomMessage) -> some View {
        let who = member(m.from)
        if m.kind == "system" {
            Text(m.text).font(Dial.text(.caption)).foregroundStyle(Clean.dim).frame(maxWidth: .infinity)
        } else if who?.role == "lead" && m.text.hasPrefix("Added ") && m.text.contains("to the board") {
            // The lead's word that your message became cards: one small line that opens them.
            Button(action: openBoard) {
                HStack(spacing: 6) {
                    Image(systemName: "rectangle.stack.badge.plus")
                    Text(m.text).multilineTextAlignment(.leading)
                    Image(systemName: "chevron.right").font(Dial.text(.caption2).weight(.semibold))
                }
                .font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(PressStyle())
            .accessibilityHint("Opens the board")
        } else if who?.role == "owner" {
            Text(m.text)
                .padding(.horizontal, 15).padding(.vertical, 9)
                .darkCapsule(radius: 18)
                .padding(.leading, 40)
                .frame(maxWidth: .infinity, alignment: .trailing)
                .textSelection(.enabled)
                .accessibilityLabel("You: \(m.text)")
        } else {
            HStack(alignment: .top, spacing: 10) {
                RoomFace(member: who).frame(width: 24, height: 20).padding(.top, 2)
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 6) {
                        Text(who?.name ?? m.from).fontWeight(.semibold)
                        if let tag = Self.tag(m.kind) {
                            Text(tag).foregroundStyle(m.kind == "question" ? Dial.ink : Clean.dim)
                        }
                    }
                    .font(Dial.text(.footnote))
                    Text(m.text).textSelection(.enabled)
                    ForEach(m.attachments, id: \.self) { RoomAttachmentLine(item: $0) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .accessibilityElement(children: .combine)
        }
    }

    private static func tag(_ kind: String) -> String? {
        switch kind {
        case "plan": "plan"
        case "advice": "advice"
        case "find": "found"
        case "result": "result"
        case "question": "asks you"
        default: nil
        }
    }

    // MARK: Bottom

    private var app: AppModel { .shared }
    private var queue: String { PhoneRoute.room + session.id }
    private var ownWords: [String] { session.messages.filter { member($0.from)?.role == "owner" }.map(\.text) }

    private var words: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var note: (text: String, action: String?, run: String?)? {
        guard let room = session.room else { return nil }
        switch room.state {
        case .setup: return ("Ready. Nothing runs yet.", "Start", "start")
        case .resting: return ("Resting. \(room.restingWhy ?? "A limit or the computer needs a break.") It goes on by itself. Nothing is lost.", nil, nil)
        case .asking: return ("They want your direction. Say which way to go.", nil, nil)
        case .paused: return ("Paused. Nothing runs until you go on.", "Go on", "resume")
        case .finishing: return ("Wrapping up. The summary comes next.", nil, nil)
        case .failed: return ("This room stopped with a problem.", "Try again", "resume")
        case .running, .done: return nil
        }
    }

    @ViewBuilder private var bottom: some View {
        if session.room != nil {
            VStack(alignment: .leading, spacing: 6) {
                if let room = session.room, room.state == .resting, let until = room.resumes {
                    // The real reset, counted down by the system.
                    HStack(spacing: 4) {
                        RoomCountdown(until: until)
                        if let account = room.waitsFor { Text(account).lineLimit(2) }
                    }
                    .font(Dial.text(.footnote).weight(.medium)).foregroundStyle(Dial.ink)
                    .accessibilityElement(children: .combine)
                }
                if let note {
                    HStack(spacing: 10) {
                        Text(note.text).font(Dial.text(.footnote)).foregroundStyle(session.room?.state == .asking ? Dial.ink : Clean.dim)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if let action = note.action, let run = note.run {
                            Button(action) { Task { await session.control(run) } }.buttonStyle(CleanButtonStyle())
                        }
                    }
                }
                CleanError(text: session.room == nil ? nil : session.error)
                if session.error != nil {
                    Button("Try again") { Task { _ = await session.refresh() } }
                }
                if session.room?.state.ended != true {
                    HStack(alignment: .bottom, spacing: 6) {
                        TextField("", text: $text, prompt: Text(prompt).foregroundStyle(Clean.dim), axis: .vertical)
                            .accessibilityLabel(prompt)
                            .lineLimit(1...(type.isAccessibilitySize ? 2 : 5))
                            .tint(Dial.ink)
                            .focused($typing)
                            .padding(.vertical, 10).padding(.leading, 10).frame(minHeight: 44)
                        Button(action: send) {
                            Image(systemName: "arrow.up").font(Dial.text(.body).weight(.bold)).foregroundStyle(Dial.page)
                                .frame(width: 34, height: 34)
                                .background(words.isEmpty || sending ? Clean.dim : Dial.ink, in: Circle())
                                .cleanTarget()
                        }
                        .buttonStyle(PressStyle())
                        .disabled(words.isEmpty || sending)
                        .accessibilityLabel("Send")
                    }
                    .padding(5)
                    .darkCapsule(radius: 29)
                }
            }
            .padding(.horizontal, 12).padding(.bottom, 8).padding(.top, 6)
            .background(Dial.page)
        }
    }

    private var target: RoomMember? { selected.flatMap(member).flatMap { $0.role == "owner" ? nil : $0 } }
    private var prompt: String { target.map { "Say to \($0.name)" } ?? "Say to everyone" }

    private func send() {
        let line = words
        guard !line.isEmpty else { return }
        text = ""
        app.say(line, to: queue, recipients: target.map { [$0.id] }, seen: ownWords)
    }
}

/// Before the end: what is still open on the board. Park it, drop it, or go back and let them finish.
private struct RoomOpenCards: View {
    var session: RoomSession
    var done: () -> Void
    @State private var removing: RoomCard?
    @State private var busy = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let open = session.openCards
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text(open.isEmpty ? "Nothing is left open" : "Still open: \(open.count)")
                    .font(Clean.title(.title3)).accessibilityAddTraits(.isHeader)
                CleanError(text: session.error)
                ForEach(open) { card in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(card.words).font(Dial.text(.callout))
                        HStack(spacing: 16) {
                            Text(card.column.capitalized).font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                            Spacer(minLength: 0)
                            Button("Park") { Task { await session.change(RoomCardChange(id: card.id, move: .init(column: "parked"))) } }
                            Button("Drop", role: .destructive) { removing = card }.foregroundStyle(Dial.red)
                        }
                        .font(Dial.text(.subheadline).weight(.medium)).buttonStyle(CleanTextAction())
                    }
                    .cleanCard(padding: 14, radius: 16)
                }
            }
            .padding(20)
        }
        .safeAreaInset(edge: .bottom) {
            ButtonRow {
                if !open.isEmpty { Button("Let them finish first") { dismiss() }.buttonStyle(CleanButtonStyle()) }
                Button(open.isEmpty ? "We are done" : "Park the rest, we are done") {
                    busy = true
                    Task {
                        defer { busy = false }
                        for card in open {
                            // Nothing ends while a card could not be parked.
                            guard await session.change(RoomCardChange(id: card.id, move: .init(column: "parked"))) else { return }
                        }
                        dismiss()
                        done()
                    }
                }
                .buttonStyle(CleanButtonStyle(primary: true))
                .disabled(busy)
            }
            .padding(.horizontal, 18).padding(.vertical, 8)
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .alert("Drop this card?", isPresented: Binding { removing != nil } set: { if !$0 { removing = nil } }, presenting: removing) { card in
            Button("Keep it", role: .cancel) {}
            Button("Drop", role: .destructive) { Task { await session.change(RoomCardChange(id: card.id, remove: true)) } }
        } message: { card in
            Text("“\(card.words)” leaves the board for good.")
        }
    }
}

/// Done, but some of it was never checked. Both choices leave the branches where they are.
private struct RoomUncheckedCard: View {
    var session: RoomSession
    var left: [RoomUnchecked]
    @State private var busy = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Finished, but not checked").font(Dial.text(.headline)).accessibilityAddTraits(.isHeader)
            ForEach(left, id: \.self) { Text($0.title).font(Dial.text(.subheadline)).foregroundStyle(Clean.dim) }
            ButtonRow {
                choice("Take it anyway", "take")
                choice("Leave it", "leave")
            }
        }
        .cleanCard()
    }

    private func choice(_ label: String, _ action: String) -> some View {
        Button(label) {
            busy = true
            Task {
                await session.control(action)
                busy = false
            }
        }
        .buttonStyle(DialPillStyle())
        .disabled(busy)
    }
}

/// A link opens only when it is a web address; anything else is just named.
struct RoomAttachmentLine: View {
    var item: RoomAttachment
    var body: some View {
        if let url = RoomLink.web(item.ref) {
            Link(destination: url) { label.cleanTarget() }.tint(Dial.ink)
        } else {
            label.foregroundStyle(Clean.dim)
        }
    }
    private var label: some View {
        Label(item.title, systemImage: item.kind == "image" ? "photo" : item.kind == "link" ? "link" : item.kind == "diff" ? "plusminus" : "doc")
            .font(Dial.text(.footnote)).lineLimit(2)
    }
}

enum RoomLink {
    static func web(_ string: String?) -> URL? {
        guard let string, let url = URL(string: string), ["http", "https"].contains(url.scheme?.lowercased() ?? ""), url.host() != nil else { return nil }
        return url
    }
}

/// The end: the crew's lines run into one point, once, and then the summary.
private struct RoomDone: View {
    var room: Room
    var summary: String?
    var results: Int
    var reused: Int
    @State private var drawn = false
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        VStack(spacing: 14) {
            VStack(spacing: 0) {
                HStack(spacing: 0) {
                    ForEach(room.members.prefix(6)) { m in
                        Creature(kind: m.kind, color: Dial.ink).frame(width: 24, height: 20).frame(maxWidth: .infinity)
                    }
                }
                Threads(count: min(6, room.members.count))
                    .trim(from: 0, to: drawn ? 1 : 0)
                    .stroke(Dial.ink.opacity(0.7), style: .init(lineWidth: 1.2, lineCap: .round))
                    .frame(height: 46)
                    .animation(still ? nil : Clean.pass, value: drawn)
                Image(systemName: "checkmark").font(Dial.text(.title3).weight(.bold)).foregroundStyle(Dial.page)
                    .frame(width: 44, height: 44).background(Dial.ink, in: Circle())
                    .scaleEffect(drawn || still ? 1 : 0.6)
                    .opacity(drawn ? 1 : 0)
                    .animation(still ? Clean.ink : Clean.reveal.delay(0.28), value: drawn)
            }
            .accessibilityHidden(true)
            Text("We are done").font(Clean.title(.title2)).accessibilityAddTraits(.isHeader)
            Text("\(room.round) rounds, \(results) results, \(reused) reused")
                .font(Dial.text(.footnote)).foregroundStyle(Clean.dim).monospacedDigit()
            if let summary { Text(summary).multilineTextAlignment(.center).textSelection(.enabled) }
        }
        .frame(maxWidth: .infinity)
        .cleanCard(padding: 20)
        .onAppear { drawn = true }
        .sensoryFeedback(.success, trigger: drawn)
    }

    private struct Threads: Shape {
        var count: Int
        func path(in r: CGRect) -> Path {
            var p = Path()
            for i in 0..<max(0, count) {
                let x = r.width * (CGFloat(i) + 0.5) / CGFloat(count)
                p.move(to: CGPoint(x: x, y: 4))
                p.addCurve(to: CGPoint(x: r.midX, y: r.maxY), control1: CGPoint(x: x, y: r.maxY * 0.7),
                           control2: CGPoint(x: r.midX, y: r.maxY * 0.35))
            }
            return p
        }
    }
}
