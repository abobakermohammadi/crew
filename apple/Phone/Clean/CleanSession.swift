import SwiftUI

/// A session: title, a ring for the context window, readable text, and the field at the bottom.
struct CleanSession: View {
    /// A new chat's page opens under its first id and stays when the real one takes over.
    private var page: String
    @Binding var path: [String]
    var model = AppModel.shared
    var clean = CleanModel.shared
    @Environment(\.scenePhase) private var scenePhase
    @State private var error: String?
    @State private var showContext = false
    @State private var showHandoff = false
    @State private var showMove = false
    @State private var sentCount = 0
    @State private var dictation = Dictation()
    @State private var since: SinceYouLeft?
    /// Only a chat that was read up to date moves the mark.
    @State private var caughtUp = false
    @State private var jumps = 0
    @State private var forking = false
    @State private var undoing: ChatMessage?

    init(id: String, path: Binding<[String]>) {
        page = id
        _path = path
    }

    private var id: String { model.aliases[page] ?? page }
    private var agent: Agent? { model.shown(id) }
    private var queued: [OutgoingMessage] { model.outbox.messages(id) }
    private var feed: TerminalFeed { model.feed(id) }
    private var boss: Agent? { agent.flatMap { Teams.boss(of: $0, in: model.state) } }
    private var workers: [Agent] { model.state.workers(of: id) }
    private var needs: [Need] {
        Need.list(model.state).filter { need in
            let asker: String? = switch need {
            case .approval(let a): a.agentId
            case .hands(let h): h.agentId
            }
            guard let agent = model.agent(asker) else { return false }
            return agent.id == id || Teams.boss(of: agent, in: model.state)?.id == id
        }
    }

    @State private var picture: PictureShow?

    @ViewBuilder private func pictures(_ images: [StepImage]?, height: CGFloat, mine: Bool = false) -> some View {
        if let images, !images.isEmpty {
            PictureStrip(files: images, chat: id, client: try? model.client(), height: height, trailing: mine) { picture = $0 }
        }
    }

