import SwiftUI

/// Talking to Alfred (Chief). He stays pinned on top while the chat runs underneath.
struct CleanBot: View {
    @Binding var path: [String]
    var model = AppModel.shared
    var clean = CleanModel.shared
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var still
    @Environment(\.dynamicTypeSize) private var type
    @State private var showMemory = false
    @AppStorage("chiefSeen") private var seen = 0
    @State private var dictation = Dictation()
    @State private var error: String?
    @State private var sentCount = 0
    /// The first answer is history: nothing travels for it.
    @State private var primed = false
    @State private var typing = false
    @State private var taps = 0
    /// Reading further up: the face makes room.
    @State private var up = false
    @State private var models = 0
    @State private var brief: String?
    @State private var briefing = false

    private var chief: Agent? { model.agent("chief") }
    private var done: Int { model.state.agents.filter { $0.state == .done }.count }
    private var feed: TerminalFeed { model.feed("chief") }

    /// Only what Chief really does: the mic, a running tool, thinking, a reply arriving, a message just passed on.
    private var mood: AlfredState {
        if dictation.recorder.isRecording { return .listening }
        if !clean.pulses.isEmpty || feed.rows.last?.id == "partial" { return .replying }
        if let last = feed.rows.last, last.role == .tool, last.status == "running" { return .reading }
        if feed.live != nil || chief?.state == .working { return .thinking }
        return .idle
    }

