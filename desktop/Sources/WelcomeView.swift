import SwiftUI

/// Alfred's first-run welcome talk on Mac, overlaid cleanly over the window without locking anything.
@MainActor struct WelcomeOverlay: View {
  @Environment(Desk.self) private var d
  @Environment(\.accessibilityReduceMotion) private var still
  @State private var payload: WelcomePayload?
  @State private var talk = WelcomeTalk()
  @State private var nameDraft = ""
  @State private var logins: Logins?
  @State private var loading = false
  @State private var error = ""
  @State private var busySignIn = false
  @FocusState private var nameFocus: Bool

  private var mood: AlfredState {
    if talk.typing || loading { return .thinking }
    if talk.stage == .topics && !talk.askedTopics.isEmpty { return .replying }
    return .idle
  }

  var body: some View {
    ZStack {
      Color.black.opacity(0.62).onTapGesture { d.finishWelcome(skip: true) }.accessibilityHidden(true)
      VStack(spacing: 0) {
        header
        Divider()
        if loading && payload == nil {
          VStack(spacing: 12) {
            ProgressView().controlSize(.small)
            Text("Waking Alfred…").font(Dial.font(13)).foregroundStyle(Dial.ink)
          }.frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if !error.isEmpty && payload == nil {
          VStack(spacing: 14) {
            Text(error).foregroundStyle(Theme.orange)
            HStack(spacing: 10) {
              Button("Try again") { Task { await load() } }.buttonStyle(DarkPill(height: 44, soft: true, wide: false))
              Button("Skip") { d.finishWelcome(skip: true) }.buttonStyle(DarkPill(height: 44, wide: false))
            }
          }.padding(32).frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if let payload {
          ScrollViewReader { proxy in
            ScrollView {
              VStack(alignment: .leading, spacing: 14) {
                ForEach(talk.entries) { entry in entryRow(entry, payload: payload).id(entry.id) }
                if talk.typing { Dots().padding(.vertical, 4).id("typing") }
                Color.clear.frame(height: 1).id("bottom")
              }
              .padding(24)
              .frame(maxWidth: 620, alignment: .leading)
              .frame(maxWidth: .infinity)
              .contentShape(Rectangle())
              .onTapGesture { talk.revealAll() }
            }
            .onChange(of: talk.entries.count) {
              withAnimation(still ? nil : .easeOut(duration: 0.18)) { proxy.scrollTo("bottom", anchor: .bottom) }
            }
            .onChange(of: talk.typing) {
              withAnimation(still ? nil : .easeOut(duration: 0.18)) { proxy.scrollTo("bottom", anchor: .bottom) }
            }
          }
          Divider()
          controls(payload).padding(20)
        }
      }
      .frame(maxWidth: Look.s(740), maxHeight: Look.s(680))
      .background(Look.page, in: RoundedRectangle(cornerRadius: 16))
      .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(Theme.cardLine))
      .clipShape(RoundedRectangle(cornerRadius: 16))
      .shadow(color: .black.opacity(0.5), radius: 40, y: 16)
      .padding(24)
    }
    .accessibilityAddTraits(.isModal)
    .task { await load() }
    .task(id: talk.pending.count) {
      guard !still, talk.typing else { return }
      try? await Task.sleep(for: .milliseconds(420))
      guard !Task.isCancelled else { return }
      _ = talk.revealNext()
    }
  }

  private var header: some View {
    HStack(spacing: 12) {
      AlfredView(state: mood, size: 42, lowPower: false, compact: true)
      Text("Alfred").font(Dial.font(16, .semibold)).accessibilityAddTraits(.isHeader)
      Spacer()
      Button("Skip") { d.finishWelcome(skip: true) }
        .buttonStyle(.plain)
        .foregroundStyle(Dial.ink)
        .padding(.horizontal, 12).frame(minHeight: 34)
        .keyboardShortcut(.escape, modifiers: [])
        .accessibilityHint("Closes the welcome tour")
    }
    .padding(.horizontal, 20)
    .frame(height: Look.s(62))
  }

  @ViewBuilder private func entryRow(_ entry: WelcomeEntry, payload: WelcomePayload) -> some View {
    switch entry.kind {
    case .alfred(let text):
      Text(text).font(Dial.font(15)).lineSpacing(4).fixedSize(horizontal: false, vertical: true)
    case .you(let text):
      HStack {
        Spacer(minLength: 40)
        Text(text).font(Dial.font(14.5))
          .padding(.horizontal, 14).padding(.vertical, 9)
          .background(Dial.bubble, in: RoundedRectangle(cornerRadius: 16))
      }
    case .tools:
      toolsCard(payload)
    case .preview(let topic):
      VStack(alignment: .leading, spacing: 10) {
        MacTopicPreview(topic: topic)
        if let label = topic.showLabel, let target = topic.target {
          Button(label) { d.finishWelcome(skip: false, target: target) }
            .buttonStyle(DarkPill(height: 40, soft: true, wide: false))
        }
      }
    }
  }

  @ViewBuilder private func toolsCard(_ payload: WelcomePayload) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      ForEach(payload.tools) { tool in
        HStack(spacing: 10) {
          Face(kind: AgentKind(rawValue: tool.id == "agy" ? "antigravity" : tool.id) ?? .other, color: Dial.cream)
            .frame(width: 22, height: 18)
          VStack(alignment: .leading, spacing: 1) {
            Text(tool.name).font(Dial.font(14, .semibold))
            Text(!tool.installed ? "Not installed" : tool.signedIn == false ? "Not signed in" : "Ready")
              .font(Dial.font(12)).foregroundStyle(Dial.ink)
          }
          Spacer(minLength: 8)
          if !tool.installed {
            if let url = Self.downloadURL(for: tool.id) {
              Button("Get " + WelcomeRule.shortToolName(tool)) { NSWorkspace.shared.open(url) }
                .buttonStyle(DarkPill(height: 34, soft: true, wide: false))
            }
          } else if tool.id == "codex" || tool.id == "claude" {
            Button(tool.signedIn == false ? "Sign in" : "Add account") { Task { await signIn(tool.id) } }
              .buttonStyle(DarkPill(height: 34, soft: tool.signedIn != false, wide: false))
              .disabled(busySignIn)
          }
        }
        .padding(12)
        .background(Theme.cardFill, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.cardLine))
      }
      if let list = logins {
        ForEach(list.pending.filter { ["waiting", "confirm"].contains($0.state) }) { p in
          HStack(spacing: 8) {
            if p.state == "waiting" { ProgressView().controlSize(.small) }
            Text(p.text).font(Dial.font(13))
            Spacer()
            if p.state == "confirm" {
              Button("Use it") { Task { await confirmSignIn(p.id) } }.buttonStyle(DarkPill(height: 32, wide: false))
            }
            Button("Cancel") { Task { await cancelSignIn(p.id) } }.buttonStyle(DarkPill(height: 32, soft: true, wide: false))
          }
          .padding(10)
          .background(Theme.cardFill, in: RoundedRectangle(cornerRadius: 12))
        }
        if list.accounts.contains(where: { $0.source == "orca" }) {
          MoveFromOrca(left: true) { await reloadLogins() }.padding(.top, 4)
        }
      }
    }
  }

  @ViewBuilder private func controls(_ payload: WelcomePayload) -> some View {
    if !talk.typing {
      switch talk.stage {
      case .intro:
        HStack(spacing: 10) {
          TextField(payload.askName, text: $nameDraft)
            .textFieldStyle(.plain)
            .focused($nameFocus)
            .padding(.horizontal, 14).frame(height: 44)
            .background(Theme.cardFill, in: RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.cardLine))
            .onSubmit { submitName(payload) }
          Button("Keep going") { submitName(payload) }
            .buttonStyle(DarkPill(height: 44, wide: false))
        }
        .onAppear { nameFocus = true }
      case .tools:
        WelcomeFlow(spacing: 8) {
          Button("What can Crew do?") { talk.goTopics(payload.promptTopic, reducedMotion: still) }
            .buttonStyle(DarkPill(height: 44, wide: false))
          Button(payload.doneChoice) { talk.finishPrompt(payload.doneChoice, reducedMotion: still) }
            .buttonStyle(DarkPill(height: 44, soft: true, wide: false))
        }
      case .topics:
        WelcomeFlow(spacing: 8) {
          ForEach(payload.topics) { topic in
            Button(topic.label) { talk.pickTopic(topic, reducedMotion: still) }
              .buttonStyle(DarkPill(height: 44, soft: true, wide: false))
              .opacity(talk.askedTopics.contains(topic.id) ? 0.72 : 1)
          }
          Button(payload.doneChoice) { talk.finishPrompt(payload.doneChoice, reducedMotion: still) }
            .buttonStyle(DarkPill(height: 44, wide: false))
        }
      case .closing:
        WelcomeFlow(spacing: 8) {
          Button(payload.firstStep) { d.finishWelcome(skip: false, prefill: payload.firstStep) }
            .buttonStyle(DarkPill(height: 44, wide: false))
          Button("Just open Crew") { d.finishWelcome(skip: false) }
            .buttonStyle(DarkPill(height: 44, soft: true, wide: false))
        }
      }
    }
  }

  private func submitName(_ payload: WelcomePayload) {
    let clean = WelcomeRule.cleanName(nameDraft)
    nameDraft = clean
    if !clean.isEmpty {
      d.profileName = clean
      if !d.demo, let client = d.client {
        Task { _ = try? await client.welcomeAction("name", device: "mac", name: clean) }
      }
    }
    talk.submitName(clean, toolsSummary: payload.toolsSummary, reducedMotion: still)
  }

  private func load() async {
    loading = true
    error = ""
    defer { loading = false }
    if d.demo {
      let demoTools = [
        WelcomeTool(id: "codex", name: "Codex", installed: true, signedIn: true, ready: true),
        WelcomeTool(id: "claude", name: "Claude Code", installed: true, signedIn: true, ready: true),
        WelcomeTool(id: "antigravity", name: "Antigravity", installed: false, signedIn: false, ready: false),
      ]
      if let url = WelcomeRule.locateHelloJSON(crewHome: Bundle.main.object(forInfoDictionaryKey: "CrewHome") as? String),
         let data = try? Data(contentsOf: url),
         var loaded = WelcomeRule.decodeTopicsJSON(data, device: "mac", tools: demoTools) {
        loaded.name = d.profileName
        payload = loaded
        nameDraft = loaded.name
        talk.start(loaded, reducedMotion: still)
        return
      }
      error = "Could not load welcome topics."
      return
    }
    guard let client = d.client else { error = "Not connected to Crew."; return }
    do {
      let loaded = try await client.welcome(device: "mac", replay: d.welcomeReplay)
      payload = loaded
      nameDraft = loaded.name.isEmpty ? d.profileName : loaded.name
      if !loaded.name.isEmpty && d.profileName.isEmpty { d.profileName = loaded.name }
      talk.start(loaded, reducedMotion: still)
      await reloadLogins()
    } catch {
      self.error = error.localizedDescription
    }
  }

  private func reloadLogins() async {
    guard !d.demo, let client = d.client else { return }
    logins = try? await client.logins()
  }

  private func signIn(_ tool: String) async {
    guard !d.demo, let client = d.client else { return }
    busySignIn = true
    defer { busySignIn = false }
    logins = try? await client.logins(LoginChange(what: "add", tool: tool))
  }

  private func confirmSignIn(_ id: String) async {
    guard !d.demo, let client = d.client else { return }
    logins = try? await client.logins(LoginChange(what: "confirm", id: id))
  }

  private func cancelSignIn(_ id: String) async {
    guard !d.demo, let client = d.client else { return }
    logins = try? await client.logins(LoginChange(what: "cancel", id: id))
  }

  private static func downloadURL(for id: String) -> URL? {
    switch id.lowercased() {
    case "claude": URL(string: "https://claude.ai/code")
    case "codex": URL(string: "https://chatgpt.com/codex")
    case "agy", "antigravity": URL(string: "https://antigravity.google")
    default: nil
    }
  }
}