    var body: some View {
        ScrollViewReader { proxy in
        ScrollView {
            // Not lazy, for the same reason as Alfred's: at most 60 messages.
            VStack(alignment: .leading, spacing: 22) {
                if let from = agent?.forkedFrom {
                    Button("Forked from " + (model.agent(from)?.title ?? "an earlier chat") + " ›") { path.append(from) }
                        .font(Dial.text(.footnote)).foregroundStyle(Clean.dim).buttonStyle(CleanTextAction())
                }
                if !feed.loaded && error == nil && queued.isEmpty { Sleeping(kind: agent?.kind ?? .claude, text: "Fetching the chat…") }
                if feed.loaded && feed.rows.isEmpty && queued.isEmpty { Sleeping(kind: agent?.kind ?? .claude, text: "Nothing here yet. Say what to do.") }
                let blocks = Block.from(feed.rows)
                // The line sits above the first thing that came after you left.
                let first = since.flatMap { since in blocks.first { !since.new.isDisjoint(with: $0.messages) }?.id }
                ForEach(blocks) { block in
                    if block.id == first, let since { SinceLine(since: since) { jump(proxy, to: since.target ?? block.id) } }
                    switch block {
                    case .you(let m):
                        pictures(m.images, height: 96, mine: true)
                        YouBubble(text: m.text, copies: false).modifier(menu(m))
                    case .said(let m, _):
                        pictures(m.images, height: 150)
                        Markdown(text: m.text, arriving: feed.fresh.contains(m.id)).frame(maxWidth: .infinity, alignment: .leading)
                            .modifier(menu(m, asked: asked(before: m.id)))
                    case .tools(let list):
                        ToolsLine(rows: list, feed: feed)
                        pictures(list.flatMap { $0.images ?? [] }, height: 64)
                    }
                }
                ForEach(queued) { message in
                    OutgoingBubble(message: message, edit: edit, newChat: agent.flatMap { agent in
                        clean.projects?.projects.first { $0.name == agent.project }.map { project in
                            { text in clean.sheet = .newChat(project, task: text) }
                        }
                    })
                }
                if let agent { ForEach(model.queued[id] ?? []) { WaitingRow(agent: agent, waiting: $0) } }
                // One quiet line while the tool starts.
                if let starting = model.outbox.starting(id), feed.rows.isEmpty, !queued.contains(where: { if case .failed = $0.state { true } else { false } }) {
                    HStack(spacing: 10) {
                        Creature(kind: AgentKind(rawValue: starting.new.pick.harness) ?? .other, color: Dial.ink).frame(width: 24, height: 20)
                        WorkingMark()
                        Text(starting.line).foregroundStyle(Clean.dim)
                    }
                    .font(Dial.text(.subheadline))
                    .accessibilityElement(children: .combine)
                }
                // Only requests are new: the line goes right before them.
                if first == nil, let since, let target = since.target { SinceLine(since: since) { jump(proxy, to: target) } }
                if !workers.isEmpty { Branches(workers: workers) { path.append($0) } }
                if let live = feed.live { liveLine(live) }
                else if agent?.state == .done && feed.loaded { Text("Your turn").font(Dial.text(.footnote)).foregroundStyle(Clean.dim) }
                if forking { Text("Forking…").font(Dial.text(.footnote)).foregroundStyle(Clean.dim) }
                CleanError(text: error)
                Color.clear.frame(height: 1).id("bottom")
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
        }
        .modifier(StickToBottom(jump: sentCount, stamp: "\(feed.newestStamp) \(queued.count)", hold: jumps))
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: 0) {
                CleanBanner().padding(.horizontal, 20)
                if let agent, !agent.isChief {
                    WorkBar(id: id, stamp: "\(agent.state.rawValue) \(feed.rows.last?.id ?? "")") { path.append($0) }
                }
                AskDock(items: needs, path: $path)
                if let agent = model.agent(id) { PhoneLimitLine(agent: agent, last: feed.rows.last?.id) }
                bottom
            }
            .padding(.top, 6)
            .background(Dial.page)
        }
        .background(Dial.page.ignoresSafeArea())
        .onAppear {
            clean.viewing = id
            clean.unread.remove(id)
        }
        .onDisappear {
            if clean.viewing == id { clean.viewing = nil }
            leave()
        }
        .onChange(of: scenePhase) { if scenePhase == .background { leave() } }
        .navigationTitle(agent?.title ?? "Session")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
        .toolbar { toolbar }
        .pictureNotes($picture)
        .sheet(item: $undoing) { UndoSheet(agent: id, message: $0) }
        .sheet(isPresented: $showContext) { if let agent { ContextSheet(agent: agent) } }
        .sheet(isPresented: $showHandoff) { CleanHandoff(from: id) }
        .sheet(isPresented: $showMove) { if let agent { CleanMove(agent: agent) { path.append($0) } } }
        .task { if clean.projects == nil { await clean.refresh() } }
        .task {
            switch model.screen {
            case "context", "todos": showContext = true
            case "handoff": showHandoff = true
            case "move": showMove = true
            #if DEBUG
            case "notes":
                let photo = UIGraphicsImageRenderer(size: CGSize(width: 900, height: 1400)).pngData { c in
                    UIColor(red: 0.1, green: 0.55, blue: 0.75, alpha: 1).setFill(); c.fill(CGRect(x: 0, y: 0, width: 900, height: 1400))
                    UIColor.white.setFill(); c.cgContext.fillEllipse(in: CGRect(x: 250, y: 450, width: 400, height: 400))
                }
                picture = .local([Attachment(name: "Cover.png", data: photo)], index: 0, chat: id)
            #endif
            default: break
            }
        }
        .task(id: "\(scenePhase == .active) \(CrewStore.shared.kick) \(id)") {
            // A chat that has no id yet has no transcript to read.
            guard scenePhase == .active, !Outgoing.isProvisional(id) else { return }
            if !caughtUp { await catchUp() }
            await followChat(id, model: model, failed: { error = $0 }, applied: { _ in })
        }
    }

    /// One plain read first, so only what happened before you came back is counted.
    private func catchUp() async {
        guard let chat = try? await model.chat(id, since: nil, wait: 0), !Task.isCancelled else { return }
        feed.apply(chat)
        model.heard(chat, in: id)
        since = ReadMark.load(id).flatMap { SinceYouLeft.count(since: $0, rows: feed.rows, needs: needs) }
        caughtUp = true
    }

    private func leave() {
        guard caughtUp else { return }
        ReadMark.save(id, rows: feed.rows, at: model.state.at)
    }

    private func jump(_ proxy: ScrollViewProxy, to target: String) {
        jumps += 1
        proxy.scrollTo(target, anchor: .center)
    }

    private func asked(before message: String) -> String? {
        guard let i = feed.rows.firstIndex(where: { $0.id == message }) else { return nil }
        return feed.rows[..<i].last { $0.role == .you }?.text
    }

    private func menu(_ message: ChatMessage, asked: String? = nil) -> MessageMenu {
        MessageMenu(message: message, agent: model.agent(id), asked: asked, last: feed.rows.last?.id == message.id,
                    fork: fork, undo: { undoing = $0 })
    }

