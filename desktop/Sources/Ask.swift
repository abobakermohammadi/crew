import SwiftUI

/// The rules of a waiting request, apart from how it is drawn.
enum Ask {
  static let lines = 6

  /// Too long to stand there whole: it is opened before it can be allowed.
  static func isLong(_ text: String) -> Bool { text.count > 400 || text.split(separator: "\n", omittingEmptySubsequences: false).count > lines }

  static func mayAllow(truncated: Bool) -> Bool { !truncated }

  static func endVisible(_ bottom: CGFloat, height: CGFloat) -> Bool {
    height > 0 && bottom > 0 && bottom <= height + 1
  }

  /// One answer per question, or nil while any is still open. `own` holds only the words of an opened "Something else".
  static func answers(_ questions: [Question], picks: [Int: Set<String>], own: [Int: String]) -> [String: String]? {
    var all = [String: String]()
    for (i, q) in questions.enumerated() {
      var chosen = q.options.map(\.label).filter { picks[i]?.contains($0) == true }
      let words = own[i]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      if !words.isEmpty { chosen.append(words) }
      if chosen.isEmpty { return nil }
      all[q.question] = chosen.joined(separator: ", ")
    }
    return all
  }

  /// The mode to go on in after a plan. Never wider than before; bypass is chosen again by hand.
  static func modeAfterPlan(_ before: String?) -> String {
    switch before {
    case nil, "plan": "ask"
    case "full": "edits"
    case let mode?: mode
    }
  }

  /// The plan without its first heading, which is the card's title already. Nothing else is left out.
  static func planBody(_ plan: String) -> String {
    let lines = plan.trimmingCharacters(in: .newlines).components(separatedBy: "\n")
    guard let first = lines.first, first.hasPrefix("#"), lines.count > 1 else { return plan }
    return lines.dropFirst().joined(separator: "\n").trimmingCharacters(in: .newlines)
  }
  /// The plan's own heading, if it has one.
  static func planTitle(_ plan: String) -> String {
    plan.split(separator: "\n").first { $0.hasPrefix("#") }.map { $0.drop { $0 == "#" }.trimmingCharacters(in: .whitespaces) } ?? "The plan"
  }
}

/// Bind the end of the scrollable text to this request, including on macOS 14.
struct RequestScroll<Content: View>: View {
  let id: String
  @Binding var seen: String?
  @ViewBuilder let content: () -> Content
  @Namespace private var viewport

  var body: some View {
    GeometryReader { bounds in
      let height = bounds.size.height
      ScrollView {
        content().background {
          GeometryReader { frame in
            let bottom = frame.frame(in: .named(viewport)).maxY
            Color.clear.onChange(of: Ask.endVisible(bottom, height: height), initial: true) { _, end in
              if end { seen = id }
            }
          }
        }
      }.coordinateSpace(name: viewport)
    }.id(id)
  }
}

extension Desk {
  /// A question in this chat waits for a number.
  func questionWaits(_ chat: String) -> Bool {
    let agent = state.agents.first { $0.id == chat }
    return shelf.visible(state.approvals).contains { ($0.agentId == chat || $0.id == agent?.approvalId) && !($0.questions ?? []).isEmpty }
  }

  /// Remembers what "Build it" goes back to.
  func startPlanning(_ a: Agent) {
    let before = modes[a.id] ?? a.mode ?? "ask"
    guard before != "plan" else { return }
    keys.planFrom[a.id] = before
    store?.set(keys.planFrom, forKey: "planFrom")
  }

  func answer(_ request: Approval, allow: Bool, answers: [String: String]? = nil) {
    guard state.approvals.contains(request), !shelf.visible([request]).isEmpty else { return }
    run { [self] c in
      try await c?.answer(approval: request.id, allow: allow, answers: answers)
      state.approvals.removeAll { $0.id == request.id }
      if demo, let i = state.agents.firstIndex(where: { $0.id == request.agentId }) {
        state.agents[i].state = .idle
        state.agents[i].approvalId = nil
      }
      // Built: the next message must not start in plan mode again.
      if allow, request.plan == true, let id = request.agentId, (modes[id] ?? state.agents.first { $0.id == id }?.mode) == "plan" {
        let before = (store?.dictionary(forKey: "planFrom") as? [String: String])?[id] ?? keys.planFrom[id]
        let mode = Ask.modeAfterPlan(before)
        try await c?.setMode(agent: id, mode: mode, confirmFull: false)
        modes[id] = mode
      }
    }
  }
}