/// One small live schematic preview for the selected welcome topic.
private struct MacTopicPreview: View {
  @Environment(Desk.self) private var d
  let topic: WelcomeTopic

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      switch topic.preview {
      case "chats":
        let agents = d.state.agents.filter { !$0.isChief && $0.archived != true }.prefix(2)
        Text("Chats").font(Dial.font(12)).foregroundStyle(Dial.ink)
        if agents.isEmpty {
          row(.claude, "Claude Code", "Ready")
          row(.codex, "Codex", "Ready")
        } else {
          ForEach(Array(agents)) { a in row(a.kind, a.title, a.state.label) }
        }
      case "rooms":
        Text(RoomsModel.shared.list?.first?.title ?? "Living board").font(Dial.font(12)).foregroundStyle(Dial.ink)
        HStack(spacing: 8) {
          lane("Now", "Lead", "Planning")
          lane("Check", "Reviewer", "Tests")
          lane("Done", "Builder", "Saved")
        }
      case "safety":
        Text("Ask before running").font(Dial.font(12)).foregroundStyle(Dial.ink)
        Text("swift test --filter OfflineTests").font(.ui(size: 12, design: .monospaced))
          .padding(8).frame(maxWidth: .infinity, alignment: .leading).background(Look.page, in: RoundedRectangle(cornerRadius: 8))
        HStack {
          Text("Full command shown").font(Dial.font(12)).foregroundStyle(Dial.ink)
          Spacer()
          Text("Decline").font(Dial.font(12)).padding(.horizontal, 10).padding(.vertical, 4).background(Dial.raised, in: Capsule())
          Text("Allow").font(Dial.font(12, .semibold)).foregroundStyle(Dial.charcoal).padding(.horizontal, 10).padding(.vertical, 4).background(Dial.cream, in: Capsule())
        }
      case "accounts":
        Text("Accounts & limits").font(Dial.font(12)).foregroundStyle(Dial.ink)
        if d.limits.isEmpty {
          row(.codex, "Codex", "5h · Ready")
          row(.claude, "Claude", "5h · Ready")
        } else {
          ForEach(d.limits.prefix(2)) { t in
            row(AgentKind(rawValue: t.id.lowercased()) ?? .other, t.id, t.windows.first.map { "\(Int($0.used))%" } ?? "Ready")
          }
        }
      case "connectors":
        Text("Shared across agents").font(Dial.font(12)).foregroundStyle(Dial.ink)
        WelcomeFlow(spacing: 6) {
          ForEach(["GitHub", "Notion", "Linear", "Slack"], id: \.self) { name in
            Text(name).font(Dial.font(12)).padding(.horizontal, 10).padding(.vertical, 4)
              .background(Look.page, in: RoundedRectangle(cornerRadius: 999))
              .overlay(Capsule().strokeBorder(Theme.cardLine))
          }
        }
      case "devices":
        Text("Your devices").font(Dial.font(12)).foregroundStyle(Dial.ink)
        WelcomeFlow(spacing: 6) {
          let names = d.hosts.isEmpty ? ["This Mac", "iPhone", "Watch", "Tailscale"] : d.hosts.map(\.name) + ["iPhone", "Watch"]
          ForEach(names, id: \.self) { name in
            Text(name).font(Dial.font(12)).padding(.horizontal, 10).padding(.vertical, 4)
              .background(Look.page, in: RoundedRectangle(cornerRadius: 999))
              .overlay(Capsule().strokeBorder(Theme.cardLine))
          }
        }
      case "telegram":
        Text("Alfred in Telegram").font(Dial.font(12)).foregroundStyle(Dial.ink)
        plainRow("Your own bot", "Talk to Alfred")
        plainRow("Computer", "Needs to be on")
      case "sharing":
        Text("Private notes & updates").font(Dial.font(12)).foregroundStyle(Dial.ink)
        plainRow("Struggles", "Secrets hidden locally")
        plainRow("Updates", "Checks GitHub Releases when asked")
      default:
        Text("Boundaries").font(Dial.font(12)).foregroundStyle(Dial.ink)
        plainRow("Passwords & logins", "Never read or stored")
        plainRow("Missing tools", "Never guessed")
      }
    }
    .padding(12)
    .frame(maxWidth: 460, alignment: .leading)
    .background(Theme.cardFill, in: RoundedRectangle(cornerRadius: 12))
    .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.cardLine))
  }

  private func row(_ kind: AgentKind, _ title: String, _ detail: String) -> some View {
    HStack(spacing: 8) {
      Face(kind: kind, color: Dial.cream).frame(width: 18, height: 14)
      Text(title).font(Dial.font(13)).lineLimit(1)
      Spacer()
      Text(detail).font(Dial.font(12)).foregroundStyle(Dial.ink)
    }
  }

  private func plainRow(_ title: String, _ detail: String) -> some View {
    HStack {
      Text(title).font(Dial.font(13))
      Spacer()
      Text(detail).font(Dial.font(12)).foregroundStyle(Dial.ink)
    }
  }

  private func lane(_ title: String, _ who: String, _ doing: String) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(title).font(Dial.font(11.5)).foregroundStyle(Dial.ink)
      VStack(alignment: .leading, spacing: 2) {
        Text(who).font(Dial.font(12, .semibold))
        Text(doing).font(Dial.font(11)).foregroundStyle(Dial.ink)
      }
      .padding(6).frame(maxWidth: .infinity, alignment: .leading)
      .background(Look.page, in: RoundedRectangle(cornerRadius: 8))
    }.frame(maxWidth: .infinity, alignment: .leading)
  }
}

private struct WelcomeFlow: Layout {
  var spacing: CGFloat = 8
  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    layout(width: proposal.width ?? 480, subviews: subviews).size
  }
  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    for (view, origin) in zip(subviews, layout(width: bounds.width, subviews: subviews).origins) {
      view.place(at: CGPoint(x: bounds.minX + origin.x, y: bounds.minY + origin.y), proposal: .unspecified)
    }
  }
  private func layout(width: CGFloat, subviews: Subviews) -> (size: CGSize, origins: [CGPoint]) {
    var x: CGFloat = 0, y: CGFloat = 0, rowHeight: CGFloat = 0, maxWidth: CGFloat = 0
    var origins = [CGPoint]()
    for view in subviews {
      let s = view.sizeThatFits(.unspecified)
      if x > 0 && x + s.width > width { x = 0; y += rowHeight + spacing; rowHeight = 0 }
      origins.append(CGPoint(x: x, y: y))
      x += s.width + spacing
      maxWidth = max(maxWidth, x - spacing)
      rowHeight = max(rowHeight, s.height)
    }
    return (CGSize(width: maxWidth, height: y + rowHeight), origins)
  }
}
