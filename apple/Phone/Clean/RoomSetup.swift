import SwiftUI

/// One calm page: the goal, how cool, where, who does what, what always holds. Then Start.
struct RoomSetup: View {
    @Binding var path: [String]
    var model = AppModel.shared
    var clean = CleanModel.shared
    @State private var goal = ""
    @State private var style = "Cool"
    @State private var projectID: String?
    @State private var members: [RoomMember] = []
    @State private var rules = RoomRules()
    @State private var rule = ""
    /// Where this project can run right now, from the Mac.
    @State private var places: [PlaceOption] = []
    /// The owner's yes to pushing the room's own branches.
    @State private var push = false
    /// No new turn starts on an account at or past this much of a window.
    @State private var stopAt = 95
    @State private var useAllAccounts = false
    @State private var allowCodexWorkers = false
    @State private var codex: [CodexAccounts.Account] = []
    /// The tool list, for model names.
    @State private var catalog = PickerModel()
    @State private var choosing: Choosing?
    @State private var busy = false
    @State private var error: String?
    /// The same request keeps its id across retries.
    @State private var request: (key: String, id: UUID)?
    @Environment(\.accessibilityReduceMotion) private var still
    @Environment(\.dynamicTypeSize) private var type
    @FocusState private var focus: Bool

    /// `from` is what the picker opened on, so closing it untouched changes nothing.
    private struct Choosing: Identifiable { var id: String; var picker: PickerModel; var from: Pick }
    private static let styles = ["Clean", "Cool", "Show off"]