/// A request, a question or a plan. One click allows, and only with the whole text on screen.
struct Request: View {
  @Environment(Desk.self) var d
  let a: Approval
  /// The number keys answer this card.
  private let digits: Bool
  @State private var full: Bool
  @State private var seen: String?
  @State private var picks = [Int: Set<String>]()
  @State private var own = [Int: String]()
  @State private var at = 0
  @State private var appeared = Date()
  @State private var monitor: Any?
  @FocusState private var writing: Bool
  init(a: Approval, full: Bool = false, digits: Bool = false) {
    self.a = a
    self.digits = digits
    _full = State(initialValue: full)
  }

  private var qs: [Question] { a.questions ?? [] }
  private var plan: Bool { a.plan == true }
  private var long: Bool { Ask.isLong(a.detail) || a.truncated }
  private var unread: Bool { long && !full }
  /// Nothing is ever allowed that cannot be read to its end.
  private var cut: Bool { !Ask.mayAllow(truncated: a.truncated) }

  var body: some View {
    let answers = Ask.answers(qs, picks: picks, own: own)
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Image(systemName: plan ? "list.bullet.clipboard" : qs.isEmpty ? "lock" : "questionmark.circle").foregroundStyle(Theme.orange)
        if let id = a.agentId, let agent = d.state.agents.first(where: { $0.id == id }) {
          Button(agent.tool + "  ·  " + a.project) { d.open(id) }.lineLimit(1)
        } else {
          Text(a.project).lineLimit(1)
        }
      }.font(.ui(size: 14)).foregroundStyle(Theme.supporting)
      Text(plan ? Ask.planTitle(a.detail) : a.title).fontWeight(.semibold)
      if let note = a.note { Text(note).foregroundStyle(Theme.supporting).font(.ui(size: 15)) }
      if !a.detail.isEmpty { words }
      if a.truncated { Text("Too long to show whole, so it cannot be allowed here. Decline it and ask for smaller steps.").foregroundStyle(Theme.orange) }
      if !qs.isEmpty { question }
      if long && full && !cut && seen != a.id { Text("Scroll to the end to allow.").font(.caption) }
      HStack(spacing: 6) {
        Button("Not now") { d.shelf.putAside(a.id) }.chip()
        Spacer(minLength: 0)
        Button(plan ? "Change it" : "Decline") {
          d.answer(a, allow: false)
          if plan { d.focusField += 1 }
        }.chip()
        Button(unread ? "Show all" : !qs.isEmpty ? "Answer" : plan ? "Build it" : "Allow") {
          if unread { full = true; appeared = Date() }
          // A card that has only just slid under the pointer is not allowed by the same click.
          else if !cut, Date().timeIntervalSince(appeared) > 0.4 { d.answer(a, allow: true, answers: qs.isEmpty ? nil : answers) }
        }.foregroundStyle(Theme.onPaper).chip().background(Theme.paper, in: Capsule()).disabled(!unread && (cut || (!qs.isEmpty && answers == nil) || (long && seen != a.id)))
      }
    }.padding(20).card(24).disabled(d.busy)
      .onAppear { appeared = Date(); listen() }
      .onDisappear { if let monitor { NSEvent.removeMonitor(monitor) }; monitor = nil }
  }

  @ViewBuilder private var words: some View {
    let text = Text(plan ? Ask.planBody(a.detail) : a.detail).textSelection(.enabled).font(.ui(size: 14, design: plan ? .default : .monospaced))
      .frame(maxWidth: .infinity, alignment: .leading)
    if !long {
      text.fixedSize(horizontal: false, vertical: true)
    } else if full {
      RequestScroll(id: a.id, seen: $seen) { text.fixedSize(horizontal: false, vertical: true) }.frame(height: 280)
      Button("Show less") { full = false }.font(.ui(size: 13)).foregroundStyle(Theme.supporting)
    } else {
      text.lineLimit(Ask.lines)
      Button(a.truncated ? "Show what there is ›" : "Show all ›") { full = true; appeared = Date() }
        .font(.ui(size: 13)).foregroundStyle(Theme.supporting)
    }
  }

  @ViewBuilder private var question: some View {
    let i = min(at, qs.count - 1)
    let q = qs[i]
    HStack(alignment: .firstTextBaseline) {
      Text(q.question).fixedSize(horizontal: false, vertical: true)
      Spacer(minLength: 8)
      if qs.count > 1 {
        Button("‹") { at = max(i - 1, 0) }.disabled(i == 0).accessibilityLabel("Question before")
        Text("\(i + 1) of \(qs.count)").font(.ui(size: 12)).foregroundStyle(Theme.supporting)
        Button("›") { at = min(i + 1, qs.count - 1) }.disabled(i == qs.count - 1).accessibilityLabel("Next question")
      }
    }
    ForEach(Array(q.options.enumerated()), id: \.offset) { n, o in
      row(n + 1, o.label + (o.description.map { " · " + $0 } ?? ""), on: picks[i]?.contains(o.label) == true) { choose(n + 1) }
    }
    row(q.options.count + 1, "Something else…", on: own[i] != nil) { choose(q.options.count + 1) }
    if own[i] != nil {
      TextField("Your own words", text: Binding(get: { own[i] ?? "" }, set: { own[i] = $0 }), axis: .vertical)
        .textFieldStyle(.plain).lineLimit(1...4).focused($writing).padding(10)
        .background(Theme.paper.opacity(0.06), in: RoundedRectangle(cornerRadius: 10))
    }
  }

  private func row(_ number: Int, _ title: String, on: Bool, _ go: @escaping () -> Void) -> some View {
    Button(action: go) {
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        Text("\(number)").font(.ui(size: 11, design: .monospaced)).foregroundStyle(Theme.dim)
        Image(systemName: on ? "checkmark.circle.fill" : "circle")
        Text(title).multilineTextAlignment(.leading)
      }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
    }.accessibilityAddTraits(on ? .isSelected : [])
  }

  private func choose(_ number: Int) {
    let i = min(at, qs.count - 1)
    guard i >= 0, number >= 1 else { return }
    let q = qs[i]
    if number == q.options.count + 1 {
      if own[i] != nil { own[i] = nil; return }
      own[i] = ""
      if !q.multiSelect { picks[i] = nil }
      DispatchQueue.main.async { writing = true }
    } else if number <= q.options.count {
      let label = q.options[number - 1].label
      if q.multiSelect {
        if picks[i]?.contains(label) == true { picks[i]?.remove(label) } else { picks[i, default: []].insert(label) }
      } else {
        picks[i] = [label]
        own[i] = nil
        at = min(i + 1, qs.count - 1)
      }
    }
  }

  private func listen() {
    guard digits, !qs.isEmpty, monitor == nil else { return }
    monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
      MainActor.assumeIsolated { take(event) } ? nil : event
    }
  }

  private func take(_ event: NSEvent) -> Bool {
    guard !writing, d.panel == nil, d.settings == nil, d.pictures == nil, d.pending == nil,
      let window = event.window, window === NSApp.mainWindow,
      event.modifierFlags.isDisjoint(with: [.command, .control, .option]),
      let number = event.characters.flatMap(Int.init), (1...9).contains(number)
    else { return false }
    // A field with words in it keeps its digits.
    if let editor = window.firstResponder as? NSTextView { if !editor.string.isEmpty { return false } }
    else if window.firstResponder is NSTextInputClient { return false }
    choose(number)
    return true
  }
}
