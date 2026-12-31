import SwiftUI

/// The session screen: a terminal. Header, the "●" / "└" rows, inline approvals, the live line and a prompt.
struct ChatView: View {
    var id: String
    @Binding var path: [String]
    var model = AppModel.shared
    @Environment(\.scenePhase) private var scenePhase
    @State private var error: String?
    @State private var reload = 0
    @State private var stopping = false
    @State private var showHandoff = false
    @State private var showMove = false
    @State private var picker: PickerModel?
    @State private var selecting: Selection?
    /// Output of slash commands and answers. Screen only.
    @State private var notes: [Note] = []
    /// False once you scroll up; new output then waits behind "↓ new".
    @State private var following = true
    @State private var unseen = false

    private struct Note: Identifiable { let id = UUID(); var text: String }
    private struct Selection: Identifiable { let id = UUID(); var text: String }

    private var agent: Agent? { model.agent(id) }
    private var feed: TerminalFeed { model.feed(id) }
    private var approvals: [Approval] { model.state.approvals.filter { $0.agentId == id }.sorted { $0.at < $1.at } }
    /// This agent's, or one of its workers'.
    private var hands: [Hands] {
        (model.state.hands ?? []).filter { item in
            guard let asker = model.agent(item.agentId) else { return false }
            return asker.id == id || Teams.boss(of: asker, in: model.state)?.id == id
        }
    }
    private var accent: Color { agent?.kind.color ?? Theme.orange }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                transcript
                    .font(Theme.mono(.footnote))
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
            }
            .defaultScrollAnchor(.bottom, for: .initialOffset)
            .scrollDismissesKeyboard(.interactively)
            .onScrollPhaseChange { _, phase, context in
                if phase == .interacting {
                    following = false
                } else if phase == .idle {
                    following = context.geometry.visibleRect.maxY >= context.geometry.contentSize.height - 40
                    if following { unseen = false }
                }
            }
            // Content height, and visible height for when the keyboard comes and goes.
            .onScrollGeometryChange(for: CGSize.self) {
                CGSize(width: $0.contentSize.height, height: $0.containerSize.height)
            } action: { old, new in
                if following { proxy.scrollTo("bottom", anchor: .bottom) } else if new.width > old.width { unseen = true }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                VStack(spacing: 0) {
                    if unseen {
                        Button("↓ new") {
                            following = true
                            unseen = false
                            proxy.scrollTo("bottom", anchor: .bottom)
                        }
                        .font(Theme.mono(.footnote, .bold))
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(Theme.panel)
                    }
                    bottom {
                        following = true
                        unseen = false
                        proxy.scrollTo("bottom", anchor: .bottom)
                    }
                }
            }
        }
        .crewScreen()
        .navigationTitle(agent?.project ?? "agent")
        // Reading Chief here is what settles its "something to say".
        .onChange(of: agent?.at, initial: true) {
            if let agent, agent.isChief { UserDefaults.standard.set(agent.at, forKey: "chiefSeen") }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .principal) { StatusLine(crumbs: [agent?.project == agent?.tool ? nil : agent?.project, agent?.tool].compactMap(\.self)) } }
        .cellSweep(trigger: feed.loaded)
        .toolbar {
            // Older gateways send no live line, so stop stays reachable here.
            if agent?.canStop == true && feed.live == nil {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("stop") { Task { await stop() } }
                        .font(Theme.mono(.body, .bold)).tint(Theme.red).disabled(stopping)
                        .accessibilityLabel("Stop agent")
                }
            }
            if let agent, agent.parentId == nil, !agent.isChief {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Continue on…", systemImage: "laptopcomputer.and.arrow.down") { showMove = true }
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button("Hand off", systemImage: "arrowshape.turn.up.right") { showHandoff = true }
                    .disabled(!feed.rows.contains { $0.role == .agent })
            }
        }
        .onAppear {
            if model.screen == "handoff" { showHandoff = true }
            if model.screen == "picker" { openPicker() }
        }
        .sheet(item: $picker) { picker in
            PickerSheet(picker: picker) { change in
                if let agent = change.agentId { path.append(agent) }
                else if change.job != nil { notes.append(Note(text: "└ A new session is starting. It will show up on the crew screen.")) }
            }
        }
        .sheet(isPresented: $showMove) { if let agent { MoveView(agent: agent) { path.append($0) } } }
        .sheet(isPresented: $showHandoff) { HandoffView(from: id) }
        .sheet(item: $selecting) { SelectTextView(text: $0.text) }
        .task(id: "\(reload) \(scenePhase == .active)") { await follow() }
    }

    private var transcript: some View {
        LazyVStack(alignment: .leading, spacing: 12) {
            if let agent {
                Text(agent.isChief ? "✻ Chief" : "✻ \(agent.project) · \(agent.title)").bold().foregroundStyle(accent).lineLimit(3)
                    .accessibilityAddTraits(.isHeader)
                // Workers are read only, so their line does not open.
                if Teams.boss(of: agent, in: model.state) == nil {
                    Button { openPicker() } label: {
                        PickLine(line: PickerModel.line(for: agent))
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(PressStyle())
                    .accessibilityHint("Changes model and effort")
                } else {
                    PickLine(line: PickerModel.line(for: agent))
                }
            }
            LinkBanner()
            if !feed.loaded && error == nil { Text("loading…").foregroundStyle(Theme.dim) }
            if feed.loaded && feed.rows.isEmpty && feed.outbox.isEmpty { Text("Nothing here yet.").foregroundStyle(Theme.dim) }
            ForEach(feed.rows) { message in
                row(message)
                if let actions = message.actions, !actions.isEmpty { ChiefButtons(actions: actions) }
            }
            ForEach(feed.outbox) { item in
                outgoing(item).modifier(ShootUp { model.shot.insert(item.id).inserted })
            }
            ForEach(notes) { note in
                TerminalMarkdown(text: note.text).foregroundStyle(Theme.dim)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            ForEach(hands) { HandsCard(hands: $0) }
            ForEach(approvals) { approval in
                InlineApproval(approval: approval) { notes.append(Note(text: "└ \($0) ✓")) }
            }
            if let live = feed.live { liveLine(live) }
            ErrorLine(text: error)
            Color.clear.frame(height: 1).id("bottom")
        }
    }

    private func row(_ message: ChatMessage) -> some View {
        TerminalRow(message: message, typing: feed.fresh.contains(message.id), expanded: feed.expanded.contains(message.id)) {
            if feed.expanded.remove(message.id) == nil { feed.expanded.insert(message.id) }
        } typed: {
            feed.typed(message.id)
        }
        .contextMenu {
            Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = TerminalRow.plain(message) }
            Button("Select text", systemImage: "selection.pin.in.out") { selecting = Selection(text: TerminalRow.plain(message)) }
        }
        .accessibilityAction(named: "Copy") { UIPasteboard.general.string = TerminalRow.plain(message) }
    }

    /// Dim while sending, solid once the gateway confirms, red with "retry" when it failed.
    private func outgoing(_ item: TerminalFeed.Outgoing) -> some View {
        let working = feed.live != nil || agent?.state == .working
        return VStack(alignment: .leading, spacing: 4) {
            Text("> \(item.text)")
                .foregroundStyle(item.failed != nil ? Theme.red : item.sent ? Theme.paper.opacity(0.85) : Theme.dim)
                .padding(.horizontal, 8).padding(.vertical, 4)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.panel.opacity(item.sent ? 1 : 0.5))
                .accessibilityLabel("\(item.failed != nil ? "Not sent" : item.sent ? "Sent" : "Sending"): \(item.text)")
            if let why = item.failed {
                Text("└ not sent: \(why)").foregroundStyle(Theme.red)
                Button("retry") { model.retry(item, to: id) }.buttonStyle(CrewButtonStyle(color: Theme.red))
            } else if !item.sent {
                HStack(spacing: 8) {
                    Text("└")
                    TerminalSpinner(kind: agent?.kind ?? .claude)
                    Text("sending…")
                }
                .foregroundStyle(Theme.dim)
                .accessibilityElement(children: .combine)
            } else {
                Text(working ? "└ ✓ sent to your Mac · working" : "└ ✓ sent to your Mac").foregroundStyle(Theme.green)
            }
        }
    }

    private func liveLine(_ live: LiveTurn) -> some View {
        HStack {
            TerminalLiveLine(live: live, color: accent, kind: agent?.kind ?? .claude)
            Spacer(minLength: 4)
            if agent?.canStop == true {
                Button(stopping ? "stopping…" : "stop") { Task { await stop() } }
                    .foregroundStyle(Theme.red)
                    .frame(minWidth: 44, minHeight: 44)
                    .disabled(stopping)
                    .accessibilityLabel("Stop agent")
            }
        }
    }

    @ViewBuilder private func bottom(sent: @escaping () -> Void) -> some View {
        if let agent, let boss = Teams.boss(of: agent, in: model.state) {
            VStack(spacing: 8) {
                Text("A worker is read only. Steer it through its lead.")
                    .font(Theme.mono(.footnote)).foregroundStyle(Theme.dim)
                Button("message its lead ›") { path.append(boss.id) }
                    .buttonStyle(CrewButtonStyle(filled: true))
            }
            .padding()
            .frame(maxWidth: .infinity)
            .background(.black)
        } else if let agent {
            Composer(agent: agent, path: $path, sent: sent, command: run)
        } else {
            Text("This agent is gone.")
                .font(Theme.mono(.footnote)).foregroundStyle(Theme.dim)
                .padding().frame(maxWidth: .infinity).background(.black)
        }
    }

    private func openPicker() {
        if let agent { picker = PickerModel(agent: agent) }
    }

    /// Crew's own slash commands.
    private func run(_ command: String) {
        following = true
        switch command {
        case "/brief":
            Task {
                do {
                    let text = try await model.brief().text
                    notes.append(Note(text: "● \(text)"))
                    AccessibilityNotification.Announcement(text).post()
                } catch {
                    self.error = error.localizedDescription
                }
            }
        case "/stop":
            if agent?.canStop == true { Task { await stop() } } else { notes.append(Note(text: "└ Nothing here Crew can stop.")) }
        case "/pass":
            if feed.rows.contains(where: { $0.role == .agent }) { showHandoff = true }
            else { notes.append(Note(text: "└ Nothing to pass on yet.")) }
        case "/team":
            let workers = Teams(model.state).workers(of: id)
            guard let agent, let summary = Teams.summary(agent, workers) else {
                notes.append(Note(text: "└ No workers."))
                return
            }
            let list = workers.map {
                "\(String(repeating: "  ", count: $0.depth))└ \($0.agent.state.label): \($0.agent.tool) · \($0.agent.title)"
            }
            notes.append(Note(text: (["● \(summary)"] + list).joined(separator: "\n")))
        case "/model", "/effort":
            openPicker()
        case "/clear":
            feed.clear()
            notes = []
        default: break
        }
    }

    /// Long poll while this screen is visible and the app is active.
    private func follow() async {
        var delay = 1.0
        while !Task.isCancelled && scenePhase == .active {
            let began = Date.now, old = feed.rev
            do {
                let chat = try await model.chat(id, since: old, wait: 25)
                if Task.isCancelled { return }
                feed.apply(chat)
                error = nil
                delay = 1
                // No rev means no long poll; an instant unchanged answer must not spin.
                if chat.rev == nil || (chat.rev == old && Date.now.timeIntervalSince(began) < 1) {
                    try? await Task.sleep(for: .seconds(agent?.state == .working ? 2 : 4))
                }
            } catch {
                if Task.isCancelled { return }
                self.error = error.localizedDescription
                try? await Task.sleep(for: .seconds(delay))
                delay = min(delay * 2, 15)
            }
        }
    }

    private func stop() async {
        stopping = true
        defer { stopping = false }
        do { try await model.stop(id) } catch { self.error = error.localizedDescription }
        reload += 1
    }
}

/// Partial selection, which SwiftUI text does not offer.
private struct SelectTextView: View {
    var text: String
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            SelectableText(text: text)
                .padding(.horizontal, 8)
                .crewScreen()
                .navigationTitle("select")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("done") { dismiss() } } }
        }
    }
}

private struct SelectableText: UIViewRepresentable {
    var text: String
    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.backgroundColor = .black
        view.textColor = .white
        view.adjustsFontForContentSizeCategory = true
        view.font = UIFontMetrics(forTextStyle: .footnote)
            .scaledFont(for: .monospacedSystemFont(ofSize: 13, weight: .regular))
        return view
    }
    func updateUIView(_ view: UITextView, context: Context) { view.text = text }
}
