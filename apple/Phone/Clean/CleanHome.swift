import SwiftUI

/// Home: the living dial of who works for you, and under it the light sheet with what needs you, what is running,
/// the rooms and the projects. Scrolling folds the dial into a small one on top.
struct CleanHome: View {
    @Binding var path: [String]
    var model = AppModel.shared
    var clean = CleanModel.shared
    @Environment(\.accessibilityReduceMotion) private var still
    @Environment(\.dynamicTypeSize) private var type
    @Environment(\.scenePhase) private var scenePhase
    /// Goes up when an agent really does something.
    @State private var beat = 0
    @State private var felt = Date.distantPast
    @State private var passed = 0
    @State private var folded = false

    private var running: [Agent] { model.state.workingChats }
    private var starting: [Agent] {
        model.outbox.starting.filter { s in model.agent(s.real ?? s.id) == nil }.compactMap { model.shown($0.id) }
    }
    private var everyone: [Agent] { model.state.agents.filter { !$0.isChief } }
    /// Chats, never their helpers.
    private var busy: Int { running.count }
    private var chats: Int { model.state.leads.filter { !$0.isChief }.count }
    private var share: Double { chats == 0 ? 0 : min(1, Double(busy) / Double(chats)) }
    /// What changes when a step finishes or an answer comes.
    private var signature: String { everyone.map { "\($0.id) \($0.state.rawValue) \($0.doing)" }.joined() }
    private var finished: Int { everyone.filter { $0.state == .done }.count }

    var body: some View {
        ScrollView {
            // Not lazy: folding a project has to move everything below it in one go.
            VStack(spacing: 8) {
                VStack(spacing: 12) {
                    top
                    CleanBanner()
                    if clean.showQuietTour {
                        HStack(spacing: 10) {
                            Text(clean.welcome?.quietLine ?? "I'm Alfred — I look after your crew. Say /tour anytime.")
                                .font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                            Spacer(minLength: 4)
                            Button("Tour") { clean.openWelcomeTour() }.font(Dial.text(.footnote).weight(.semibold)).buttonStyle(CleanTextAction())
                            Button("Dismiss") { clean.dismissQuietTour() }.font(Dial.text(.footnote)).foregroundStyle(Clean.dim).buttonStyle(CleanTextAction())
                        }
                        .padding(.horizontal, 12).padding(.vertical, 6)
                        .background(Dial.box, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }
                    dial
                }
                .padding(.horizontal, 22)
                .padding(.top, 8)
                sheet.padding(.horizontal, 8)
            }
            .padding(.bottom, 8)
            .animation(still ? nil : Clean.fold, value: running.map(\.id))
        }
        .scrollIndicators(.hidden)
        // Rows fade into the sheet's own colour before they reach the floating bar.
        .overlay(alignment: .bottom) {
            let light = Ground.color(Ground.text)
            LinearGradient(colors: [light.opacity(0), light], startPoint: .top, endPoint: .bottom)
                .frame(height: 40)
                .background(alignment: .top) { light.frame(height: 160).offset(y: 40) }
                .padding(.horizontal, 8)
                .allowsHitTesting(false)
        }
        .onScrollGeometryChange(for: Bool.self) { $0.contentOffset.y + $0.contentInsets.top > 250 } action: { _, now in folded = now }
        .overlay(alignment: .top) { if folded { small.transition(.move(edge: .top).combined(with: .opacity)) } }
        .animation(still ? .easeOut(duration: 0.15) : Clean.panel, value: folded)
        .onChange(of: signature) {
            beat += 1
            // A tick passes under the finger, but never more often than every few seconds.
            if scenePhase == .active && Date.now.timeIntervalSince(felt) > 4 {
                felt = .now
                passed += 1
            }
        }
        .sensoryFeedback(.impact(weight: .light, intensity: 0.5), trigger: passed)
        .sensoryFeedback(.success, trigger: finished) { old, new in new > old }
        .refreshable {
            if !model.demo { await CrewStore.shared.refresh() }
            await clean.refresh()
            await clean.refreshHealth()
            await RoomsModel.shared.refresh()
        }
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await clean.refresh()
            while !Task.isCancelled {
                await clean.refreshHealth()
                await RoomsModel.shared.refresh()
                try? await Task.sleep(for: .seconds(15))
            }
        }
    }

    private var greeting: String {
        switch Calendar.current.component(.hour, from: .now) {
        case 5..<12: "Morning, bro."
        case 12..<18: "Afternoon, bro."
        default: "Evening, bro."
        }
    }

    private var top: some View {
        HStack(spacing: 8) {
            Text(greeting).font(Dial.text(.title)).accessibilityAddTraits(.isHeader)
            Spacer(minLength: 0)
            Button { clean.sheet = .settings } label: {
                Image(systemName: "gearshape").font(.system(size: 19, weight: .medium))
                    .frame(width: 46, height: 46)
                    .background(Dial.raised, in: Circle())
                    .contentShape(Circle())
            }
            .buttonStyle(PressStyle())
            .accessibilityLabel("Settings")
            Button { clean.sheet = .newChat(nil, task: "") } label: {
                Image(systemName: "plus").font(.system(size: 19, weight: .medium))
                    .frame(width: 46, height: 46)
                    .background(Dial.raised, in: Circle())
                    .contentShape(Circle())
            }
            .buttonStyle(PressStyle())
            .accessibilityLabel("New chat")
        }
    }

    /// The tools at work, one of each, on the ring.
    private var onRing: [Agent] {
        var seen: Set<AgentKind> = []
        return running.filter { seen.insert($0.kind).inserted }.prefix(4).map { $0 }
    }

