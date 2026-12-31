import SwiftUI

/// The projects, folding open in place: the folder opens, its sessions come down a thin tree line
/// one after another, and everything below moves out of the way.
struct CleanProjects: View {
    @Binding var path: [String]
    var model = AppModel.shared
    var clean = CleanModel.shared
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var type
    @State private var cleaning: (project: CrewProject, place: ProjectPlace)?
    @State private var cleaningNow = false
    @State private var done: [String: String] = [:]
    @State private var error: String?
    /// Opened by a tap for the first time, so its rows come in one by one. Nothing is ever replayed.
    @State private var unfolding: Set<String> = []
    @State private var unfolded: Set<String> = []
    /// The row swiped aside, showing its plus.
    @State private var swiped: String?

    private struct Group_: Identifiable {
        var name: String
        var project: CrewProject?
        var sessions: [Agent]
        var id: String { name }
    }

    private static func age(_ ms: Int) -> Double { (Date.now.timeIntervalSince1970 * 1000 - Double(ms)) / 86_400_000 }
    private static func busy(_ a: Agent) -> Bool { a.state == .working || a.state == .waiting }
    /// A chat touched in the last 3 days, or busy.
    private static func recent(_ a: Agent) -> Bool { busy(a) || age(a.at) < 3 }
    /// A project worked in during the last 7 days, busy, or open right now.
    private func recent(_ g: Group_) -> Bool {
        clean.openProjects.contains(g.name) || g.sessions.contains(where: Self.busy)
            || Self.age(max(g.project?.at ?? 0, g.sessions.map(\.at).max() ?? 0)) < 7
    }

    /// Projects with sessions first, in the order that puts what needs you on top, then the quiet ones.
    private var groups: [Group_] {
        let list = clean.projects?.projects ?? []
        var out = model.state.projects.compactMap { name, agents -> Group_? in
            let rest = agents.filter { !$0.isChief }
            return rest.isEmpty ? nil : Group_(name: name, project: list.first { $0.name == name }, sessions: rest)
        }
        let have = Set(out.map(\.name))
        out += list.filter { !have.contains($0.name) }.sorted { ($0.at ?? 0) > ($1.at ?? 0) }
            .map { Group_(name: $0.name, project: $0, sessions: []) }
        return out
    }

