import SwiftUI

/// One calm page: the goal, how it should look, where, who does what, what always holds. Then Start.
struct RoomSetupPage: View {
  @Environment(Desk.self) var d
  @State private var goal = ""
  @State private var look = "Cool"
  @State private var projectID: String?
  @State private var members: [RoomMember] = []
  @State private var rules = RoomRules()
  @State private var rule = ""
  @State private var places: [PlaceOption] = []
  @State private var push = false
  @State private var stopAt = 95
  @State private var catalog = PickerModel()
  @State private var busy = false
  @State private var why = ""
  /// The same request keeps its id across retries.
  @State private var request: (key: String, id: UUID)?

  private var project: CrewProject? { d.projects.first { $0.id == projectID } ?? d.projects.max { ($0.at ?? 0) < ($1.at ?? 0) } }
  private var words: String { goal.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var onGitHub: Bool { RoomCrew.onGitHub(project?.remote) }
  private var blocked: String? {
    members.contains { $0.where == "windows" || $0.where == "cloud" } && !push ? "Turn on the push switch, so Windows and the cloud can hand work back." : nil
  }
  private var ready: Bool { !words.isEmpty && project != nil && members.contains { $0.role == "lead" } && !busy && blocked == nil }

  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 24) {
        section("Goal") {
          TextField("What should get better until you say done?", text: $goal, axis: .vertical).lineLimit(2...6)
            .textFieldStyle(.plain).padding(14).card(16).accessibilityLabel("Goal")
        }
        HStack(alignment: .top, spacing: 24) {
          section("Look") {
            HStack(spacing: 4) {
              ForEach(["Clean", "Cool", "Show off"], id: \.self) { name in
                Button { look = name } label: {
                  Text(name).font(.ui(size: 12.5, weight: look == name ? .medium : .regular))
                    .foregroundStyle(look == name ? Theme.paper : Theme.dim).padding(.horizontal, 14).frame(height: 28)
                    .background(Theme.paper.opacity(look == name ? 0.12 : 0), in: Capsule()).contentShape(Capsule())
                }.accessibilityAddTraits(look == name ? .isSelected : [])
              }
            }.padding(3).background(Theme.paper.opacity(0.05), in: Capsule())
          }
          section("Project") {
            Menu {
              ForEach(d.projects) { p in Button(p.name) { projectID = p.id } }
            } label: {
              FootLabel(icon: "folder", text: project?.name ?? "No project", bright: true)
            }.foot().frame(height: 34)
          }
        }
        section("Crew") { crew }
        section("Always") { always }
        section("Accounts") { accounts }
        if onGitHub {
          Toggle(isOn: $push) { Text("This room may push its own crew/room-… branches to \(RoomCrew.repo(project?.remote)).") }
            .toggleStyle(.switch).tint(Theme.orange)
          if members.contains(where: { $0.where == "cloud" }), let note = places.first(where: { $0.place == "cloud" })?.note {
            Text(note).font(.ui(size: 12)).foregroundStyle(Theme.dim)
          }
        }
        if let blocked { Text(blocked).font(.ui(size: 12.5)).foregroundStyle(Theme.orange) }
        if !why.isEmpty { Text(why).font(.ui(size: 12.5)).foregroundStyle(Theme.orange) }
        Button { Task { await start() } } label: {
          Text(busy ? "Starting…" : "Start").font(.ui(size: 14, weight: .semibold)).foregroundStyle(Theme.onPaper)
            .padding(.horizontal, 30).frame(height: 36).background(ready ? Theme.orange : Theme.dim, in: Capsule())
        }.disabled(!ready).keyboardShortcut(.return, modifiers: .command)
      }.frame(maxWidth: 680, alignment: .leading).padding(.horizontal, 24).padding(.vertical, 28).frame(maxWidth: .infinity)
    }.scrollIndicators(.never)
    .onAppear {
      d.roomsReady()
      // Samples are filled in at once, so a picture of the page has them.
      if d.demo && members.isEmpty {
        catalog.use(Desk.tools)
        goal = "Make every screen of Crew look calm, sharp and alive."
        look = "Show off"
        // Versioned names, the way the tools really report them.
        let versions = ["opus": "claude-opus-5-6", "sonnet": "claude-sonnet-5-6", "haiku": "claude-haiku-5-5", "astra": "gpt-6.3-astra", "terra": "gpt-6.3-terra"]
        members = RoomDemo.members.map { m in var m = m; m.state = "idle"; m.doing = nil; m.where = "auto"; m.model = versions[m.id] ?? m.model; return m }
        rules = RoomDemo.rules
      }
    }
    .task { await prepare() }
    .task(id: project?.id) { await loadPlaces() }
  }

  private func section(_ title: String, @ViewBuilder content: () -> some View) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(title).font(.ui(size: 11.5)).foregroundStyle(Theme.dim).accessibilityAddTraits(.isHeader)
      content()
    }
  }

  private func harness(_ id: String) -> Harness? { catalog.harnesses.first { $0.id == id } }

  private var crew: some View {
    VStack(alignment: .leading, spacing: 0) {
      if members.isEmpty { Text(catalog.failure ?? "Asking who is free…").foregroundStyle(Theme.dim).padding(12) }
      ForEach($members) { $m in
        VStack(alignment: .leading, spacing: 6) {
          HStack(spacing: 10) {
            Face(kind: m.kind).frame(width: 24, height: 20)
            Text(m.roleName).fontWeight(.semibold).frame(width: 62, alignment: .leading)
            HStack(spacing: 4) {
              Menu {
                ForEach(catalog.harnesses) { h in
                  Button(h.name + (h.ready ? "" : " · " + (h.why ?? "not ready"))) { choose($m, h, h.models.first) }.disabled(!h.ready || h.models.isEmpty)
                }
              } label: { cell(harness(m.harness)?.name ?? m.harness) }.foot().accessibilityLabel("\(m.roleName) tool")
              Text("·").foregroundStyle(Theme.dim)
              Menu {
                ForEach(harness(m.harness)?.models ?? []) { model in
                  Button(model.name) { if let h = harness(m.harness) { choose($m, h, model) } }
                }
              } label: { cell(modelName(m)) }.foot().accessibilityLabel("\(m.roleName) model")
            }.frame(width: 230, alignment: .leading)
            place($m).frame(width: 120, alignment: .leading)
            if m.harness == "codex" && !d.accountList.accounts.isEmpty { account($m) }
            Spacer(minLength: 0)
            if m.role != "lead" {
              Button { members.removeAll { $0.id == m.id } } label: { Image(systemName: "xmark").font(.ui(size: 10)).foregroundStyle(Theme.dim).padding(6).contentShape(Rectangle()) }
                .help("Remove").accessibilityLabel("Remove \(m.roleName) \(m.name)")
            }
          }.font(.ui(size: 13)).frame(height: 24)
          TextField("Their job, in one line", text: $m.job).textFieldStyle(.plain).font(.ui(size: 12.5)).foregroundStyle(Theme.dim).padding(.leading, 34)
            .accessibilityLabel("\(m.roleName) job")
        }.padding(12)
        if m.id != members.last?.id { Rectangle().fill(Theme.paper.opacity(0.07)).frame(height: 1).padding(.leading, 48) }
      }
      if !members.isEmpty {
        Menu("Add someone") {
          Button("Advisor") { add("advisor") }
          Button("Scout") { add("scout") }.disabled(members.contains { $0.role == "scout" })
          Button("Worker") { add("worker") }
        }.fixedSize().padding(12)
      }
    }.card(16)
  }

  private func cell(_ text: String) -> some View { Text(text).lineLimit(1).contentShape(Rectangle()) }
  private func modelName(_ m: RoomMember) -> String {
    Self.pretty(harness(m.harness)?.models.first { $0.id == m.model }?.name ?? m.model)
  }
  static func pretty(_ model: String?) -> String {
    guard let nice = Desk.nice(model) else { return "Model" }
    return nice == nice.lowercased() && !nice.contains("-") ? nice.capitalized : nice
  }

  private func choose(_ m: Binding<RoomMember>, _ h: Harness, _ model: HarnessModel?) {
    guard let model else { return }
    if m.wrappedValue.harness != h.id { m.wrappedValue.account = nil }
    m.wrappedValue.harness = h.id
    m.wrappedValue.model = model.id
    m.wrappedValue.effort = model.effort
    m.wrappedValue.name = model.name.capitalized
    repairPlaces()
  }

  private func place(_ m: Binding<RoomMember>) -> some View {
    let now = m.wrappedValue.placeMark ?? (icon: "sparkles", name: "Best place")
    return Menu {
      Button("Best place") { m.wrappedValue.where = "auto" }
      ForEach(["mac", "windows", "cloud"], id: \.self) { id in
        let reason = RoomCrew.why(id, m.wrappedValue, places: places, onGitHub: onGitHub)
        let name = RoomMember(id: "", role: "", name: "", harness: "", where: id).placeMark?.name ?? id
        Button(name + (reason.map { " · " + $0 } ?? "")) { m.wrappedValue.where = id }.disabled(reason != nil)
      }
    } label: {
      HStack(spacing: 5) { Image(systemName: now.icon).font(.ui(size: 11)).frame(width: 15); Text(now.name).lineLimit(1) }.contentShape(Rectangle())
    }.foot().accessibilityLabel("Runs on").accessibilityValue(now.name)
  }

  private func account(_ m: Binding<RoomMember>) -> some View {
    let chosen = d.accountList.accounts.first { $0.id == m.wrappedValue.account }
    return Menu {
      Button("Any account") { m.wrappedValue.account = nil }
      ForEach(d.accountList.accounts) { a in Button(a.label) { m.wrappedValue.account = a.id } }
    } label: { cell(chosen?.label ?? "Any account") }.foot().accessibilityLabel("Account")
  }

  private var always: some View {
    VStack(alignment: .leading, spacing: 8) {
      Flow(spacing: 8) {
        ForEach(rules.always, id: \.self) { r in ruleChip(r, "checkmark") { rules.always.removeAll { $0 == r } } }
        ForEach(rules.skills, id: \.self) { s in ruleChip(s, "wand.and.stars") { rules.skills.removeAll { $0 == s } } }
      }
      TextField("Add a rule", text: $rule).textFieldStyle(.plain).padding(.horizontal, 14).frame(height: 34).card(17).onSubmit(addRule)
    }
  }

  private func ruleChip(_ text: String, _ icon: String, remove: @escaping () -> Void) -> some View {
    Button(action: remove) {
      HStack(spacing: 6) {
        Image(systemName: icon).font(.ui(size: 10))
        Text(text).lineLimit(1)
        Image(systemName: "xmark").font(.ui(size: 9)).foregroundStyle(Theme.dim)
      }.chip().fixedSize()
    }.help("Remove this rule").accessibilityLabel(text).accessibilityHint("Removes it")
  }

  private func addRule() {
    let new = rule.trimmingCharacters(in: .whitespacesAndNewlines)
    if !new.isEmpty, !rules.always.contains(new) { rules.always.append(new) }
    rule = ""
  }

  private var accounts: some View {
    VStack(alignment: .leading, spacing: 7) {
      ForEach(Array(d.accountList.accounts.enumerated()), id: \.element.id) { i, a in line("Codex \(i + 1) · \(a.label)", a.windows) }
      ForEach(d.limits.filter { !$0.windows.isEmpty && (d.accountList.accounts.isEmpty || $0.id.lowercased() != "codex") }) { line($0.id.capitalized, $0.windows) }
      if d.limits.isEmpty && d.accountList.accounts.isEmpty { Text("No readings yet.").foregroundStyle(Theme.dim) }
      Stepper("Stop at \(stopAt) %", value: $stopAt, in: 90...99).fixedSize()
      Text("Then another account takes over, or the room waits for the reset and goes on by itself.").font(.ui(size: 11.5)).foregroundStyle(Theme.dim)
    }.padding(12).frame(maxWidth: .infinity, alignment: .leading).card(16)
  }

  private func line(_ name: String, _ windows: [LimitWindow]) -> some View {
    HStack {
      Text(name).lineLimit(1)
      Spacer()
      Text(windows.isEmpty ? "unknown" : windows.map { "\(Int(max(0, 100 - $0.used)))% left (\($0.name))" }.joined(separator: " · "))
        .monospacedDigit().foregroundStyle(windows.contains { $0.used >= Double(stopAt) } ? Theme.orange : Theme.dim)
    }.font(.ui(size: 12.5)).accessibilityElement(children: .combine)
  }

  private func add(_ role: String) {
    guard var new = members.first(where: { $0.role == role }) ?? members.first else { return }
    if new.role != role { new.job = "" }
    new.id = RoomCrew.newID(role)
    new.role = role
    members.append(new)
  }

  private func prepare() async {
    guard !d.demo else { return }
    await catalog.load(client: d.client)
    guard members.isEmpty else { return }
    let saved = try? await d.client?.roomSaved()
    if let r = saved?.rules { rules = r }
    let last = saved?.members.filter { $0.role != "owner" } ?? []
    members = last.isEmpty ? RoomCrew.defaults(catalog) : last
    for i in members.indices where members[i].where == nil { members[i].where = "auto" }
    repairPlaces()
  }

  private func loadPlaces() async {
    // A yes was for one repository only.
    push = false
    places = []
    guard let project else { return }
    if d.demo { places = [.init(place: "mac", ok: true, why: nil, agents: nil), .init(place: "cloud", ok: true, why: nil, agents: ["claude", "codex"])] }
    else { places = (try? await d.client?.projectOptions(id: project.id).places) ?? [] }
    repairPlaces()
  }

  private func repairPlaces() {
    guard !places.isEmpty else { return }
    for i in members.indices {
      if let chosen = members[i].where, chosen != "auto", RoomCrew.why(chosen, members[i], places: places, onGitHub: onGitHub) != nil {
        members[i].where = "auto"
      }
    }
  }

  private func start() async {
    guard let project, ready else { return }
    addRule()
    busy = true
    why = ""
    defer { busy = false }
    if d.demo { replace("demo1"); return }
    guard let client = d.client else { why = "Not connected."; return }
    let title = String(words.split(whereSeparator: \.isNewline).first?.prefix(60) ?? "Room")
    let key = [words, look, project.id, "\(members.hashValue)", "\(rules.hashValue)", "\(push)", "\(stopAt)"].joined(separator: "\n")
    if request?.key != key { request = (key, UUID()) }
    do {
      let room = try await client.createRoom(title: title, goal: words, style: look, projectId: project.id, members: members, rules: rules,
                                             push: push, pushRepo: "github.com/\(RoomCrew.repo(project.remote))", stopAt: stopAt,
                                             requestId: request?.id ?? UUID())
      try? await client.saveRoom(RoomSaved(rules: rules, members: members))
      // If this fails the room shows "Ready" with its own Start button.
      if room.state == .setup { try? await client.control(room: room.id, do: "start") }
      RoomsModel.shared.update(room)
      replace(room.id)
    } catch {
      why = error.localizedDescription
    }
  }

  /// The setup page gives its place on the route to the room.
  private func replace(_ id: String) {
    if d.roomRoute == "new" { d.route.removeLast() }
    d.openRoom(id)
  }
}

/// Left to right, then the next line. No columns, so no holes between short and long.
private struct Flow: Layout {
  var spacing: CGFloat
  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let width = proposal.width ?? 600
    let places = place(subviews, width)
    return CGSize(width: width, height: places.map(\.maxY).max() ?? 0)
  }
  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    for (view, at) in zip(subviews, place(subviews, bounds.width)) {
      view.place(at: CGPoint(x: bounds.minX + at.minX, y: bounds.minY + at.minY), proposal: ProposedViewSize(at.size))
    }
  }
  private func place(_ subviews: Subviews, _ width: CGFloat) -> [CGRect] {
    var x: CGFloat = 0, y: CGFloat = 0, line: CGFloat = 0
    return subviews.map { view in
      let size = view.sizeThatFits(.unspecified)
      if x > 0 && x + size.width > width { x = 0; y += line + spacing; line = 0 }
      defer { x += size.width + spacing; line = max(line, size.height) }
      return CGRect(origin: CGPoint(x: x, y: y), size: size)
    }
  }
}
