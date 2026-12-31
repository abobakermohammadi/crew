import SwiftUI
import WatchKit

/// A session in plain words: your lines, its answers, tools folded into one grey line, voice, stop.
struct CleanSession: View {
    var agentId: String

    private var store = CrewStore.shared
    private var router = Router.shared
    @Environment(\.scenePhase) private var phase
    @Environment(\.isLuminanceReduced) private var dimmed
    @Environment(\.dynamicTypeSize) private var type
    @State private var showContext = false
    @State private var replied = false
    @State private var failure: String?
    @State private var pressing: String?
    @State private var confirmStop = false
    /// Alfred opens on his last words; the rest of the talk is one tap away.
    @State private var everything = false

    init(agentId: String) { self.agentId = agentId }

    var body: some View {
        let agent = store.state.agents.first { $0.id == agentId }
        let feed = router.feed(agentId)
        let approval = store.state.approvals.first { $0.agentId == agentId || $0.id == agent?.approvalId }
        let active = phase == .active && !dimmed && router.path.last == .chat(agentId)

        let short = agent?.isChief == true && !everything
        let all = CleanSession.blocks(feed.rows)
        // His last words and whatever was said after them.
        let lastWords = all.lastIndex { if case .message(let m) = $0.kind { m.role == .agent } else { false } }
        let blocks = short ? Array(all.suffix(from: lastWords ?? max(0, all.count - 1))) : all

        ScrollView {
            LazyVStack(alignment: .leading, spacing: 10) {
                if let agent { if agent.isChief { face(agent) } else { header(agent) } }
                if store.link != .live { StaleLine() }
                if !feed.loaded && failure == nil { Text("Loading…").foregroundStyle(WatchDetail()) }
                if feed.loaded && feed.rows.isEmpty && feed.outbox.isEmpty {
                    Text("Nothing said yet.").foregroundStyle(WatchDetail())
                }
                ForEach(blocks) { block in
                    switch block.kind {
                    case .message(let m): message(m, bubble: short)
                    case .tools(let line, let files): tools(line, files: files)
                    }
                }
                ForEach(feed.outbox) { outgoing($0) }
                if let failure { Text(failure).foregroundStyle(Clean.red) }
                if let live = feed.live {
                    HStack(spacing: 6) {
                        WatchMark(state: .working)
                        Text("\(live.verb)…").foregroundStyle(WatchDetail())
                    }
                    if agent?.canStop == true {
                        Button { confirmStop = true } label: { Label("Stop", systemImage: "stop.fill").foregroundStyle(Clean.red) }
                            .buttonStyle(.block)
                    }
                }
                if feed.live == nil, agent?.state == .done {
                    Text("Your turn").foregroundStyle(WatchDetail())
                }
                if let approval {
                    Button("Needs you: \(approval.title)") { router.path.append(.approval(approval.id)) }
                        .buttonStyle(.blockProminent)
                }
                if let agent { bottom(agent) }
                if let agent, agent.isChief {
                    Button(everything ? "Show less" : "Earlier and details") { everything.toggle() }.buttonStyle(.block)
                    if everything { header(agent) }
                }
            }
            .font(Face.font(.footnote))
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .defaultScrollAnchor(short ? .top : .bottom, for: .initialOffset)
        .defaultScrollAnchor(short ? .top : .bottom, for: .sizeChanges)
        .onChange(of: feed.fresh, initial: true) {
            guard !feed.fresh.isEmpty else { return }
            replied = feed.rows.contains { $0.role == .agent && feed.fresh.contains($0.id) }
            for id in feed.fresh { feed.typed(id) }
        }
        .onChange(of: feed.live != nil) { if feed.live != nil { replied = false } }
        .navigationTitle(agent?.isChief == true ? "Alfred" : agent?.title ?? "Chat")
        .task(id: active) { if active { await followChat(feed, agent: agentId) { failure = $0 } } }
        .onChange(of: agent?.at, initial: true) { if let agent, agent.isChief, active { router.sawChief(at: agent.at) } }
        .confirmationDialog("Stop this run?", isPresented: $confirmStop) {
            Button("Stop", role: .destructive) { router.stop(agentId) }
        }
    }

    private func face(_ agent: Agent) -> some View {
        VStack(spacing: 2) {
            AlfredFace(state: AlfredFace.state(agent, live: router.feed(agentId).live, replied: replied))
            Text("Alfred").font(Face.font(.footnote, .semibold))
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }

    private func header(_ agent: Agent) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                if !agent.isChief {
                    Creature(kind: agent.kind, color: Clean.cream).frame(width: 26, height: 22)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(agent.isChief ? "Alfred" : agent.project).font(Face.font(.footnote, .semibold))
                    Text([agent.isChief ? nil : agent.tool, agent.model, agent.effort].compactMap { $0 }.joined(separator: " · "))
                        .font(Face.font(.caption2)).foregroundStyle(WatchDetail())
                }
            }
            if let context = agent.context {
                let used = context.max.flatMap { $0 > 0 ? context.used / $0 : nil }
                Button { showContext.toggle() } label: {
                    HStack(spacing: 8) {
                        WatchArc(fraction: used, tint: Clean.tint(used ?? 0)).frame(width: 28, height: 28)
                        Text("Chat space · " + (used.map { "\(Int(($0 * 100).rounded()))% used" } ?? "–"))
                        Spacer(minLength: 0)
                        Image(systemName: showContext ? "chevron.up" : "chevron.down")
                    }
                    .font(Face.font(.caption2))
                }
                .buttonStyle(.press)
                .accessibilityHint("Chat space used")
                if showContext {
                    Text("Chat space used")
                    Text(context.used.formatted() + " / " + (context.max.flatMap { $0 > 0 ? $0.formatted() : nil } ?? "–"))
                        .monospacedDigit().foregroundStyle(WatchDetail())
                }
            }
        }
    }

    @ViewBuilder private func message(_ m: ChatMessage, bubble: Bool) -> some View {
        if m.role == .you {
            Text(verbatim: m.text)
                .foregroundStyle(Clean.ink)
                .padding(.horizontal, 10).padding(.vertical, 7)
                .background(Clean.cream, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                .frame(maxWidth: .infinity, alignment: .trailing)
                .padding(.leading, 20)
                .accessibilityLabel("You: \(m.text)")
        } else {
            VStack(alignment: .leading, spacing: 6) {
                TerminalMarkdown(text: m.text) // bold, lists and code, never tappable links
                    .padding(bubble ? 10 : 0)
                    .frame(maxWidth: bubble ? .infinity : nil, alignment: .leading)
                    .background(bubble ? Clean.card : .clear, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                ForEach(m.actions ?? []) { action in
                    Button(action.label) { press(action) }.buttonStyle(.blockProminent).disabled(pressing != nil || store.link != .live)
                }
            }
        }
    }

    private func tools(_ line: String, files: Bool) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(line).foregroundStyle(WatchDetail())
            if files { Text("Files changed").font(Face.font(.caption2)).foregroundStyle(WatchDetail()) }
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func outgoing(_ item: TerminalFeed.Outgoing) -> some View {
        VStack(alignment: .trailing, spacing: 2) {
            Text(verbatim: item.text)
                .padding(.horizontal, 10).padding(.vertical, 7)
                .background(Clean.card, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                .opacity(item.sent ? 1 : 0.6)
            if let why = item.failed {
                Text(why).foregroundStyle(Clean.red)
                Button("Try again") { router.retry(item, to: agentId) }.buttonStyle(.block)
            } else if !item.sent {
                Text("sending…").font(Face.font(.caption2)).foregroundStyle(WatchDetail())
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }

    @ViewBuilder private func bottom(_ agent: Agent) -> some View {
        let lead = store.state.lead(of: agent)
        CleanBranches(lead: agent)
        if agent.openOnMac == true {
            Text("This chat is open on your Mac. Type there.")
                .foregroundStyle(WatchDetail())
        } else if lead.canSend {
            Button { router.path.append(.talk(lead.id)) } label: {
                Label(lead.id == agent.id ? "Talk" : "Message its lead", systemImage: "mic.fill")
            }
            .buttonStyle(.blockProminent)
            .handGestureShortcut(.primaryAction, isEnabled: router.path.last == .chat(agentId))
            if lead.id == agent.id {
                let layout = type >= .xLarge ? AnyLayout(VStackLayout(spacing: 6)) : AnyLayout(HStackLayout(spacing: 6))
                layout {
                    Button("Effort") { router.path.append(.effort(agent.id)) }.buttonStyle(.block)
                    Button("Model") { router.path.append(.picker(agent.id)) }.buttonStyle(.block)
                }
            }
        } else {
            Text("Read only.").foregroundStyle(WatchDetail())
        }
    }

    private func press(_ action: ChatAction) {
        guard pressing == nil, let client = store.client else { return }
        pressing = action.id
        Task {
            do {
                try await client.chiefAction(id: action.id)
                WKInterfaceDevice.current().play(.success)
            } catch {
                failure = error.localizedDescription
                WKInterfaceDevice.current().play(.failure)
            }
            pressing = nil
        }
    }

    // MARK: Folding tool rows

    struct Block: Identifiable {
        enum Kind { case message(ChatMessage), tools(String, files: Bool) }
        var id: String
        var kind: Kind
    }

    /// A run of tool rows becomes one line: "Edited 3 files", "Ran 2 steps".
    static func blocks(_ messages: [ChatMessage]) -> [Block] {
        var out: [Block] = [], run: [ChatMessage] = []
        func flush() {
            guard let first = run.first else { return }
            let edits = run.filter { $0.diff?.isEmpty == false }.count
            let failed = run.filter { $0.status == "error" }.count
            var line = edits > 0 ? "Edited \(edits) file\(edits == 1 ? "" : "s")"
                : run.count == 1 ? (first.name?.isEmpty == false ? "Used \(first.name ?? "")" : first.text) : "Did \(run.count) steps"
            if run.contains(where: { $0.status == "running" }) { line += "…" }
            if failed > 0 { line += " · \(failed) failed" }
            out.append(Block(id: first.id, kind: .tools(line, files: edits > 0)))
            run = []
        }
        for m in messages {
            if m.role == .tool { run.append(m) } else { flush(); out.append(Block(id: m.id, kind: .message(m))) }
        }
        flush()
        return out
    }
}
