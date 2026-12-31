import SwiftUI

/// Something only you can do: allow or answer a request, or use your hands.
enum Need: Identifiable {
    case approval(Approval), hands(Hands)
    var id: String {
        switch self {
        case .approval(let a): "a \(a.id)"
        case .hands(let h): "h \(h.id)"
        }
    }
    var at: Int {
        switch self {
        case .approval(let a): a.at
        case .hands(let h): h.at
        }
    }
    /// Oldest first, so a new one lands at the end and never slides under your finger.
    static func list(_ state: CrewState) -> [Need] {
        (state.approvals.map(Need.approval) + (state.hands ?? []).map(Need.hands)).sorted { ($0.at, $0.id) < ($1.at, $1.id) }
    }
}

/// One request at a time, the whole width; a swipe brings the next. Hidden when there is nothing.
struct NeedsYouStack: View {
    var items: [Need]
    @Binding var path: [String]
    var clean = CleanModel.shared
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var current: String?
    /// Which way the last swipe went, so the next one comes from that side.
    @State private var forward = true
    /// A card that just arrived under the finger can't be answered for a moment.
    @State private var changedAt = Date.distantPast

    var body: some View {
        let shown = items.filter { !clean.snoozed.contains($0.id) }
        let off = items.count - shown.count
        let index = shown.firstIndex { $0.id == current } ?? 0
        if !items.isEmpty {
            VStack(spacing: 8) {
                if shown.indices.contains(index) {
                    let need = shown[index]
                    ZStack {
                        NeedCard(need: need, position: shown.count > 1 ? "\(index + 1) of \(shown.count)" : nil, short: true, path: $path,
                                 ready: { Date.now.timeIntervalSince(changedAt) > 0.6 })
                            .id(need.id)
                            .transition(still ? .opacity : .asymmetric(insertion: .move(edge: forward ? .trailing : .leading),
                                                                      removal: .move(edge: forward ? .leading : .trailing)))
                    }
                    .frame(maxWidth: .infinity)
                    .clipped()
                    .contentShape(Rectangle())
                    .simultaneousGesture(DragGesture(minimumDistance: 30).onEnded { value in
                        let across = value.translation.width
                        guard abs(across) > 40, abs(across) > abs(value.translation.height) * 1.5 else { return }
                        step(shown, from: index, by: across < 0 ? 1 : -1)
                    })
                    .accessibilityAction(named: "Next request") { step(shown, from: index, by: 1) }
                    .accessibilityAction(named: "Previous request") { step(shown, from: index, by: -1) }
                }
                if off > 0 {
                    Button("\(off) put off, show") { withAnimation(still ? nil : Clean.fold) { clean.snoozed.removeAll() } }
                        .font(Dial.text(.footnote)).foregroundStyle(Clean.dim).buttonStyle(CleanTextAction())
                }
            }
            .onChange(of: shown.map(\.id)) { old, new in
                changedAt = .now
                // The one in front stays. If it is gone, the one that took its place comes forward.
                if let held = current, !new.contains(held) {
                    current = new.isEmpty ? nil : new[min(old.firstIndex(of: held) ?? 0, new.count - 1)]
                }
            }
            .onAppear {
                changedAt = .now
                if current == nil { current = shown.first?.id }
            }
        }
    }

    private func step(_ shown: [Need], from index: Int, by: Int) {
        guard shown.indices.contains(index + by) else { return }
        forward = by > 0
        changedAt = .now
        withAnimation(still ? Clean.ink : Clean.panel) { current = shown[index + by].id }
    }
}

