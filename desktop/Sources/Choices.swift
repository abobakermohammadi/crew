import SwiftUI

/// Everything about who answers, in one small window: tools on the left, their models, effort below.
struct ModelPopup: View {
  @Environment(Desk.self) var d
  let picker: PickerModel
  /// Set where a Codex account can be chosen (an empty chat).
  var account: Binding<String?>? = nil
  var chatAccount: Agent? = nil
  @State private var chatChoice: String? = nil
  @State private var tool = ""
  @State private var search = ""
  @FocusState private var typing: Bool
  var body: some View {
    let shown = picker.harnesses.first { $0.id == (tool.isEmpty ? picker.pick.harness : tool) } ?? picker.harnesses.first
    VStack(spacing: 0) {
      HStack(spacing: 10) {
        Image(systemName: "magnifyingglass").foregroundStyle(Theme.supporting)
        TextField("Search all models and tools…", text: $search).textFieldStyle(.plain).focused($typing)
      }.padding(.horizontal, 14).frame(height: 42)
      Divider()
      HStack(spacing: 0) {
        VStack(spacing: 4) {
          ForEach(picker.harnesses) { h in
            Button { tool = h.id; search = "" } label: {
              Face(kind: AgentKind(rawValue: h.id) ?? .other).frame(width: 22, height: 18).opacity(picker.usable(h) ? 1 : 0.35)
                .frame(width: 36, height: 34).background(Theme.paper.opacity(h.id == shown?.id && search.isEmpty ? 0.13 : 0), in: RoundedRectangle(cornerRadius: 9)).contentShape(Rectangle())
            }.help(h.name + (picker.note(h).map { " · " + $0 } ?? "")).accessibilityLabel(h.name)
          }
          Spacer(minLength: 0)
        }.padding(6)
        Divider()
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 0) {
            Text("Model").foregroundStyle(Theme.supporting).padding(.horizontal, 10).padding(.vertical, 4)
            if search.isEmpty, let shown {
              if let note = picker.note(shown) { Text(note).foregroundStyle(Theme.orange).padding(10).frame(maxWidth: .infinity, alignment: .leading) }
              ForEach(shown.models) { row(shown, $0, icon: false) }
            } else {
              ForEach(picker.harnesses) { h in
                ForEach(h.models.filter { (h.name + " " + $0.name + " " + $0.id).localizedCaseInsensitiveContains(search) }) { row(h, $0, icon: true) }
              }
            }
          }.padding(6)
        }.scrollIndicators(.never)
      }.frame(height: 236)
      if !picker.efforts.isEmpty {
        Divider()
        HStack {
          Text("Thinking effort")
          Spacer()
          Text("Higher effort can take longer.").foregroundStyle(Theme.supporting)
        }.font(.ui(size: 11)).padding(.horizontal, 14).padding(.top, 10)
        EffortSlider(picker: picker).padding(.horizontal, 14).frame(height: 46)
      }
      if ["codex", "claude"].contains(picker.pick.harness), !logins.isEmpty {
        if let account {
          Divider()
          accounts(account).padding(6)
        } else if let agent = chatAccount, agent.where != "pc", agent.where != "cloud", picker.pick.harness == picker.startHarness {
          Divider()
          Text("Account for this chat").font(.ui(size: 11)).foregroundStyle(Theme.supporting).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 14).padding(.top, 8)
          chatAccounts(agent).padding(6)
        }
      }
    }.font(.ui(size: 13)).frame(maxWidth: 380).background(Theme.raised, in: RoundedRectangle(cornerRadius: 16))
      .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(Theme.paper.opacity(0.12))).shadow(color: .black.opacity(0.6), radius: 24, y: 10)
      .onAppear { typing = true }
      .task {
        guard account != nil || chatAccount != nil else { return }
        if d.demo { d.logins = AccountsPage.sample.accounts; return }
        if let found = try? await d.client?.logins() {
          d.logins = found.accounts
          if let agent = chatAccount {
            let saved = found.defaults.byAgent?["\(picker.startHarness ?? picker.pick.harness):\(agent.id)"]
            chatChoice = saved
          }
        }
      }
  }
  private func row(_ h: Harness, _ m: HarnessModel, icon: Bool) -> some View {
    let on = picker.pick.harness == h.id && picker.pick.model == m.id
    return Button {
      picker.select(harness: h.id)
      picker.select(model: m.id)
      tool = h.id
    } label: {
      HStack(spacing: 10) {
        if icon { Face(kind: AgentKind(rawValue: h.id) ?? .other).frame(width: 18, height: 14) }
        Text(m.name).lineLimit(1)
        Spacer(minLength: 0)
        if on { Image(systemName: "checkmark").foregroundStyle(Theme.supporting) }
      }.padding(.horizontal, 10).frame(height: 34).background(Theme.paper.opacity(on ? 0.12 : 0), in: RoundedRectangle(cornerRadius: 8)).contentShape(Rectangle())
    }.disabled(!picker.usable(h)).accessibilityAddTraits(on ? .isSelected : [])
  }
  private var logins: [LoginAccount] { d.logins.filter { $0.tool == picker.pick.harness } }
  private func chatAccounts(_ agent: Agent) -> some View {
    func choose(_ value: String?) {
      chatChoice = value
      let tool = picker.pick.harness
      d.run { c in
        let result = try await c?.logins(LoginChange(what: "default", tool: tool, account: value, chat: agent.id, useAll: value == "auto", clear: value == nil))
        if let result { d.logins = result.accounts }
      }
    }
    return ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        choice("Keep current", "", on: chatChoice == nil) { choose(nil) }
        choice("Automatic", "Switch when limited", on: chatChoice == "auto") { choose("auto") }
        ForEach(logins) { a in choice(a.label, Self.left(a), on: chatChoice == a.id) { choose(a.id) } }
      }
    }.frame(height: min(170, CGFloat(logins.count + 2) * Look.s(28)))
  }
  /// What is left of the fullest window, or when it is back.
  static func left(_ a: LoginAccount) -> String {
    if !a.signedIn { return "signed out" }
    if let back = AccountsPage.backAt(a.resumeAt) { return back }
    return a.windows.map(\.used).max().map { "\(Int(max(0, 100 - $0)))% left" } ?? "not read yet"
  }
  /// All of them in sight: no menu to open.
  private func accounts(_ chosen: Binding<String?>) -> some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        choice("Automatic", "", on: chosen.wrappedValue == nil) { chosen.wrappedValue = nil }
        ForEach(logins) { a in choice(a.label, Self.left(a), on: chosen.wrappedValue == a.id) { chosen.wrappedValue = a.id } }
      }
    }.frame(height: min(150, CGFloat(logins.count + 1) * Look.s(28)))
  }
  private func choice(_ name: String, _ detail: String, on: Bool, _ pick: @escaping () -> Void) -> some View {
    Button(action: pick) {
      HStack(spacing: 8) {
        Image(systemName: "checkmark").opacity(on ? 1 : 0)
        Text(name).lineLimit(1)
        Spacer(minLength: 8)
        Text(detail).foregroundStyle(Theme.supporting)
      }.font(.ui(size: 12)).padding(.horizontal, 8).frame(height: Look.s(28)).contentShape(Rectangle())
    }.accessibilityAddTraits(on ? .isSelected : [])
  }
}

