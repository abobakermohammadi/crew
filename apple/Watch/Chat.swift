import SwiftUI
import WatchKit

/// The session screen: the agent's CLI at wrist size. Rows, dot, spinner and diffs come from Shared/Terminal.swift.
struct ChatView: View {
    var agentId: String

    private var store = CrewStore.shared
    private var router = Router.shared
    @Environment(\.scenePhase) private var phase
    @Environment(\.isLuminanceReduced) private var dimmed
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var failure: String?
    @State private var confirmStop = false
    /// The Chief button being carried out.
    @State private var pressing: String?
    /// Keeps an approval on screen while its answer is on the way.
    @State private var held: Approval?
    @State private var viewport = CGSize.zero
    /// Follows the bottom until you scroll up.
    @State private var follow = true
    @State private var unseen = false

    init(agentId: String) { self.agentId = agentId }

    var body: some View {
        let agent = store.state.agents.first { $0.id == agentId }
        let feed = router.feed(agentId)
        let approval = store.state.approvals.first { $0.agentId == agentId || $0.id == agent?.approvalId } ?? held
        // Only poll and animate while this chat is on screen and the wrist is up.
        let active = phase == .active && !dimmed && router.path.last == .chat(agentId)
        let version = "\(feed.rev ?? "")|\(feed.rows.count)|\(feed.rows.last?.text.count ?? 0)|\(feed.outbox.count)|\(approval?.id ?? "")|\(feed.live != nil)"

        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 7) {
                    if let agent { header(agent) }
                    if store.link != .live { StaleLine() }
                    if !feed.loaded && failure == nil { Text("loading…").foregroundStyle(Theme.dim) }
                    if feed.loaded && feed.rows.isEmpty && feed.outbox.isEmpty {
                        Text("No messages yet.").foregroundStyle(Theme.dim)
                    }
                    ForEach(feed.rows) { message in
                        TerminalRow(message: message, typing: active && feed.fresh.contains(message.id),
                                    expanded: feed.expanded.contains(message.id),
                                    toggle: { feed.expanded.formSymmetricDifference([message.id]) },
                                    typed: { feed.typed(message.id) })
                        ForEach(message.actions ?? []) { action in
                            Button(action.label) { press(action) }
                                .buttonStyle(.block)
                                .disabled(pressing != nil || store.link != .live)
                        }
                    }
                    ForEach(feed.outbox) { item in
                        outgoing(item).transition(reduceMotion ? .opacity : .offset(y: 60).combined(with: .opacity))
                    }
                    if let failure { Text(failure).foregroundStyle(Theme.red) }
                    if let live = feed.live, active { liveLine(live, agent: agent) }
                    if let approval {
                        RequestContent(approval: approval, viewport: viewport, selected: active,
                                       terminal: true, held: $held) { held = nil }.id(approval)
                    }
                    Rectangle().fill(Theme.orange.opacity(0.4)).frame(height: 1).accessibilityHidden(true)
                    if let agent { prompt(agent, active: active) }
                    Color.clear.frame(height: 1).id("end")
                }
                .font(Theme.mono(.caption2))
                .frame(maxWidth: .infinity, alignment: .leading)
                .animation(.snappy(duration: 0.3), value: feed.outbox.count)
            }
            .onGeometryChange(for: CGSize.self, of: { $0.size }) { viewport = $0 }
            .defaultScrollAnchor(.bottom, for: .initialOffset)
            .defaultScrollAnchor(follow ? .bottom : .top, for: .sizeChanges)
            // Where you left the scroll decides whether new text pulls you down.
            .onScrollPhaseChange { _, new, context in
                if new == .interacting { follow = false }
                if new == .idle {
                    follow = context.geometry.contentSize.height - context.geometry.visibleRect.maxY < 30
                    if follow { unseen = false }
                }
            }
            .onChange(of: version) {
                if follow { proxy.scrollTo("end", anchor: .bottom) } else { unseen = true }
            }
            .overlay(alignment: .bottom) {
                if unseen && !follow {
                    Button("↓ new") {
                        follow = true
                        unseen = false
                        proxy.scrollTo("end", anchor: .bottom)
                    }
                    .font(Theme.mono(.caption2, .bold))
                    .buttonStyle(.press)
                    .foregroundStyle(.black)
                    .padding(.horizontal, 12).frame(minHeight: 30)
                    .background(Theme.orange, in: Capsule())
                }
            }
        }
        .navigationTitle(agent?.tool ?? "chat")
        .task(id: active) { if active { await followChat(feed, agent: agentId) { failure = $0 } } }
        // Reading Chief counts as seen.
        .onChange(of: agent?.at, initial: true) { if let agent, agent.isChief, active { router.sawChief(at: agent.at) } }
        .confirmationDialog("Stop this run?", isPresented: $confirmStop) {
            Button("Stop", role: .destructive) { router.stop(agentId) }
        }
    }

    /// One line; tap it to change harness, model or effort. Workers are read only.
    private func header(_ agent: Agent) -> some View {
        Button { router.path.append(.picker(agent.id)) } label: {
            Text("✻ \([agent.tool, agent.isChief ? nil : agent.project, agent.model, agent.effort].compactMap { $0 }.joined(separator: " · "))\(agent.canSend ? " ▾" : "")")
                .foregroundStyle(agent.color)
                .lineLimit(2)
                .minimumScaleFactor(0.7)
                .frame(maxWidth: .infinity, minHeight: 30, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(.press)
        .disabled(!agent.canSend)
        .accessibilityHint("Changes harness, model or effort")
    }

    @ViewBuilder private func outgoing(_ item: TerminalFeed.Outgoing) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("> \(item.text)")
                .foregroundStyle(item.sent ? Theme.paper : Theme.dim)
                .padding(.horizontal, 6).padding(.vertical, 3)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.panel)
            if let why = item.failed {
                Text(why).foregroundStyle(Theme.red)
                Button("retry") { router.retry(item, to: agentId) }.buttonStyle(.block)
            } else if !item.sent {
                Text("sending…").foregroundStyle(Theme.dim)
            }
        }
    }

    private func liveLine(_ live: LiveTurn, agent: Agent?) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            TerminalLiveLine(live: live, color: agent?.color ?? Theme.orange)
            if agent?.canStop == true {
                Button { confirmStop = true } label: { Text("stop").foregroundStyle(Theme.red) }.buttonStyle(.block)
            }
        }
    }

    @ViewBuilder private func prompt(_ agent: Agent, active: Bool) -> some View {
        let lead = store.state.lead(of: agent)
        let isWorker = lead.id != agent.id

        Button { router.path.append(.talk(lead.id)) } label: {
            HStack(spacing: 6) {
                Text("❯").foregroundStyle(agent.color)
                Text(!lead.canSend ? "read only" : isWorker ? "message its lead" : "tap to talk").foregroundStyle(Theme.dim)
                if active && lead.canSend { TerminalCursor(color: agent.color) }
            }
            .font(Theme.mono(.footnote))
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.press)
        .disabled(!lead.canSend)
        .handGestureShortcut(.primaryAction, isEnabled: active && lead.canSend)
        .accessibilityLabel(isWorker ? "Message its lead" : "Talk to \(agent.tool)")

        if !agent.isChief { HStack(spacing: 6) {
            Button("/pass") { router.path.append(.handoff(agentId)) }.buttonStyle(.block)
            if !store.state.workers(of: agentId).isEmpty {
                Button("/team") { router.path.append(.team(agentId)) }.buttonStyle(.block)
            }
        } }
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
}

/// Long poll: the gateway answers as soon as the chat changes.
@MainActor func followChat(_ feed: TerminalFeed, agent: String, failed: (String?) -> Void) async {
    var delay = 2.0
    while !Task.isCancelled {
        guard let client = CrewStore.shared.client else { return }
        let began = Date(), rev = feed.rev
        do {
            let chat = try await client.chat(agent: agent, limit: 30, since: rev, wait: 25)
            if Task.isCancelled { return }
            feed.apply(chat)
            failed(nil)
            delay = 2
            // Without a change to wait for, don't spin.
            if chat.rev == rev, Date().timeIntervalSince(began) < 1 { try? await Task.sleep(for: .seconds(2)) }
        } catch {
            if Task.isCancelled { return }
            failed(error.localizedDescription)
            try? await Task.sleep(for: .seconds(delay))
            delay = min(delay * 2, 30)
        }
    }
}
