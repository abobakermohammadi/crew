import SwiftUI

@MainActor struct Setup: View {
  @Environment(Desk.self) var d
  var agent: Agent?
  var project: CrewProject?
  @State var picker: PickerModel
  @State var task = ""
  @State var mode: String?
  @State var showModes = false
  @State var places = [PlaceOption]()
  @State var place = ""
  @State var ready = false
  @State var failure = ""
  @State var offer: AccountOffer?
  @State var request = UUID()
  init(agent: Agent? = nil, project: CrewProject? = nil, demo: Bool, draft: String = "") {
    _task = State(initialValue: draft)
    self.agent = agent
    self.project = project
    let p = PickerModel(agent: agent, project: project?.name)
    if demo {
      p.use(Desk.tools)
      _ready = State(initialValue: true)
      _place = State(initialValue: "mac")
      _places = State(initialValue: [PlaceOption(place: "mac", ok: true, why: nil, agents: nil)])
    }
    _picker = State(initialValue: p)
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 18) {
      Heading(project.map { "New chat · " + $0.name } ?? "Chat settings")
      if project != nil {
        ForEach(places) { option in
          Button {
            ready = false
            place = option.place
          } label: {
            Label(
              option.place.capitalized + (option.why.map { " · " + $0 } ?? ""),
              systemImage: place == option.place ? "checkmark.circle.fill" : "circle")
          }.disabled(!option.ok || place == option.place)
        }
      }
      if !failure.isEmpty { Text(failure).foregroundStyle(Theme.orange) }
      if ready {
        ModelPopup(picker: picker)
        if project != nil {
          TextField("What should Crew work on?", text: $task, axis: .vertical).textFieldStyle(
            .plain
          ).lineLimit(3...6).padding().card().onChange(of: task) { request = UUID() }
        } else {
          Text(
            picker.handsOff
              ? "The new tool starts a chat with a summary of this one."
              : "Applies from your next message in this chat."
          ).foregroundStyle(Theme.dim)
        }
        if let offer {
          Text(offer.error).foregroundStyle(Theme.orange)
          Button(offer.better.title) { d.ask("Use this account with Orca’s own permissions? Orca may allow full access.") { apply(account: offer.better.id) } }.chip()
        } else {
          Button(
            project != nil ? "Review and start" : picker.handsOff ? "Review switch" : "Apply changes"
          ) {
            if let project {
              let note = places.first { $0.place == place }?.note ?? ""
              d.ask("Start in \(project.name) on \(place)?\n\(picker.line)\n\(picker.harness?.modes?.first { $0.id == mode }?.name ?? "Tool permissions")\n\(task)\n\(note)") {
                apply()
              }
            } else if picker.handsOff {
              d.ask("Start a new chat with \(picker.line)?") { apply() }
            } else {
              apply()
            }
          }.chip().disabled(
            (picker.harness.map { !picker.usable($0) } ?? true)
              || (project == nil
                ? !picker.changed : task.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
          )
        }
      } else if failure.isEmpty {
        Text("Loading available tools…")
      }
    }.disabled(d.busy).onChange(of: picker.pick) { request = UUID() }.onChange(of: place) {
      request = UUID()
    }
    .onChange(of: mode) { request = UUID() }
    .onChange(of: picker.pick.harness) { mode = nil; showModes = false }
    .onChange(of: place) { mode = nil; showModes = false }
    .onChange(of: request) { offer = nil }
    .task {
      guard let project, let c = d.client else { return }
      do {
        let options = try await c.projectOptions(id: project.id)
        places = options.places
        let available = places.filter(\.ok)
        place =
          available.first { $0.place == options.last?.place }?.place ?? available.first?.place
          ?? ""
        if place.isEmpty { failure = "No available machines." }
      } catch { failure = error.localizedDescription }
    }
    .task(id: place) {
      guard let c = d.client, project == nil || !place.isEmpty else { return }
      ready = false
      failure = ""
      do {
        let list = try await c.harnesses(place: project == nil ? nil : place)
        try Task.checkCancellation()
        let allowed = places.first { $0.place == place }?.agents
        picker.use(list.filter { allowed?.contains($0.id) ?? true })
        ready = true
        if picker.harnesses.isEmpty { failure = "No tools available." }
      } catch { if !Task.isCancelled { failure = error.localizedDescription } }
    }
  }
  func apply(account: String? = nil) {
    let pick = picker.pick
    d.run { c in
      if let c {
        if let project {
          let job: String
          do {
            job = try await c.startSession(project:project.id,place:place,pick:pick,task:task,
              confirmCloud:place == "cloud",requestId:request,mode:account == nil ? mode : nil,account:account)
          } catch let problem as CrewError {
            guard problem.code == "account_out", let better = problem.better else { throw problem }
            offer = AccountOffer(error:problem.message,code:"account_out",better:.init(id:better.id,label:better.label,left:better.left))
            return
          }
          picker.remember()
          try await d.follow(c, job)
        } else {
          let change = try await picker.apply(client: c)
          if let job = change.job {
            try await d.follow(c, job)
          } else if let id = change.agentId {
            d.open(id)
          }
        }
      } else if let h = picker.harness {
        var a = agent ?? d.state.agents[0]
        a.harness = h.id
        a.tool = h.name
        a.kind = AgentKind(rawValue: h.id) ?? .other
        a.model = pick.model
        a.effort = pick.effort
        if project != nil || picker.handsOff {
          a.id = UUID().uuidString
          a.project = project?.name ?? a.project
          a.title = project == nil ? a.title : String(task.prefix(45))
          a.doing = "Demo chat"
          a.canStop = false
          a.state = .idle
          a.approvalId = nil
          d.state.agents.append(a)
          d.chats[a.id] = Chat(
            agent: a.id,
            messages: project == nil ? [] : [ChatMessage(id: "1", role: .you, text: task)])
          d.open(a.id)
        } else if let i = d.state.agents.firstIndex(where: { $0.id == a.id }) {
          d.state.agents[i] = a
        }
      }
      d.panel = nil
    }
  }
}