    private func fork(_ message: String) {
        guard !forking else { return }
        forking = true
        error = nil
        Task {
            defer { forking = false }
            do { path.append(try await model.fork(id, from: message)) }
            catch { self.error = error.localizedDescription }
        }
    }

    private func edit(_ chat: String, _ text: String, _ files: [Attachment]) {
        guard Outgoing.isProvisional(chat) else { return model.takeBack(chat, text, files) }
        // The chat never started: its words go back to the new chat page.
        let project = clean.projects?.projects.first { $0.name == agent?.project }
        if !path.isEmpty { path.removeLast() }
        clean.sheet = .newChat(project, task: text)
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .principal) {
            HStack(spacing: 5) {
                Text(agent?.title ?? "Session")
                    .font(.system(.footnote, weight: .semibold)).multilineTextAlignment(.center).lineLimit(2)
                if agent?.claudeApp == "on" {
                    Image(systemName: "iphone.radiowaves.left.and.right").font(.system(.footnote)).foregroundStyle(Clean.dim)
                        .accessibilityLabel("Also in the Claude app")
                }
            }
            .dynamicTypeSize(...DynamicTypeSize.xxLarge)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
        }
        // Nothing to show or do until the chat is there.
        if let agent = model.agent(id) {
            ToolbarItem(placement: .topBarTrailing) {
                Button { showContext = true } label: { ContextRing(context: agent.context) }
                    .accessibilityLabel(ContextRing.spoken(agent.context))
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    if agent.canStop {
                        Button("Stop", systemImage: "stop.circle", role: .destructive) {
                            Task { do { try await model.stop(id) } catch { self.error = error.localizedDescription } }
                        }
                    }
                    if boss == nil {
                        if !agent.isChief { Button("Continue on…", systemImage: "laptopcomputer.and.arrow.down") { showMove = true } }
                    }
                    // Only where the Mac offers it: Claude chats it can also serve to the Claude app.
                    if let reach = agent.claudeApp {
                        Toggle(isOn: Binding { reach != "off" } set: { claudeApp($0) }) {
                            Label("Also in the Claude app", systemImage: "iphone")
                            if reach == "away" { Text("Not reachable there right now") }
                        }
                    }
                    if feed.rows.contains(where: { $0.role == .agent }) {
                        Button("Pass to another agent", systemImage: "arrowshape.turn.up.right") { showHandoff = true }
                    }
                } label: {
                    Image(systemName: "ellipsis").cleanTarget()
                }
                .accessibilityLabel("Session actions")
            }
        }
    }

    private func claudeApp(_ on: Bool) {
        guard !model.demo, let client = CrewStore.shared.client else { return }
        error = nil
        Task {
            do {
                try await client.claudeApp(agent: id, on: on)
                await CrewStore.shared.refresh()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func liveLine(_ live: LiveTurn) -> some View {
        HStack(spacing: 10) {
            if let agent { Creature(kind: agent.kind, color: Dial.ink).frame(width: 24, height: 20) }
            WorkingMark()
            Text("\(live.verb)…").foregroundStyle(Clean.dim)
            // The system counts this one: no timer of ours.
            Text(Date(timeIntervalSince1970: Double(live.startedAt) / 1000), style: .timer)
                .foregroundStyle(Clean.dim).monospacedDigit()
        }
        .font(Dial.text(.subheadline))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Working: \(live.verb)")
    }

    @ViewBuilder private var bottom: some View {
        if let agent, let boss {
            VStack(spacing: 8) {
                Text("A worker is read only. Steer it through its lead.").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                Button("Message \(toolName(boss.tool))") { path.append(boss.id) }.buttonStyle(CleanButtonStyle(primary: true))
            }
            .padding()
            .frame(maxWidth: .infinity)
            .accessibilityLabel("\(agent.title) is a worker")
        } else if let agent {
            CleanComposer(agent: agent, path: $path, sent: { sentCount += 1 }, canPick: model.agent(id) != nil,
                          handoff: { showHandoff = true }, dictation: dictation)
        } else {
            Text("This session is gone.").font(Dial.text(.footnote)).foregroundStyle(Clean.dim).padding()
        }
    }

}

/// Percent when the tool says how big the window is, tokens when it doesn't.
struct ContextRing: View {
    var context: ContextUse?
    var body: some View {
        Ring(fraction: context.flatMap { c in c.max.map { c.used / max(1, $0) } }, label: Self.label(context), size: 32)
    }
    static func label(_ context: ContextUse?) -> String {
        guard let context else { return "" }
        // Without the window's size there is no percent, and a token count doesn't fit: it is on the card.
        if let max = context.max, max > 0 { return "\(Int((context.used / max * 100).rounded()))" }
        return ""
    }
    static func tokens(_ n: Double) -> String { n >= 1_000_000 ? "\((n / 1_000_000).formatted(.number.precision(.fractionLength(0...1))))M" : n >= 1000 ? "\(Int((n / 1000).rounded()))k" : "\(Int(n))" }
    static func spoken(_ context: ContextUse?) -> String {
        guard let context else { return "Context window, unknown" }
        if let max = context.max, max > 0 { return "Context window \(Int(context.used / max * 100)) percent used" }
        return "Context window, \(Int(context.used)) tokens used"
    }
}

private struct ContextSheet: View {
    var agent: Agent
    var clean = CleanModel.shared
    var model = AppModel.shared
    @State private var todos: [TodoItem] = []
    @State private var space: ChatSpace?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let space { SpaceCard(space: space) }
                else if let context = agent.context {
                    MeterBar(name: "Chat space",
                             value: context.max.map { "\(ContextRing.tokens(context.used)) of \(ContextRing.tokens($0))" }
                                ?? "\(ContextRing.tokens(context.used)) used",
                             fraction: context.max.map { context.used / max(1, $0) })
                } else {
                    MeterBar(name: "Chat space", value: "Not reported", fraction: nil)
                }
                if !todos.isEmpty { TodoCard(items: todos) }
                if let tool = clean.limits?.tools.first(where: { $0.id == (agent.harness == "agy" ? "antigravity" : agent.harness ?? agent.kind.rawValue) }) {
                    LimitRows(tool: tool)
                } else {
                    Text("Limits for \(toolName(agent.tool)) are not known.").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                }
                LabeledContent("Model", value: agent.model ?? "–")
                LabeledContent("Effort", value: agent.effort ?? "–")
                LabeledContent("Runs on", value: agent.machine)
            }
            .padding(22)
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .presentationBackground(Dial.page)
        .task { await clean.refresh() }
        // An older Mac has no parts: the total above stays.
        .task { space = try? await model.space(agent.id) }
        .task {
            while !Task.isCancelled {
                if let list = try? await model.todos(agent.id) { todos = list }
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }
}

/// The Mac's "Chat space": the total, the window when known, and what fills it when the Mac can tell.
private struct SpaceCard: View {
    var space: ChatSpace

    private static func color(_ name: String) -> Color {
        switch name {
        case "Your messages": Theme.blue
        case "Answers": Theme.orange
        case "Files and commands": Theme.green
        case "Setup": Theme.yellow
        default: Theme.dim
        }
    }

    var body: some View {
        let whole = Double(max(1, space.max ?? space.total))
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                Text("Chat space").font(Dial.text(.headline)).accessibilityAddTraits(.isHeader)
                Spacer(minLength: 8)
                Text(space.max.map { "\(tokens(space.total)) of \(tokens($0))" } ?? "\(tokens(space.total)) used")
                    .font(Dial.text(.footnote)).foregroundStyle(Clean.dim).monospacedDigit()
            }
            if space.max != nil || !space.parts.isEmpty {
                GeometryReader { geo in
                    HStack(spacing: 1) {
                        if space.parts.isEmpty { Dial.ink.frame(width: geo.size.width * min(1, Double(space.total) / whole)) }
                        ForEach(space.parts, id: \.name) { part in
                            Self.color(part.name).frame(width: max(0, geo.size.width * Double(part.tokens) / whole - 1))
                        }
                        Spacer(minLength: 0)
                    }
                }
                .frame(height: 6)
                .background(Dial.raised)
                .clipShape(Capsule())
                .accessibilityHidden(true)
            }
            ForEach(space.parts, id: \.name) { part in row(part.name, part.tokens, whole: whole, color: Self.color(part.name)) }
            if let max = space.max { row("Free space", Swift.max(0, max - space.total), whole: whole, color: Dial.raised) }
            if space.estimated { Text("The parts are estimates.").font(Dial.text(.footnote)).foregroundStyle(Clean.dim) }
        }
    }

    private func tokens(_ n: Int) -> String { ContextRing.tokens(Double(n)) }

    private func row(_ name: String, _ count: Int, whole: Double, color: Color) -> some View {
        HStack(spacing: 8) {
            Circle().fill(color).frame(width: 8, height: 8).accessibilityHidden(true)
            Text(name)
            Spacer(minLength: 8)
            Text(tokens(count)).foregroundStyle(Clean.dim)
            Text("\(Int((Double(count) / whole * 100).rounded()))%").frame(minWidth: 40, alignment: .trailing)
        }
        .font(Dial.text(.footnote)).monospacedDigit()
        .accessibilityElement(children: .combine)
    }
}