    var body: some View {
        let groups = groups
        let now = groups.filter(recent), old = groups.filter { !recent($0) }
        VStack(spacing: 0) {
            CleanHeading(text: "Projects").frame(minHeight: 44)
            ForEach(now + (clean.moreProjects ? old : [])) { group in
                VStack(spacing: 0) {
                    header(group).hairline()
                    if clean.openProjects.contains(group.name) { tree(group) }
                }
            }
            if !old.isEmpty {
                Button {
                    withAnimation(reduceMotion ? nil : Clean.fold) { clean.moreProjects.toggle() }
                } label: {
                    Text(clean.moreProjects ? "Show less" : "Show \(old.count) more").foregroundStyle(Clean.dim)
                        .frame(maxWidth: .infinity, minHeight: 46, alignment: .leading).padding(.leading, 40)
                        .contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
            }
            if groups.isEmpty {
                Text(model.link == .live ? "No projects yet. Open one on your Mac and it shows up here." : "Projects show up once your Mac answers.")
                    .font(Dial.text(.body)).foregroundStyle(Clean.dim)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            CleanError(text: error ?? clean.projectsError)
        }
        .alert("Clean up Crew's worktrees?", isPresented: Binding { cleaning != nil } set: { if !$0 { cleaning = nil } },
               presenting: cleaning) { target in
            Button("Go back", role: .cancel) {}
            Button("Clean up") { Task { await cleanUp(target.project, target.place) } }
        } message: { target in
            Text("On \(target.place.machine), removes only Crew's own worktrees that are finished and pushed. Kept: anything unsaved, unpushed or with an agent in it. Branches and your own folder stay.")
        }
    }

    /// What happened there last, in a few words.
    private func latest(_ group: Group_) -> String {
        guard let last = group.sessions.max(by: { $0.at < $1.at }) else { return "No chats yet" }
        if last.state == .working && !last.doing.isEmpty { return last.doing }
        return "\(last.title), \(clean.spoken(last).lowercased())"
    }

    private func newChat(_ group: Group_) {
        swiped = nil
        if let project = group.project { clean.sheet = .newChat(project, task: "") }
    }

    /// Creature, name and what happened last. A swipe to the left or a long press offers a new chat.
    private func header(_ group: Group_) -> some View {
        let open = clean.openProjects.contains(group.name)
        let waiting = group.sessions.contains { $0.state == .waiting }
        let mark: AgentState = waiting ? .waiting : group.sessions.contains { $0.state == .working } ? .working : .idle
        let lead = group.sessions.max { $0.at < $1.at }
        let line = latest(group)
        return HStack(spacing: 8) {
            Button {
                if swiped != nil { return withAnimation(reduceMotion ? nil : Clean.fold) { swiped = nil } }
                if !open && unfolded.insert(group.name).inserted { unfolding.insert(group.name) }
                else { unfolding.remove(group.name) }
                withAnimation(reduceMotion ? nil : Clean.fold) {
                    if clean.openProjects.remove(group.name) == nil { clean.openProjects.insert(group.name) }
                    else { clean.allSessions.remove(group.name) }
                }
            } label: {
                HStack(spacing: 14) {
                    Group {
                        if let lead {
                            Creature(kind: lead.kind, color: Dial.ink, asleep: mark == .idle)
                        } else {
                            FolderIcon(open: open ? 1 : 0)
                                .stroke(Dial.ink.opacity(0.65), style: StrokeStyle(lineWidth: 1.4, lineCap: .round, lineJoin: .round))
                                .frame(width: 20, height: 16)
                        }
                    }
                    .frame(width: 28, height: 23)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(group.name).font(Dial.text(.callout).weight(.semibold)).lineLimit(type.isAccessibilitySize ? nil : 1)
                        Text(line).font(Dial.text(.footnote)).foregroundStyle(Clean.dim).lineLimit(type.isAccessibilitySize ? nil : 1)
                    }
                    Spacer(minLength: 0)
                    if !open { StateMark(state: mark) }
                }
                .frame(minHeight: 60)
                .contentShape(Rectangle())
            }
            .buttonStyle(PressStyle())
            .accessibilityElement(children: .ignore)
            .accessibilityAddTraits(.isButton)
            .accessibilityLabel("\(group.name), \(line)\(waiting ? ", needs you" : "")")
            .accessibilityValue(open ? "Open" : "Closed")
            .accessibilityAction(named: "New chat here") { newChat(group) }
            if swiped == group.name && group.project != nil {
                Button { newChat(group) } label: {
                    Image(systemName: "plus").font(Dial.text(.body).weight(.semibold)).foregroundStyle(Dial.page)
                        .frame(width: 44, height: 44).background(Dial.ink, in: Circle())
                }
                .buttonStyle(PressStyle())
                .accessibilityLabel("New chat in \(group.name)")
                .transition(.scale(scale: 0.9).combined(with: .opacity))
            }
        }
        .contextMenu {
            if group.project != nil { Button("New chat here", systemImage: "plus") { newChat(group) } }
        }
        .simultaneousGesture(DragGesture(minimumDistance: 24).onEnded { value in
            let across = value.translation.width
            guard abs(across) > 30, abs(across) > abs(value.translation.height) * 1.5 else { return }
            withAnimation(reduceMotion ? nil : Clean.fold) { swiped = across < 0 ? group.name : nil }
        })
    }

    @ViewBuilder private func tree(_ group: Group_) -> some View {
        let all = clean.allSessions.contains(group.name)
        let fresh = group.sessions.filter(Self.recent)
        let shown = all ? group.sessions : fresh
        let older = group.sessions.count - fresh.count
        let trees = group.project?.places.filter { ($0.worktrees?.count ?? 0) > 0 } ?? []
        let threads = !group.sessions.isEmpty
        let extra = (older > 0 || group.sessions.isEmpty ? 1 : 0) + trees.count + (threads ? 1 : 0) + (group.project != nil ? 1 : 0)
        let animate = unfolding.contains(group.name)
        let branch = { (index: Int, last: Bool, content: AnyView) in
            Branch(delay: Double(index) * 0.045, last: last, animate: animate && index < 4) { content }
        }
        VStack(spacing: 0) {
            ForEach(Array(shown.enumerated()), id: \.element.id) { index, agent in
                branch(index, index == shown.count - 1 && extra == 0, AnyView(session(agent)))
            }
            if group.sessions.isEmpty {
                branch(0, trees.isEmpty && group.project == nil, AnyView(
                    Text("No chats yet").foregroundStyle(Clean.dim).frame(maxWidth: .infinity, minHeight: 46, alignment: .leading)
                ))
            }
            if older > 0 {
                branch(shown.count, false, AnyView(
                    Button {
                        // The rest appear at once.
                        unfolding.remove(group.name)
                        if clean.allSessions.remove(group.name) == nil { clean.allSessions.insert(group.name) }
                    } label: {
                        Text(all ? "Show less" : "All \(group.sessions.count) chats").foregroundStyle(Clean.dim)
                            .frame(maxWidth: .infinity, minHeight: 46, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(PressStyle())
                ))
            }
            if group.project != nil {
                branch(shown.count, false, AnyView(
                    Button { newChat(group) } label: {
                        Label("New chat here", systemImage: "plus")
                            .frame(maxWidth: .infinity, minHeight: 46, alignment: .leading).contentShape(Rectangle())
                    }
                    .buttonStyle(PressStyle())
                ))
            }
            if threads {
                branch(shown.count + 1, trees.isEmpty, AnyView(
                    Button { path.append(CleanThreads.route(group.name)) } label: {
                        Text("See what everyone is doing").foregroundStyle(Clean.dim)
                            .frame(maxWidth: .infinity, minHeight: 46, alignment: .leading).contentShape(Rectangle())
                    }
                    .buttonStyle(PressStyle())
                ))
            }
            if let project = group.project {
                ForEach(Array(trees.enumerated()), id: \.element) { index, place in
                    let count = place.worktrees?.count ?? 0
                    branch(shown.count + 1 + index, index == trees.count - 1, AnyView(
                        Button {
                            cleaning = (project, place)
                        } label: {
                            Text(cleaningNow ? "Cleaning up…" : "Clean up \(count) worktree\(count == 1 ? "" : "s") on \(place.machine)")
                                .font(Dial.text(.subheadline)).foregroundStyle(Clean.dim)
                                .frame(maxWidth: .infinity, minHeight: 46, alignment: .leading)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(PressStyle())
                        .disabled(cleaningNow)
                    ))
                }
                if let text = done[project.id] {
                    Text(text).font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                        .frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 40)
                }
            }
        }
        .transition(.asymmetric(insertion: .identity, removal: reduceMotion ? .identity : .opacity))
    }

    private func session(_ agent: Agent) -> some View {
        Button { path.append(agent.id) } label: {
            HStack(spacing: 10) {
                Creature(kind: agent.kind, color: Dial.ink, asleep: agent.state == .idle).frame(width: 24, height: 20)
                Text(agent.title).font(Dial.text(.subheadline)).lineLimit(type.isAccessibilitySize ? nil : 1)
                Spacer(minLength: 6)
                if let account = agent.account { Text(account).font(Dial.text(.caption)).foregroundStyle(Clean.dim).lineLimit(1) }
                StateMark(state: agent.state, unread: clean.unread.contains(agent.id))
            }
            .frame(minHeight: 46)
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        // A running session is also listed above; only that row is the zoom source.
        .modifier(SourceUnlessRunning(agent: agent))
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isButton)
        .accessibilityLabel("\(agent.title), \(agent.tool), \(agent.account ?? ""), \(clean.spoken(agent))")
    }

    private func cleanUp(_ project: CrewProject, _ place: ProjectPlace) async {
        cleaningNow = true
        error = nil
        defer { cleaningNow = false }
        do {
            let result = try await model.cleanUp(project: project.id, machine: place.machine)
            done[project.id] = result.machines.flatMap { machine in
                ["Removed \(machine.removed)\(machine.freed.map { ", freed \(Clean.bytes(Double($0)))" } ?? "")"]
                    + (machine.kept ?? []).map { "Kept \($0.branch ?? "one"): \($0.why)" }
            }.joined(separator: "\n")
            await clean.refresh()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// One row on the tree line. Comes in a moment after the one above it.
private struct Branch<Content: View>: View {
    var delay: Double
    var last: Bool
    var content: Content
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var shown: Bool

    init(delay: Double, last: Bool, animate: Bool, @ViewBuilder content: () -> Content) {
        self.delay = delay
        self.last = last
        self.content = content()
        _shown = State(initialValue: !animate)
    }

    var body: some View {
        HStack(spacing: 10) {
            TreeLine(last: last).stroke(Dial.ink.opacity(0.18), lineWidth: 1).frame(width: 17)
            content
        }
        .padding(.leading, 17)
        .frame(minHeight: 46)
        .fixedSize(horizontal: false, vertical: true)
        .opacity(shown || reduceMotion ? 1 : 0.6)
        .offset(y: shown || reduceMotion ? 0 : -4)
        .onAppear {
            guard !shown else { return }
            withAnimation(reduceMotion ? nil : Clean.ink.delay(delay)) { shown = true }
        }
    }
}

private struct SourceUnlessRunning: ViewModifier {
    var agent: Agent
    func body(content: Content) -> some View {
        if agent.state == .working { content } else { content.zoomSource("c-\(agent.id)") }
    }
}

/// A folder whose front flap leans open.
struct FolderIcon: Shape {
    var open: CGFloat
    var animatableData: CGFloat {
        get { open }
        set { open = newValue }
    }
    func path(in r: CGRect) -> Path {
        let w = r.width, h = r.height, lean = w * 0.16 * open, top = h * (0.3 + 0.18 * open)
        var p = Path()
        // Back with its tab.
        p.move(to: CGPoint(x: 0, y: h * 0.9))
        p.addLine(to: CGPoint(x: 0, y: h * 0.12))
        p.addQuadCurve(to: CGPoint(x: w * 0.1, y: 0), control: .zero)
        p.addLine(to: CGPoint(x: w * 0.32, y: 0))
        p.addLine(to: CGPoint(x: w * 0.44, y: h * 0.16))
        p.addLine(to: CGPoint(x: w * 0.88, y: h * 0.16))
        p.addQuadCurve(to: CGPoint(x: w * 0.96, y: h * 0.26), control: CGPoint(x: w * 0.96, y: h * 0.16))
        p.addLine(to: CGPoint(x: w * 0.96, y: top))
        // Front flap.
        p.move(to: CGPoint(x: lean, y: top))
        p.addLine(to: CGPoint(x: w * 0.96 + lean, y: top))
        p.addLine(to: CGPoint(x: w * 0.96, y: h))
        p.addLine(to: CGPoint(x: w * 0.08, y: h))
        p.addQuadCurve(to: CGPoint(x: 0, y: h * 0.9), control: CGPoint(x: 0, y: h))
        p.addLine(to: CGPoint(x: lean, y: top))
        return p
    }
}

/// The thin line a session hangs from: down the side and a rounded elbow to the row.
private struct TreeLine: Shape {
    var last: Bool
    func path(in r: CGRect) -> Path {
        let x = r.minX + 1, mid = r.midY, turn: CGFloat = 8
        var p = Path()
        p.move(to: CGPoint(x: x, y: r.minY))
        p.addLine(to: CGPoint(x: x, y: mid - turn))
        p.addQuadCurve(to: CGPoint(x: x + turn, y: mid), control: CGPoint(x: x, y: mid))
        p.addLine(to: CGPoint(x: r.maxX, y: mid))
        if !last {
            p.move(to: CGPoint(x: x, y: mid - turn))
            p.addLine(to: CGPoint(x: x, y: r.maxY))
        }
        return p
    }
}

/// Turning ring while it works, orange when it needs you, a white dot for a reply you haven't opened.
struct StateMark: View {
    var state: AgentState
    var unread = false
    var body: some View {
        switch state {
        case .working: WorkingMark()
        case .waiting: Circle().fill(Dial.ink).frame(width: 8, height: 8)
        case .failed: Circle().fill(Dial.red).frame(width: 8, height: 8)
        case .done where unread: Circle().fill(Dial.ink).frame(width: 6, height: 6)
        default: EmptyView()
        }
    }
}