    private var projects: [CrewProject] { clean.projects?.projects ?? [] }
    private var project: CrewProject? { projects.first { $0.id == projectID } ?? projects.max { ($0.at ?? 0) < ($1.at ?? 0) } }
    private var words: String { goal.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var ready: Bool { !words.isEmpty && project != nil && members.contains { $0.role == "lead" } && !busy && blocked == nil }
    private var onGitHub: Bool { RoomCrew.onGitHub(project?.remote) }
    private var away: Bool { members.contains { $0.where == "windows" || $0.where == "cloud" } }
    private var blocked: String? {
        if away && !push { return "Turn on the push switch, so Windows and the cloud can hand work back." }
        if !allowCodexWorkers && members.contains(where: { $0.role == "worker" && $0.harness == "codex" }) {
            return "Let Codex work here, or give that worker another tool."
        }
        return nil
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 26) {
                block("Goal") {
                    TextField("What should get better until you say done?", text: $goal, axis: .vertical)
                        .lineLimit(2...6).tint(Dial.ink).focused($focus)
                        .cleanCard()
                        .accessibilityLabel("Goal")
                }
                block("How cool") { cool }
                block("Project") {
                    Menu {
                        ForEach(projects) { p in Button(p.name) { projectID = p.id } }
                    } label: {
                        HStack {
                            Label(project?.name ?? "No project", systemImage: "folder")
                            Spacer()
                            Image(systemName: "chevron.up.chevron.down").font(Dial.text(.caption)).foregroundStyle(Clean.dim)
                        }
                        .frame(minHeight: 36).foregroundStyle(Dial.ink)
                        .cleanCard(padding: 12)
                    }
                    .accessibilityLabel("Project")
                    .accessibilityValue(project?.name ?? "No project")
                }
                block("Crew") { crew }
                if onGitHub { consent }
                block("Accounts") { accounts }
                block("Always") { always }
            }
            .padding(18)
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: 6) {
                CleanError(text: error ?? clean.projectsError)
                if let blocked, !busy { Text(blocked).font(Dial.text(.footnote)).foregroundStyle(Dial.ink) }
                Button { Task { await start() } } label: {
                    Text(busy ? "Starting…" : "Start").frame(maxWidth: .infinity, minHeight: 30)
                }
                .buttonStyle(CleanButtonStyle(primary: true))
                .disabled(!ready)
            }
            .padding(.horizontal, 18).padding(.vertical, 8)
            .background(Dial.page)
        }
        .background(Dial.page.ignoresSafeArea())
        .navigationTitle("New room")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
        .sheet(item: $choosing) { choice in
            CleanPicker(picker: choice.picker)
                .onDisappear { chose(choice) }
        }
        .task { await prepare() }
        .task(id: project?.id) { await loadPlaces() }
        .task {
            codex = (try? await model.codexAccounts()) ?? []
            if clean.limits == nil { await clean.refresh() }
        }
    }

    private func block(_ title: String, @ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            CleanHeading(text: title)
            content()
        }
    }

    private var cool: some View {
        let layout = type.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 4)) : AnyLayout(HStackLayout(spacing: 4))
        return layout {
            ForEach(Self.styles, id: \.self) { s in
                Button { style = s } label: {
                    Text(s).font(Dial.text(.subheadline).weight(.medium))
                        .foregroundStyle(style == s ? Dial.page : Dial.ink)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(style == s ? Dial.ink : .clear, in: Capsule())
                        .contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
                .accessibilityAddTraits(style == s ? .isSelected : [])
            }
        }
        .padding(3)
        .background(Clean.card, in: RoundedRectangle(cornerRadius: 26, style: .continuous))
        .animation(still ? nil : Clean.fold, value: style)
        .sensoryFeedback(.selection, trigger: style)
    }

    // MARK: Crew

    private func modelName(_ m: RoomMember) -> String {
        let name = catalog.harnesses.first { $0.id == m.harness }?.models.first { $0.id == m.model }?.name ?? m.model ?? m.harness
        return [name, m.effort].compactMap(\.self).filter { !$0.isEmpty }.joined(separator: ", ")
    }

    private var crew: some View {
        VStack(alignment: .leading, spacing: 0) {
            if members.isEmpty {
                Text(catalog.failure ?? "Asking your Mac who is free…").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                    .padding(.vertical, 12)
            }
            ForEach($members) { $m in
                HStack(alignment: .top, spacing: 12) {
                    Creature(kind: m.kind, color: Dial.ink).frame(width: 28, height: 23).padding(.top, 12)
                    VStack(alignment: .leading, spacing: 0) {
                        HStack(spacing: 6) {
                            Text(m.roleName).font(Dial.text(.callout).weight(.semibold))
                            Spacer(minLength: 0)
                            Button { Task { await choose(m) } } label: {
                                HStack(spacing: 4) {
                                    Text(modelName(m)).lineLimit(2).multilineTextAlignment(.trailing)
                                    Image(systemName: "chevron.right").font(Dial.text(.caption2))
                                }
                                .font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                            }
                            .buttonStyle(CleanTextAction())
                            .accessibilityLabel("\(m.roleName) model")
                            .accessibilityValue(modelName(m))
                            if m.role != "lead" {
                                Button { members.removeAll { $0.id == m.id } } label: {
                                    Image(systemName: "xmark").font(Dial.text(.caption2)).foregroundStyle(Clean.dim)
                                        .frame(width: 28, height: 44).contentShape(Rectangle().inset(by: -8))
                                }
                                .buttonStyle(PressStyle())
                                .accessibilityLabel("Remove \(m.roleName) \(m.name)")
                            }
                        }
                        TextField("Their job, in one line", text: $m.job, axis: .vertical)
                            .lineLimit(1...3).font(Dial.text(.subheadline)).foregroundStyle(Dial.ink.opacity(0.8)).tint(Dial.ink)
                            .padding(.bottom, 10)
                            .accessibilityLabel("\(m.roleName) job")
                        place($m)
                    }
                }
                .padding(.vertical, 2)
                if m.id != members.last?.id { Rectangle().fill(Dial.ink.opacity(0.08)).frame(height: 0.5).padding(.leading, 40) }
            }
            if !members.isEmpty {
                Menu {
                    Button("Advisor") { add("advisor") }
                    Button("Scout") { add("scout") }.disabled(members.contains { $0.role == "scout" })
                    Button("Worker") { add("worker") }
                } label: {
                    Label("Add someone", systemImage: "plus").font(Dial.text(.subheadline)).foregroundStyle(Clean.dim).cleanTarget()
                }
            }
        }
        .cleanCard(padding: 12)
        .animation(still ? nil : Clean.fold, value: members.map(\.id))
    }

    // MARK: Accounts

    /// What is left, per account, and where the crew stops.
    private var accounts: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(codex.enumerated()), id: \.element.id) { index, a in
                account("codex", "Codex, account \(index + 1), \(a.label)", a.windows)
            }
            ForEach((clean.limits?.tools ?? []).filter { $0.known && (codex.isEmpty || $0.id != "codex") }) {
                account($0.id, $0.id.capitalized, $0.windows)
            }
            if codex.isEmpty && clean.limits == nil { Text("No readings from your Mac yet.").font(Dial.text(.footnote)).foregroundStyle(Clean.dim) }
            Toggle(isOn: $useAllAccounts) { Text("Use all my accounts").font(Dial.text(.subheadline)) }
                .tint(Dial.raised).frame(minHeight: 44)
            Toggle(isOn: $allowCodexWorkers) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Let Codex work here").font(Dial.text(.subheadline))
                    Text("Codex can read other files on this Mac").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                }
            }
            .tint(Dial.raised).frame(minHeight: 44)
            Stepper(value: $stopAt, in: 90...99) { Text("Stop at \(stopAt) %").font(Dial.text(.subheadline)) }
                .frame(minHeight: 44)
            Text("Then another account takes over, or the room waits for the reset and goes on by itself.")
                .font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
        }
        .cleanCard(padding: 14)
    }

    private func account(_ tool: String, _ name: String, _ windows: [LimitWindow]) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Creature(kind: AgentKind(rawValue: tool) ?? .other, color: Dial.ink).frame(width: 18, height: 14)
            Text(name).font(Dial.text(.subheadline))
            Spacer(minLength: 6)
            Text(windows.isEmpty ? "unknown" : windows.map { "\(Int(max(0, 100 - $0.used)))% \(LimitRows.title($0.name).lowercased())" }.joined(separator: ", "))
                .font(Dial.text(.footnote)).monospacedDigit().multilineTextAlignment(.trailing)
                .foregroundStyle(windows.contains { $0.used >= Double(stopAt) } ? Dial.ink : Clean.dim)
        }
        .accessibilityElement(children: .combine)
        .accessibilityHint("Percent left")
    }

    // MARK: Where

    private func why(_ place: String, _ m: RoomMember) -> String? { RoomCrew.why(place, m, places: places, onGitHub: onGitHub) }

    private func place(_ member: Binding<RoomMember>) -> some View {
        let m = member.wrappedValue
        let now = m.placeMark ?? (icon: "sparkles", name: "Best place")
        return Menu {
            Button("Best place", systemImage: "sparkles") { member.wrappedValue.where = "auto" }
            ForEach(["mac", "windows", "cloud"], id: \.self) { id in
                let mark = RoomMember(id: "", role: "", name: "", harness: "", where: id).placeMark
                let reason = why(id, m)
                Button((mark?.name ?? id) + (reason.map { ", " + $0 } ?? ""), systemImage: mark?.icon ?? "desktopcomputer") {
                    member.wrappedValue.where = id
                }
                .disabled(reason != nil)
            }
        } label: {
            Label(now.name, systemImage: now.icon).font(Dial.text(.footnote)).foregroundStyle(Clean.dim).cleanTarget()
        }
        .accessibilityLabel("\(m.roleName) runs on")
        .accessibilityValue(now.name)
    }

    private var consent: some View {
        VStack(alignment: .leading, spacing: 6) {
            Toggle(isOn: $push) {
                Text("This room may push its own crew/room-… branches to \(repo).").font(Dial.text(.footnote))
            }
            .tint(Dial.raised)
            if members.contains(where: { $0.where == "cloud" }), let note = places.first(where: { $0.place == "cloud" })?.note {
                Text(note).font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
            }
        }
        .cleanCard(padding: 14)
    }

    private var repo: String { RoomCrew.repo(project?.remote) }

    private func loadPlaces() async {
        // A yes was for one repository only.
        push = false
        places = []
        guard let project else { return }
        do { places = try await model.projectOptions(project.id).places }
        catch is CancellationError { return }
        catch { self.error = "Couldn't ask where it can run: \(error.localizedDescription)" }
        repairPlaces()
    }

    /// A chosen place that stopped working goes back to "Best place".
    private func repairPlaces() {
        guard !places.isEmpty else { return }
        for i in members.indices {
            if let chosen = members[i].where, chosen != "auto", why(chosen, members[i]) != nil { members[i].where = "auto" }
        }
    }

    // MARK: Always

    private var always: some View {
        VStack(alignment: .leading, spacing: 4) {
            RoomFlow(spacing: 8) {
                ForEach(rules.always, id: \.self) { r in chip(r, icon: nil) { rules.always.removeAll { $0 == r } } }
                ForEach(rules.skills, id: \.self) { s in chip(s, icon: "wand.and.stars") { rules.skills.removeAll { $0 == s } } }
            }
            TextField("Add a rule", text: $rule)
                .tint(Dial.ink).submitLabel(.done).frame(minHeight: 44)
                .onSubmit(addRule)
        }
    }

    private func chip(_ text: String, icon: String?, remove: @escaping () -> Void) -> some View {
        Button(action: remove) {
            HStack(spacing: 6) {
                if let icon { Image(systemName: icon).font(Dial.text(.caption2)) }
                Text(text).multilineTextAlignment(.leading)
                Image(systemName: "xmark").font(Dial.text(.caption2)).foregroundStyle(Clean.dim)
            }
            .font(Dial.text(.footnote).weight(.medium)).foregroundStyle(Dial.ink)
            .padding(.horizontal, 12).padding(.vertical, 8)
            .background(Dial.ink.opacity(0.09), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel(text)
        .accessibilityHint("Removes it")
    }

    private func addRule() {
        let new = rule.trimmingCharacters(in: .whitespacesAndNewlines)
        if !new.isEmpty, !rules.always.contains(new) { rules.always.append(new) }
        rule = ""
    }

    // MARK: Choosing and starting

    private func prepare() async {
        guard members.isEmpty else { return }
        if clean.projects == nil { await clean.refresh() }
        await model.load(catalog)
        #if DEBUG
        if model.demo {
            goal = "Make every screen of Crew look calm, sharp and alive."
            style = "Show off"
            members = RoomDemo.members.map { m in var m = m; m.state = "idle"; m.doing = nil; m.where = "auto"; return m }
            rules = RoomDemo.rules
            return
        }
        #endif
        let saved = try? await CrewStore.shared.client?.roomSaved()
        if let r = saved?.rules { rules = r }
        if let last = saved?.members.filter({ $0.role != "owner" }), !last.isEmpty {
            members = last
        } else {
            members = RoomCrew.defaults(catalog)
        }
        for i in members.indices where members[i].where == nil { members[i].where = "auto" }
        repairPlaces()
    }

    private func add(_ role: String) {
        guard let like = members.first(where: { $0.role == role }) ?? members.first else { return }
        var new = like
        new.id = "\(role)-\(UUID().uuidString.prefix(6).lowercased())"
        new.role = role
        if like.role != role { new.job = "" }
        members.append(new)
        Task { await choose(new) }
    }

    private func choose(_ m: RoomMember) async {
        focus = false
        let picker = PickerModel(project: project?.name)
        await model.load(picker)
        if picker.loaded {
            picker.select(Pick(harness: m.harness, model: m.model, effort: m.effort))
        }
        choosing = Choosing(id: m.id, picker: picker, from: picker.pick)
    }

    private func chose(_ choice: Choosing) {
        let pick = choice.picker.pick
        guard choice.picker.loaded, pick != choice.from, let i = members.firstIndex(where: { $0.id == choice.id }) else { return }
        members[i].harness = pick.harness
        members[i].model = pick.model
        members[i].effort = pick.effort
        members[i].account = nil
        members[i].name = choice.picker.model?.name.capitalized ?? members[i].name
        repairPlaces()
    }

    private func start() async {
        guard let project, ready else { return }
        addRule()
        focus = false
        busy = true
        error = nil
        defer { busy = false }
        if model.demo { open("demo1"); return }
        guard let client = CrewStore.shared.client else { error = "Not paired with your Mac."; return }
        let title = String(words.split(whereSeparator: \.isNewline).first?.prefix(60) ?? "Room")
        let key = [words, style, project.id, "\(members.hashValue)", "\(rules.hashValue)", "\(push)", "\(stopAt)", "\(useAllAccounts)", "\(allowCodexWorkers)"].joined(separator: "\n")
        if request?.key != key { request = (key, UUID()) }
        do {
            let room = try await client.createRoom(title: title, goal: words, style: style, projectId: project.id,
                                                   members: members, rules: rules, push: push,
                                                   pushRepo: "github.com/\(repo)", stopAt: stopAt,
                                                   useAllAccounts: useAllAccounts, allowCodexWorkers: allowCodexWorkers, requestId: request?.id ?? UUID())
            try? await client.saveRoom(RoomSaved(rules: rules, members: members))
            // If this fails the room shows "Ready" with its own Start button.
            if room.state == .setup { try? await client.control(room: room.id, do: "start") }
            RoomsModel.shared.update(room)
            open(room.id)
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func open(_ id: String) {
        if path.last == RoomRoute.new { path[path.count - 1] = RoomRoute.open(id) } else { path.append(RoomRoute.open(id)) }
    }
}

/// Chips that wrap onto the next line.
struct RoomFlow: Layout {
    var spacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? 320
        return CGSize(width: width, height: arrange(width, subviews).height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, frame) in zip(subviews, arrange(bounds.width, subviews).frames) {
            view.place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY), proposal: ProposedViewSize(frame.size))
        }
    }

    private func arrange(_ width: CGFloat, _ views: Subviews) -> (frames: [CGRect], height: CGFloat) {
        var frames: [CGRect] = [], x: CGFloat = 0, y: CGFloat = 0, line: CGFloat = 0
        for view in views {
            let size = view.sizeThatFits(ProposedViewSize(width: width, height: nil))
            if x > 0, x + size.width > width { x = 0; y += line; line = 0 }
            frames.append(CGRect(origin: CGPoint(x: x, y: y), size: size))
            x += size.width + spacing
            line = max(line, size.height)
        }
        return (frames, y + line)
    }
}