/// One slim line: the level's name and a track with a stop per level the model really has.
struct EffortSlider: View {
  let picker: PickerModel
  /// Where the finger is. The knob follows it and settles on a stop only when let go.
  @State private var drag: CGFloat?
  @State private var grab: CGFloat?
  @Environment(\.accessibilityReduceMotion) private var still
  var body: some View {
    // Some models have no levels (Antigravity's Orchestrator). When one is picked, SwiftUI can ask this view
    // once more before its parent takes it away, so it must cope with none itself.
    let levels = picker.efforts
    if !levels.isEmpty { track(levels) }
  }
  private func track(_ levels: [String]) -> some View {
    let index = levels.firstIndex(of: picker.pick.effort ?? "") ?? 0
    return HStack(spacing: 14) {
      Text(levels[index].capitalized).fontWeight(.medium).frame(width: 62, alignment: .leading)
      GeometryReader { geo in
        let step = max(1, geo.size.width - 24) / CGFloat(max(1, levels.count - 1)), x = drag ?? CGFloat(index) * step
        ZStack(alignment: .leading) {
          Capsule().fill(Theme.paper.opacity(0.14)).frame(height: 22)
          Capsule().fill(Theme.orange).frame(width: x + 24, height: 22)
          ForEach(levels.indices, id: \.self) { i in Circle().fill(Theme.paper.opacity(0.5)).frame(width: 3.5, height: 3.5).offset(x: 10.25 + CGFloat(i) * step) }
          Circle().fill(.white).frame(width: 24, height: 24).offset(x: x)
        }.frame(height: 32).contentShape(Rectangle()).gesture(DragGesture(minimumDistance: 0).onChanged { g in
          let delta = g.startLocation.x - (x + 12)
          let offset = grab ?? (abs(delta) <= 12 ? delta : 0)
          if grab == nil { grab = offset }
          let at = max(0, min(geo.size.width - 24, g.location.x - offset - 12))
          drag = at
          choose(levels[min(levels.count - 1, max(0, Int((at / step).rounded())))])
        }.onEnded { _ in grab = nil; withAnimation(still ? nil : .snap) { drag = nil } })
      }.frame(height: 32).accessibilityElement(children: .ignore).accessibilityLabel("Thinking effort").accessibilityHint("Higher effort can take longer.").accessibilityValue(levels[index])
        .accessibilityAdjustableAction { choose(levels[min(levels.count - 1, max(0, index + ($0 == .increment ? 1 : -1)))]) }
      if let value = picker.model?.effort, levels.contains(value) {
        Button { choose(value) } label: { FootIcon("arrow.counterclockwise") }
          .disabled(picker.pick.effort == value).help("Reset to " + value).accessibilityLabel("Reset to " + value)
      }
    }
  }
  private func choose(_ value: String) {
    guard value != picker.pick.effort else { return }
    picker.select(effort: value)
    NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now)
  }
}