    private var dial: some View {
        let last = everyone.filter { $0.state == .done }.max { $0.at < $1.at }
        let angles: [Double] = [-150, -30, 150, 30]
        return ZStack {
            Button { path.append(CleanThreads.everywhere) } label: {
                ZStack {
                    LivingDial(share: share, beat: beat)
                    VStack(spacing: 2) {
                        if busy > 0 {
                            Text("\(busy)").font(Dial.number(76)).monospacedDigit().contentTransition(.numericText())
                            Text("working for you").font(Dial.text(.subheadline)).foregroundStyle(Clean.dim)
                        } else {
                            Text("All quiet").font(Dial.number(34))
                            if let last {
                                Text(last.title).font(Dial.text(.footnote)).foregroundStyle(Clean.dim).lineLimit(2)
                                    .multilineTextAlignment(.center)
                            }
                        }
                    }
                    .frame(maxWidth: 160)
                }
                .frame(width: 252, height: 252)
                .contentShape(Circle())
            }
            .buttonStyle(PressStyle())
            .accessibilityElement(children: .ignore)
            .accessibilityAddTraits(.isButton)
            .accessibilityLabel(busy > 0 ? "\(busy) working for you" : "All quiet")
            .accessibilityHint("Shows every chat")
            ForEach(Array(onRing.enumerated()), id: \.element.kind) { index, agent in
                let angle = angles[index] * .pi / 180
                Button { path.append(agent.id) } label: {
                    Creature(kind: agent.kind, color: Ground.color(Ground.page)).frame(width: 24, height: 20)
                        .frame(width: 44, height: 44)
                        .background(Ground.color(Ground.text), in: Circle())
                        .shadow(color: .black.opacity(0.4), radius: 10, y: 8)
                }
                .buttonStyle(PressStyle())
                .offset(x: 148 * cos(angle), y: 140 * sin(angle))
                .transition(.scale(scale: 0.9).combined(with: .opacity))
                .accessibilityLabel("\(toolName(agent.tool)) on \(agent.title)")
            }
        }
        .frame(maxWidth: .infinity, minHeight: 290)
        // Air between the badges and the sheet.
        .padding(.bottom, 12)
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }

    /// The dial, folded away: still there while you scroll.
    private var small: some View {
        HStack(spacing: 10) {
            ZStack {
                LivingDial(share: share, beat: beat, ticks: 28)
                Text("\(busy)").font(.system(.footnote, weight: .semibold)).monospacedDigit()
            }
            .frame(width: 40, height: 40)
            Text(busy > 0 ? "working for you" : "All quiet").font(Dial.text(.footnote))
        }
        .padding(.leading, 4).padding(.trailing, 16).padding(.vertical, 2)
        .background(Dial.raised, in: Capsule())
        .overlay(Capsule().strokeBorder(Dial.line))
        .shadow(color: .black.opacity(0.45), radius: 14, y: 8)
        .padding(.top, 4)
        .accessibilityHidden(true)
    }

    private var sheet: some View {
        VStack(spacing: 20) {
            NeedsYouStack(items: Need.list(model.state), path: $path)
            VStack(spacing: 0) {
                Button { path.append(CleanThreads.everywhere) } label: {
                    HStack(spacing: 6) {
                        CleanHeading(text: "Working now").fixedSize()
                        Image(systemName: "chevron.right").font(Dial.text(.caption).weight(.semibold)).foregroundStyle(Clean.dim)
                        Spacer(minLength: 0)
                    }
                    .frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
                .accessibilityHint("Shows every chat and what it is doing")
                // A new chat stands here from its first second.
                ForEach(starting) { row($0).hairline() }
                ForEach(running) { row($0).hairline() }
                if running.isEmpty && starting.isEmpty { Sleeping(text: "Nobody is running. A new chat wakes them.") }
            }
            RoomHomeSection(path: $path)
            CleanProjects(path: $path)
            if !model.state.away && model.paired {
                Button { clean.settingsPage = .mac; clean.sheet = .settings } label: {
                    Label("Claude asks on your Mac. Tap to get it here", systemImage: "moon")
                        .font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                        .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
            }
        }
        .padding(.horizontal, 24)
        .padding(.top, 24)
        // The last row ends above the fade and the floating bar.
        .padding(.bottom, 56)
        .frame(minHeight: 420, alignment: .top)
        .lightSheet()
    }

    private func row(_ agent: Agent) -> some View {
        let helpers = max(model.state.workers(of: agent.id).filter { $0.state == .working }.count, agent.team?.working ?? 0)
        let doing = helpers > 0 && agent.doing.hasPrefix("leading") ? "" : agent.doing
        let with = helpers > 0 ? "with \(helpers) helper\(helpers == 1 ? "" : "s")" : ""
        let joined = [doing, with].filter { !$0.isEmpty }.joined(separator: ", ")
        let line = joined.isEmpty ? agent.project : joined
        return Button { path.append(agent.id) } label: {
            HStack(spacing: 14) {
                Creature(kind: agent.kind, color: Dial.ink).frame(width: 28, height: 23)
                VStack(alignment: .leading, spacing: 2) {
                    Text(agent.title).font(Dial.text(.callout).weight(.semibold)).lineLimit(type.isAccessibilitySize ? nil : 1)
                    Text(line)
                        .font(Dial.text(.footnote)).foregroundStyle(Clean.dim).lineLimit(type.isAccessibilitySize ? nil : 1)
                        .contentTransition(.opacity)
                }
                Spacer(minLength: 0)
                ActivityLine(activity: agent.doing, at: agent.at, quiet: agent.doing.isEmpty && helpers == 0)
            }
            .padding(.vertical, 6).frame(minHeight: 60)
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .zoomSource("c-\(agent.id)")
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isButton)
        .accessibilityLabel("\(agent.title), \(agent.project), \(line)")
    }
}