    var body: some View {
        let compact = typing || up || type.isAccessibilitySize
        let nodes = clean.pulses.keys.sorted().compactMap { model.agent($0) }
        ScrollView {
            // Not lazy: a lazy stack that is scrolled to its end before its rows have a height can show nothing.
            VStack(alignment: .leading, spacing: 22) {
                if chief != nil && !feed.loaded && error == nil {
                    Sleeping(kind: .other, text: "Waking him up…")
                }
                if chief != nil && feed.loaded && feed.rows.isEmpty && model.outbox.messages("chief").isEmpty { asks }
                let times = Self.times(feed.rows)
                ForEach(Block.from(feed.rows)) { block in
                    if let at = block.messages.lazy.compactMap({ times[$0] }).first {
                        Text(at).font(Dial.text(.caption)).foregroundStyle(Clean.dim).frame(maxWidth: .infinity)
                    }
                    switch block {
                    case .you(let m): row(m)
                    case .said(let m, _): row(m)
                    case .tools(let list): ToolsLine(rows: list, feed: feed)
                    case .met(let m):
                        Text(m.text).font(Dial.text(.caption)).foregroundStyle(Clean.dim).frame(maxWidth: .infinity)
                    }
                }
                ForEach(model.outbox.messages("chief")) { OutgoingBubble(message: $0, edit: model.takeBack) }
                if let chief { ForEach(model.queued["chief"] ?? []) { WaitingRow(agent: chief, waiting: $0) } }
                if !nodes.isEmpty { Lanes(nodes: nodes, pulses: clean.pulses) { path.append($0) }.transition(.opacity) }
                if chief == nil {
                    Text(model.link == .live ? "Alfred isn't running on your Mac" : "Waiting for your Mac")
                        .font(Dial.text(.footnote)).foregroundStyle(Clean.dim).frame(maxWidth: .infinity)
                }
                CleanError(text: error)
                Color.clear.frame(height: 1).id("bottom")
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 8)
            .animation(still ? nil : Clean.fold, value: nodes.map(\.id))
        }
        .contentMargins(.top, type.isAccessibilitySize ? 76 : 104, for: .scrollContent)
        .onScrollGeometryChange(for: Bool.self) { $0.contentSize.height - $0.visibleRect.maxY > 80 } action: { _, now in up = now }
        .modifier(StickToBottom(jump: sentCount, stamp: "\(feed.newestStamp) \(model.outbox.messages("chief").count)"))
        // Words fade away behind him. A shade on top, never a mask, so it can't hide the chat.
        .overlay(alignment: .top) {
            LinearGradient(stops: [.init(color: Dial.page, location: 0.15), .init(color: Dial.page.opacity(0.75), location: 0.6),
                                   .init(color: Dial.page.opacity(0), location: 1)], startPoint: .top, endPoint: .bottom)
                .frame(height: type.isAccessibilitySize ? 76 : 116)
                .allowsHitTesting(false)
        }
        .overlay(alignment: .top) { header(compact: compact) }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: 0) {
            CleanBanner().padding(.horizontal, 20)
            AskDock(items: needs, path: $path)
            if let chief {
                CleanComposer(agent: chief, path: $path, sent: { sentCount += 1 }, canPick: true, models: models, dictation: dictation)
            }
            }
            // The bar floats below: nothing shows through under the field.
            .background(Dial.page.ignoresSafeArea(edges: .bottom))
        }
        .background(Dial.page)
        .sheet(isPresented: $showMemory) { CleanMemory { path.append($0) } }
        .sheet(isPresented: $briefing) {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Text("While you were out").font(Dial.text(.title3)).accessibilityAddTraits(.isHeader)
                    if let brief { Markdown(text: brief) } else { ProgressView().frame(maxWidth: .infinity) }
                }
                .padding(24).frame(maxWidth: .infinity, alignment: .leading)
            }
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
            .presentationBackground(Dial.page)
            .task {
                do { brief = try await model.brief().text } catch { brief = error.localizedDescription }
            }
        }
        .onAppear { if model.screen == "memory" { showMemory = true } }
        .onChange(of: chief?.at, initial: true) { if let chief { seen = chief.at } }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in typing = true; taps += 1 }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in typing = false }
        .task(id: "\(scenePhase == .active) \(chief != nil) \(CrewStore.shared.kick)") {
            guard scenePhase == .active, chief != nil else { return }
            // What is already on screen is history; a cached chat only answers again when something new happens.
            primed = feed.loaded
            if primed { clean.ingest(feed.rows, live: false) }
            await followChat("chief", model: model, failed: { error = $0 }, applied: { chat in
                clean.ingest(chat.messages, live: primed)
                primed = true
            })
        }
    }

    /// A line before the first timed message, and after every quarter of an hour of quiet. No time, no line.
    private static func times(_ rows: [ChatMessage]) -> [String: String] {
        var out: [String: String] = [:], last: Int?
        for row in rows {
            guard let at = row.at else { continue }
            if last.map({ at - $0 > 15 * 60_000 }) ?? true {
                let date = Date(timeIntervalSince1970: Double(at) / 1000)
                let day = Calendar.current.isDateInToday(date) ? "Today"
                    : Calendar.current.isDateInYesterday(date) ? "Yesterday" : date.formatted(.dateTime.day().month(.abbreviated))
                out[row.id] = "\(day) \(date.formatted(date: .omitted, time: .shortened))"
            }
            last = at
        }
        return out
    }

    /// His face floats at the top centre, a round button at each side.
    private func header(compact: Bool) -> some View {
        HStack(alignment: .top) {
            Menu {
                Button("While you were out", systemImage: "clock.arrow.circlepath") { brief = nil; briefing = true }
                Button("Earlier chats", systemImage: "bubble.left.and.bubble.right") { path.append(CleanThreads.everywhere) }
                Button("New chat", systemImage: "square.and.pencil") { clean.sheet = .newChat(nil, task: "") }
                if chief != nil { Button("His model", systemImage: "dial.medium") { models += 1 } }
            } label: { round("line.3.horizontal") }
            .accessibilityLabel("Menu")
            Spacer(minLength: 0)
            Button { taps += 1 } label: {
                VStack(spacing: -8) {
                    // `lowPower` keeps his poses and props and stops every idle loop.
                    // Small and alive: he blinks, looks up when you start typing, and hops when something is done.
                    AlfredView(state: mood, size: compact ? 40 : 58, compact: true, lookToken: taps)
                        .payoffHop(trigger: taps + done, height: 5)
                        .opacity(chief == nil ? 0.5 : 1)
                    Text("Alfred").font(Dial.text(.subheadline).weight(.semibold))
                        .padding(.horizontal, 16).padding(.vertical, 3)
                        .background(Dial.raised, in: Capsule())
                        .overlay(Capsule().strokeBorder(Dial.line))
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(PressStyle())
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Alfred")
            .accessibilityAddTraits(.isHeader)
            .animation(still ? nil : Clean.fold, value: compact)
            Spacer(minLength: 0)
            Button { showMemory = true } label: { round("book") }
                .buttonStyle(PressStyle())
                .disabled(chief == nil)
                .accessibilityLabel("What he knows")
        }
        .padding(.horizontal, 18).padding(.top, 6)
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }

    private func round(_ icon: String) -> some View {
        Image(systemName: icon).font(.system(size: 18, weight: .medium)).foregroundStyle(Dial.ink)
            .frame(width: 46, height: 46)
            .background(Dial.raised, in: Circle())
            .overlay(Circle().strokeBorder(Dial.ink.opacity(0.08)))
            .contentShape(Circle())
    }

    private var needs: [Need] {
        Need.list(model.state).filter { need in
            switch need {
            case .approval(let a): a.agentId == "chief"
            case .hands(let h): h.agentId == "chief"
            }
        }
    }

    @ViewBuilder private func row(_ message: ChatMessage) -> some View {
        switch message.role {
        case .you: YouBubble(text: message.text)
        case .agent:
            // His words as plain text, and his buttons as pills under them.
            let actions = message.actions ?? []
            VStack(alignment: .leading, spacing: 12) {
                VStack(alignment: .leading, spacing: 10) {
                    if message.card == "morning" {
                        Label("Good morning", systemImage: "sun.horizon").font(Dial.text(.headline))
                    }
                    Markdown(text: message.text, arriving: feed.fresh.contains(message.id))
                }
                .contextMenu { Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = message.text } }
                if !actions.isEmpty { CleanChiefButtons(actions: actions) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        // Steps are folded into one grey line above.
        case .tool: EmptyView()
        }
    }

    /// Nothing said yet: three short things to ask. A tap sends it.
    private var asks: some View {
        VStack(spacing: 10) {
            ForEach(["What needs me today?", "What did everyone finish?", "What should I do next?"], id: \.self) { ask in
                Button(ask) {
                    model.say(ask, to: "chief")
                    sentCount += 1
                }
                .buttonStyle(CleanButtonStyle())
                .disabled(!(chief?.canSend == true || chief?.state == .working))
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 24)
    }
}

/// Buttons under one of Alfred's messages. Each works once; the gateway removes them.
private struct CleanChiefButtons: View {
    var actions: [ChatAction]
    var model = AppModel.shared
    @State private var busy: String?
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            RoomFlow(spacing: 8) {
                ForEach(actions) { action in
                    Button {
                        busy = action.id
                        error = nil
                        Task {
                            defer { busy = nil }
                            do { try await model.chiefAction(action.id) } catch { self.error = error.localizedDescription }
                        }
                    } label: {
                        Text(busy == action.id ? "Working…" : action.label.prefix(1).uppercased() + action.label.dropFirst())
                            .font(Dial.text(.subheadline))
                            .multilineTextAlignment(.leading)
                            .padding(.horizontal, 22).padding(.vertical, 8)
                            .frame(minHeight: 44)
                            .background(Dial.raised, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(PressStyle())
                    .disabled(busy != nil)
                }
            }
            CleanError(text: error)
        }
    }
}

/// Sessions Alfred passed something to, joined to him by thin lines. A dot moves only for a real event.
private struct Lanes: View {
    var nodes: [Agent]
    @Environment(\.accessibilityReduceMotion) private var still
    var pulses: [String: CleanModel.Pulse]
    var open: (String) -> Void

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            lanes
                .containerRelativeFrame(.horizontal) { width, _ in
                    max(width, CGFloat(nodes.count) * 64)
                }
        }
        .defaultScrollAnchor(.center)
        .padding(.horizontal, 12)
    }

    private var lanes: some View {
        VStack(spacing: 0) {
            GeometryReader { geo in
                ZStack {
                    ForEach(Array(nodes.enumerated()), id: \.element.id) { index, agent in
                        let from = CGPoint(x: geo.size.width / 2, y: 0)
                        let to = CGPoint(x: geo.size.width * (CGFloat(index) + 0.5) / CGFloat(nodes.count), y: geo.size.height)
                        LaneCurve(from: from, to: to).stroke(Dial.ink.opacity(0.18), lineWidth: 1)
                        if !still { LaneDot(pulse: pulses[agent.id], from: from, to: to) }
                        else if pulses[agent.id] != nil { Envelope().position(x: to.x, y: to.y - 8) }
                    }
                }
            }
            .frame(height: 28)
            .accessibilityHidden(true)
            HStack(alignment: .top, spacing: 0) {
                ForEach(nodes) { agent in
                    Button { open(agent.id) } label: {
                        VStack(spacing: 2) {
                            Creature(kind: agent.kind, color: Dial.ink).frame(width: 20, height: 17)
                            Text(agent.project).font(Dial.text(.caption2).weight(.medium)).lineLimit(1)
                            if pulses[agent.id] != nil { Text("Sent").font(Dial.text(.caption2)).foregroundStyle(Clean.dim) }
                        }
                        .frame(minWidth: 44, maxWidth: .infinity, minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(PressStyle())
                    .zoomSource("c-\(agent.id)")
                    .accessibilityElement(children: .ignore)
                    .accessibilityAddTraits(.isButton)
                    .accessibilityLabel("Alfred passed something to \(agent.project), \(agent.tool). \(agent.state.cleanLabel)")
                }
            }
        }
    }
}

private func laneControls(_ from: CGPoint, _ to: CGPoint) -> (CGPoint, CGPoint) {
    let mid = (from.y + to.y) / 2
    return (CGPoint(x: from.x, y: mid), CGPoint(x: to.x, y: mid))
}

private struct LaneCurve: Shape {
    var from: CGPoint, to: CGPoint
    func path(in rect: CGRect) -> Path {
        let (a, b) = laneControls(from, to)
        var p = Path()
        p.move(to: from)
        p.addCurve(to: to, control1: a, control2: b)
        return p
    }
}

/// Rides the curve down when a message goes out.
private struct OnCurve: ViewModifier, Animatable {
    var t: CGFloat
    var from: CGPoint, to: CGPoint
    var animatableData: CGFloat {
        get { t }
        set { t = newValue }
    }
    func body(content: Content) -> some View {
        let (a, b) = laneControls(from, to)
        let u = 1 - t
        let x = u * u * u * from.x + 3 * u * u * t * a.x + 3 * u * t * t * b.x + t * t * t * to.x
        let y = u * u * u * from.y + 3 * u * u * t * a.y + 3 * u * t * t * b.y + t * t * t * to.y
        content.position(x: x, y: y)
    }
}

private struct Envelope: View {
    var body: some View { Image("AlfredEnvelope").resizable().scaledToFit().frame(width: 16, height: 16) }
}

private struct LaneDot: View {
    var pulse: CleanModel.Pulse?
    var from: CGPoint, to: CGPoint
    @State private var t: CGFloat = 0
    @State private var shown = false

    var body: some View {
        // His envelope travels to the session, once.
        Envelope()
            .opacity(shown ? 1 : 0)
            .modifier(OnCurve(t: t, from: from, to: to))
            .onChange(of: pulse?.serial, initial: true) {
                guard pulse != nil else { return }
                t = 0
                shown = true
                withAnimation(Clean.pass) { t = 1 } completion: { shown = false }
            }
    }
}