/// One card. The confirm rules are the CLI style's: a cut off command asks twice, nothing unread is allowed,
/// and a long command has to be opened before Allow works.
struct NeedCard: View {
    var need: Need
    var position: String? = nil
    /// Home's card: one sentence and two buttons until it is tapped. Everywhere else it is shown whole.
    var short = false
    /// Already on a light slip: no box of its own.
    var flat = false
    @Binding var path: [String]
    var ready: () -> Bool = { true }
    var answered: () -> Void = {}
    var model = AppModel.shared
    var clean = CleanModel.shared
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var opened = false
    /// The command that was measured to be on the short card in full. Nothing else may be allowed there.
    @State private var seen: String?
    @State private var picked: [Int: Set<String>] = [:]
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if short && !opened { brief }
            else {
                switch need {
                case .approval(let approval): request(approval)
                case .hands(let hands): handsCard(hands)
                }
            }
        }
        .padding(flat || (short && !opened) ? 0 : 18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(flat || (short && !opened) ? .clear : Clean.card, in: RoundedRectangle(cornerRadius: Clean.radius, style: .continuous))
    }

    // MARK: Short

    /// One plain sentence and the real command in grey. Allow is here only when all of the command is on the card.

    /// The sentence, and the request whose command the card shows. Questions and hands have none.
    private var summary: (agent: Agent?, sentence: String, request: Approval?) {
        switch need {
        case .approval(let a):
            let agent = model.agent(a.agentId)
            let tool = agent.map { toolName($0.tool) } ?? "an agent"
            if !(a.questions ?? []).isEmpty { return (agent, "\(tool) has a question about \(a.project).", nil) }
            return (agent, "May \(tool) \(deed(a.title)) in \(a.project)?", a)
        case .hands(let h):
            let agent = model.agent(h.agentId)
            return (agent, "\(agent.map { toolName($0.tool) } ?? "An agent") needs your hands in \(h.project).", nil)
        }
    }

    /// Cut off, empty, or carrying characters that draw nothing or reorder the line: it has to be opened.
    private static func plain(_ a: Approval) -> Bool {
        !a.truncated && !a.detail.isEmpty && a.detail.unicodeScalars.allSatisfy { c in
            c == "\n" || c == "\t" || (c.properties.generalCategory != .control && c.properties.generalCategory != .format)
        }
    }

    @ViewBuilder private var brief: some View {
        let (agent, sentence, request) = summary
        let allow = request.flatMap { Self.plain($0) && seen == $0.detail ? $0 : nil }
        let question = if case .approval(let a) = need { !(a.questions ?? []).isEmpty } else { false }
        let main = allow != nil ? "Allow" : question ? "Answer" : "Look first"
        Button(action: open) {
            HStack(alignment: .top, spacing: 12) {
                Creature(kind: agent?.kind ?? .other, color: Dial.ink).frame(width: 24, height: 20).padding(.top, 2)
                    .accessibilityHidden(true)
                Text(sentence).font(Dial.text(.body)).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 4)
                if let position { Text(position).font(Dial.text(.caption)).foregroundStyle(Clean.dim).monospacedDigit() }
            }
            .frame(minHeight: 44, alignment: .top)
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityHint("Shows the whole request")
        if let request, !request.detail.isEmpty {
            CommandPreview(text: request.detail, whole: $seen).id(request.detail)
                .onTapGesture { open() }
        }
        if busy { Text("Waiting for your Mac…").font(Dial.text(.footnote)).foregroundStyle(Clean.dim) }
        CleanError(text: error)
        HStack(spacing: 8) {
            Button { later() } label: { Text("Not now").frame(maxWidth: .infinity) }.buttonStyle(CleanButtonStyle())
            Button {
                guard ready() else { return }
                if let allow { answer(allow, allow: true) } else { open() }
            } label: { Text(main).frame(maxWidth: .infinity) }
            .buttonStyle(CleanButtonStyle(primary: true))
            .disabled(busy)
        }
    }

    private func open() {
        withAnimation(still ? nil : Clean.reveal) { opened = true }
    }

    private func deed(_ title: String) -> String {
        switch title {
        case "Bash", "shell", "exec_command": "run a command"
        case "Edit", "MultiEdit", "Write", "Update", "apply_patch": "change a file"
        case "Read": "read a file"
        case "WebFetch", "WebSearch": "use the web"
        default: "use \(title)"
        }
    }

    private func source(_ icon: String, _ agent: Agent?, project: String) -> some View {
        let lead = agent.flatMap { Teams.boss(of: $0, in: model.state) } ?? agent
        return Button {
            if let lead, !lead.isChief { answered(); path.append(lead.id) }
        } label: {
            HStack(spacing: 8) {
                Image(systemName: icon).foregroundStyle(Dial.ink).accessibilityHidden(true)
                Text("\(lead?.isChief == true ? "Alfred" : lead.map { toolName($0.tool) } ?? "An agent"), \(project)\(lead.map { ", \($0.title)" } ?? "")")
                    .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                if let position { Text(position).monospacedDigit().layoutPriority(1) }
            }
            .font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .disabled(lead == nil || lead?.isChief == true)
    }

    private func question(_ approval: Approval, _ tool: String) -> String {
        if !(approval.questions ?? []).isEmpty { return "\(tool) has a question" }
        return switch approval.title {
        case "Bash", "shell", "exec_command": "Let \(tool) run this command?"
        case "Edit", "MultiEdit", "Write", "Update", "apply_patch": "Let \(tool) change this file?"
        case "Read": "Let \(tool) read this?"
        case "WebFetch", "WebSearch": "Let \(tool) use the web?"
        default: "Let \(tool) use \(approval.title)?"
        }
    }

    // MARK: A request

    @ViewBuilder private func request(_ approval: Approval) -> some View {
        let agent = model.agent(approval.agentId)
        let questions = approval.questions ?? []
        // Saved data has no command text. Nobody can allow what they have not seen.
        let unread = model.link != .live && approval.detail.isEmpty
        let complete = questions.indices.allSatisfy { !picked[$0, default: []].isEmpty }
        source(questions.isEmpty ? "lock" : "questionmark.bubble", agent, project: approval.project)
        Text(question(approval, agent.map { toolName($0.tool) } ?? "this agent")).font(Clean.title()).fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isHeader)
        let shows = !approval.detail.isEmpty && !questions.contains { $0.question == approval.detail }
        let plan = approval.plan == true
        if shows { ReadableText(text: approval.detail, mono: !plan, read: $seen).id(approval.detail) }
        if approval.truncated {
            Text("Too long to show whole, so it can't be allowed here. Decline it and ask for smaller steps.")
                .font(Dial.text(.subheadline)).foregroundStyle(Dial.red)
        } else if shows && !Self.plain(approval) {
            Text("It holds characters that don't show, so it can't be allowed here.").font(Dial.text(.subheadline)).foregroundStyle(Dial.red)
        } else if shows && seen != approval.detail {
            Text("Scroll to the end to allow it.").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
        }
        if let note = approval.note { Text(note).font(Dial.text(.subheadline)).foregroundStyle(Clean.dim) }
        ForEach(Array(questions.enumerated()), id: \.offset) { index, item in choices(index, item) }
        if unread { Text("Waiting for your Mac to send the command…").font(Dial.text(.footnote)).foregroundStyle(Dial.ink) }
        if busy { Text("Waiting for your Mac…").font(Dial.text(.footnote)).foregroundStyle(Clean.dim) }
        CleanError(text: error)
        actions {
            Button("Not now") { later() }.buttonStyle(CleanButtonStyle())
        } decline: {
            Button(plan ? "Change it" : "Decline") { answer(approval, allow: false) }.buttonStyle(CleanButtonStyle()).disabled(busy)
        } main: {
            Button(!questions.isEmpty ? "Send" : plan ? "Build it" : "Allow") {
                guard ready() else { return }
                answer(approval, allow: true)
            }
            .buttonStyle(CleanButtonStyle(primary: true))
            .disabled(busy || unread || !complete || approval.truncated || (shows && (!Self.plain(approval) || seen != approval.detail)))
        }
    }

    private func choices(_ index: Int, _ item: Question) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(item.question).font(Dial.text(.body).weight(.medium)).fixedSize(horizontal: false, vertical: true)
            if item.multiSelect { Text("Pick any").font(Dial.text(.footnote)).foregroundStyle(Clean.dim) }
            ForEach(item.options, id: \.label) { option in
                let on = picked[index, default: []].contains(option.label)
                Button {
                    if !item.multiSelect { picked[index] = [option.label] }
                    else if on { picked[index]?.remove(option.label) }
                    else { picked[index, default: []].insert(option.label) }
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: on ? (item.multiSelect ? "checkmark.square.fill" : "largecircle.fill.circle")
                              : (item.multiSelect ? "square" : "circle"))
                            .foregroundStyle(on ? Dial.ink : Clean.dim)
                        VStack(alignment: .leading) {
                            Text(option.label)
                            if let text = option.description { Text(text).font(Dial.text(.footnote)).foregroundStyle(Clean.dim) }
                        }
                        Spacer(minLength: 0)
                    }
                    .multilineTextAlignment(.leading)
                    .frame(minHeight: 48)
                    .contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
    }

    // MARK: Hands

    @ViewBuilder private func handsCard(_ hands: Hands) -> some View {
        let agent = model.agent(hands.agentId)
        source("hand.raised", agent, project: hands.project)
        Text("\(hands.worker ?? agent.map { toolName($0.tool) } ?? "An agent") needs your hands").font(Clean.title())
            .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
        // Its own words, quoted as its own.
        Text("“\(hands.reason)”").fixedSize(horizontal: false, vertical: true)
        if let app = hands.app { Text("App: \(app)").font(Dial.text(.subheadline)).foregroundStyle(Clean.dim) }
        if let host = hands.url.flatMap(AgentLink.host) { Text("It mentions: \(host)").font(Dial.text(.subheadline)).foregroundStyle(Clean.dim) }
        Button("Open my Mac", systemImage: "desktopcomputer") {
            answered()
            model.screenRequest = ScreenRequest(
                machine: agent?.machine ?? model.state.machines.first { $0.connected }?.name ?? "Mac", reason: hands.reason)
        }
        .buttonStyle(CleanButtonStyle())
        if busy { Text("Telling your Mac…").font(Dial.text(.footnote)).foregroundStyle(Clean.dim) }
        CleanError(text: error)
        actions {
            Button("Not now") { later() }.buttonStyle(CleanButtonStyle())
        } decline: {
            Button("Skip") { finish(hands, done: false) }.buttonStyle(CleanButtonStyle()).disabled(busy || model.link != .live)
        } main: {
            Button("Done") { finish(hands, done: true) }.buttonStyle(CleanButtonStyle(primary: true)).disabled(busy || model.link != .live)
        }
    }

    // MARK: Doing

    private func actions(@ViewBuilder later: () -> some View, @ViewBuilder decline: () -> some View,
                         @ViewBuilder main: () -> some View) -> some View {
        let a = later(), b = decline(), c = main()
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { a; b; c }.environment(\.wideButtons, true)
            VStack(spacing: 8) { c; b; a }.frame(maxWidth: .infinity)
        }
    }

    private func later() {
        withAnimation(still ? nil : Clean.fold) { _ = clean.snoozed.insert(need.id) }
        answered()
    }

    private func answer(_ approval: Approval, allow: Bool) {
        guard ready() else { return }
        busy = true
        error = nil
        let answers = allow ? approval.answers(picked: picked) : nil
        Task {
            defer { busy = false }
            do {
                try await model.answer(approval, allow: allow, answers: answers)
                answered()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func finish(_ hands: Hands, done: Bool) {
        guard ready() else { return }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            // The card goes only when the gateway has confirmed.
            do {
                try await model.finishHands(hands, done: done)
                answered()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

/// The command in small grey type, two lines at most. It reports itself only when every line of it is drawn.
private struct CommandPreview: View {
    var text: String
    @Binding var whole: String?
    @State private var shown: CGFloat = 0
    @State private var full: CGFloat = 0

    var body: some View {
        let fits = shown > 0 && full > 0 && full <= shown + 1
        line.lineLimit(2)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { shown = $0 }
            .background(alignment: .topLeading) {
                line.hidden().accessibilityHidden(true)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { full = $0 }
            }
            .onChange(of: fits, initial: true) { whole = fits ? text : nil }
    }

    private var line: some View {
        Text(verbatim: text)
            .font(.system(.footnote, design: .monospaced)).foregroundStyle(Clean.dim)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A request opened from a notification, a widget or a link.
struct CleanApprovalSheet: View {
    var id: String
    var model = AppModel.shared
    @Environment(\.dismiss) private var dismiss
    @State private var shown: Approval?
    @State private var path: [String] = []

    private var live: Approval? { model.state.approvals.first { $0.id == id } }

    var body: some View {
        ScrollView {
            VStack(spacing: 12) {
                CleanBanner()
                if let live {
                    Creature(kind: model.agent(live.agentId)?.kind ?? .other, color: Dial.ink).frame(width: 52, height: 40)
                        .padding(.top, 14)
                    NeedCard(need: .approval(live), flat: true, path: $path, answered: { dismiss() })
                        .id(live.id)
                        .padding(24)
                        .lightSheet(top: 30, bottom: 30)
                } else if model.link == .connecting {
                    ProgressView("Loading…")
                } else {
                    Text(shown == nil ? "This request is already answered or gone." : "No longer pending. It was answered or expired.")
                        .foregroundStyle(Clean.dim)
                    Button("Close") { dismiss() }.buttonStyle(CleanButtonStyle())
                }
            }
            .padding(16)
        }
        .fitSheet()
        .presentationDragIndicator(.visible)
        .presentationBackground(Dial.page)
        .onChange(of: live, initial: true) { if let live { shown = live } }
        // Opening the session that asked.
        .onChange(of: path) { if let id = path.first { model.agentToShow = id } }
    }
}
