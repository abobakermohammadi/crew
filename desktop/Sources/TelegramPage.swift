import SwiftUI
import AppKit

struct TelegramPage: View {
  @Environment(Desk.self) private var d
  @Environment(\.accessibilityReduceMotion) private var still
  @State private var data: TelegramSetup?
  @State private var token = ""
  @State private var dress = true
  @State private var busy = false
  @State private var error = ""
  @State private var openedFather = false
  @State private var copiedCommand = false
  @State private var subStep = 1
  @State private var backFromStart = false
  @State private var disconnecting = false
  @State private var revision = 0

  private static let warnColor = Color(red: 0xE0 / 255, green: 0x91 / 255, blue: 0x5A / 255)
  private static let accentColor = Color(red: 0xD9 / 255, green: 0x77 / 255, blue: 0x57 / 255)
  private static let privacyText = "The bot is only yours. Telegram can read what you write in this chat. Your computer has to be on."

  private var local: Bool { !d.demo && d.sameMac && d.client?.pairing.urls.count == 1 }
  private var complete: Bool { ["start", "confirm", "done"].contains(data?.step ?? "") }
  private var done: Bool { data?.step == "done" }

  private var lookWords: String {
    switch data?.look {
    case "working": "Dressing Alfred up…"
    case "done": "✓ Alfred is dressed"
    case "failed": "The picture did not work. Try again."
    case "own": "Your bot keeps its own look. Make it look like Alfred?"
    default: ""
    }
  }

  private var showLookButton: Bool {
    ["failed", "own", "off"].contains(data?.look ?? "") || (complete && data?.look == nil)
  }

  private var link: URL? {
    guard let raw = data?.link, let parts = URLComponents(string: raw), parts.scheme == "https", parts.host == "t.me", parts.port == nil, parts.user == nil, parts.password == nil, parts.fragment == nil,
          parts.path.range(of: #"^/[A-Za-z0-9_]{1,32}$"#, options: .regularExpression) != nil,
          let query = parts.queryItems, query.count == 1, query[0].name == "start", let code = query[0].value,
          code.range(of: #"^[A-Za-z0-9_-]{10,64}$"#, options: .regularExpression) != nil else { return nil }
    return parts.url
  }

  private var botLink: URL? {
    guard let name = data?.username, name.range(of: #"^[A-Za-z0-9_]{1,32}$"#, options: .regularExpression) != nil else { return nil }
    return URL(string: "https://t.me/" + name)
  }

  private var stepName: String { data?.step ?? "" }

  private var activeStep: Int {
    if stepName == "confirm" { return 4 }
    if stepName == "start" && !backFromStart { return 3 }
    return subStep
  }

  private static let notice = "The app inside Telegram runs through Crew's relay. It passes on locked data and cannot read it. It can see your IP address and when you are online."
  /// Phones that use the app inside Telegram: the six digits first, everything else quiet.
  @ViewBuilder private func miniCard(_ mini: TelegramMiniApp) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      ForEach(mini.pending) { phone in
        VStack(alignment: .leading, spacing: 8) {
          Text("\(phone.label) wants to open Crew. Does it show the same number?").fixedSize(horizontal: false, vertical: true)
          Text(phone.code.count == 6 ? "\(phone.code.prefix(3)) \(phone.code.suffix(3))" : "").font(.ui(size: 34, weight: .semibold)).monospacedDigit()
          HStack { Button("Yes, the same") { change("pair_yes", id: phone.id) }; Button("No") { change("pair_no", id: phone.id) } }.disabled(busy)
        }
        Divider()
      }
      Toggle("The full app inside Telegram", isOn: Binding(get: { mini.enabled }, set: { change("mini", enabled: $0) })).disabled(busy)
      if mini.enabled {
        Text(mini.relayUrl.isEmpty ? "It is not there yet. The chat works without it." : mini.connected ? "Ready. Press Open in your chat with Alfred." : "Connecting…")
      }
      Text(mini.notice ?? Self.notice).font(.ui(size: 12)).foregroundStyle(Theme.dim).fixedSize(horizontal: false, vertical: true)
      ForEach(mini.phones) { phone in
        HStack { Text(phone.label); Spacer(); Button("Disconnect") { change("disconnect_phone", id: phone.id) }.disabled(busy) }
      }
      if mini.phones.count > 1 { Button("Disconnect all phones") { change("disconnect_all") }.disabled(busy) }
      DisclosureGroup("Advanced") {
        HStack {
          TextField("https://", text: $relayDraft).accessibilityLabel("Address of your own relay")
          Button("Save") { change("mini", enabled: mini.enabled, relayUrl: relayDraft) }.disabled(busy)
        }
      }.font(.ui(size: 12)).foregroundStyle(Theme.dim).onAppear { relayDraft = mini.relayUrl }
    }.padding(16).frame(maxWidth: .infinity, alignment: .leading)
      .background(Theme.raised, in: RoundedRectangle(cornerRadius: 14)).overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Theme.cardLine))
  }

  private var viewKey: String {
    if !local { return "not-local" }
    guard let data else { return error.isEmpty ? "loading" : "init-error" }
    if data.step == "hand" { return "hand" }
    if data.step == "done" { return "done" }
    return "step-\(activeStep)"
  }

  private var leadLine: String {
    if !local || data == nil || stepName == "token" || (stepName == "start" && backFromStart) {
      return "Let’s get me into your Telegram."
    }
    switch stepName {
    case "start": return "Now press Start in your bot."
    case "confirm": return "Is that you?"
    default: return "Done. Say hi to me."
    }
  }

  private var alfredState: AlfredState {
    switch stepName {
    case "start": backFromStart ? .idle : .listening
    case "confirm": .thinking
    case "done", "hand": .replying
    default: .idle
    }
  }

  @State private var miniChoice = true
  @State private var relayDraft = ""

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("Telegram").font(.ui(size: 22, weight: .semibold)).accessibilityAddTraits(.isHeader)
      hero
      content
        .id(viewKey)
        .transition(still ? .identity : .opacity.combined(with: .offset(y: 6)))
        .animation(still ? nil : .easeOut(duration: 0.18), value: viewKey)
      if viewKey == "done", let mini = data?.miniApp { miniCard(mini) }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .confirmationDialog("Disconnect Telegram?", isPresented: $disconnecting) {
      Button("Disconnect", role: .destructive) { change("disconnect") }
    }
    .task {
      while !Task.isCancelled {
        await refresh()
        try? await Task.sleep(for: .seconds(2))
      }
    }
    .onDisappear { token = ""; revision += 1 }
  }

  private var hero: some View {
    HStack(alignment: .center, spacing: 16) {
      AlfredView(state: alfredState, size: Look.s(96), compact: true, label: "Alfred")
      VStack(alignment: .leading, spacing: 4) {
        Text(leadLine).font(.ui(size: 18, weight: .semibold))
        Text(Self.privacyText).font(.ui(size: 12)).foregroundStyle(Theme.dim).fixedSize(horizontal: false, vertical: true)
      }
    }
  }

  @ViewBuilder private var content: some View {
    if !local {
      VStack(alignment: .leading, spacing: 10) {
        Text("Connect to Crew on this Mac first.").foregroundStyle(Theme.dim)
      }.padding(16).frame(maxWidth: .infinity, alignment: .leading).card(14)
    } else if let data {
      if data.step == "hand" {
        VStack(alignment: .leading, spacing: 10) {
          Text(data.message ?? "Connected by hand")
        }.padding(16).frame(maxWidth: .infinity, alignment: .leading).card(14)
      } else if done {
        connectedView(data)
      } else {
        wizardView(data)
      }
    } else if !error.isEmpty {
      VStack(alignment: .leading, spacing: 10) {
        Text(error).font(.ui(size: 12.5)).foregroundStyle(Self.warnColor).fixedSize(horizontal: false, vertical: true)
        Button("Try again") { Task { await refresh() } }.buttonStyle(DarkPill(height: Look.s(34), wide: false))
      }.padding(16).frame(maxWidth: .infinity, alignment: .leading).card(14)
    } else {
      VStack(alignment: .leading) {
        Text("Loading…").font(.ui(size: 13)).foregroundStyle(Theme.dim)
      }.padding(16).frame(maxWidth: .infinity, alignment: .leading).card(14)
    }
  }

  @ViewBuilder private func wizardView(_ data: TelegramSetup) -> some View {
    let names = ["Create your bot", "Paste the code", "Open your bot and press Start", "Confirm it is you"]
    VStack(alignment: .leading, spacing: 4) {
      ForEach(1...4, id: \.self) { step in
        if step == activeStep {
          activeCard(step, title: names[step - 1], data: data)
        } else if step < activeStep {
          finishedRow(step, title: names[step - 1], data: data)
        } else {
          comingRow(step, title: names[step - 1], data: data)
        }
      }
    }
  }

  @ViewBuilder private func finishedRow(_ step: Int, title: String, data: TelegramSetup) -> some View {
    let canReturn = (step == 1 && activeStep <= 3) || (step == 2 && activeStep == 3)
    if canReturn {
      Button {
        if data.step == "start" { backFromStart = true }
        subStep = step
        error = ""
      } label: {
        stepRowLabel(tick: true, number: step, title: title, dim: false)
      }.buttonStyle(.plain)
        .accessibilityLabel("Go back to step \(step): \(title)")
    } else {
      stepRowLabel(tick: true, number: step, title: title, dim: false)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Completed step \(step): \(title)")
    }
  }

  @ViewBuilder private func comingRow(_ step: Int, title: String, data: TelegramSetup) -> some View {
    if step == 3 && data.step == "start" && backFromStart {
      Button {
        backFromStart = false
        error = ""
      } label: {
        stepRowLabel(tick: false, number: step, title: title, dim: false)
      }.buttonStyle(.plain)
        .accessibilityLabel("Return to step \(step): \(title)")
    } else {
      stepRowLabel(tick: false, number: step, title: title, dim: true)
        .opacity(0.55)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Upcoming step \(step): \(title)")
    }
  }

  private func stepRowLabel(tick: Bool, number: Int, title: String, dim: Bool) -> some View {
    HStack(spacing: 10) {
      if tick {
        Image(systemName: "checkmark").font(.ui(size: 11, weight: .semibold)).foregroundStyle(Self.accentColor).frame(width: Look.s(16))
      } else {
        Text("\(number)").font(.ui(size: 12)).monospacedDigit().foregroundStyle(Theme.dim).frame(width: Look.s(16))
      }
      Text(title).font(.ui(size: 13)).foregroundStyle(dim ? Theme.dim : Theme.paper.opacity(0.82))
      Spacer(minLength: 0)
    }.padding(.horizontal, 10).padding(.vertical, 4).contentShape(Rectangle())
  }

  private func cardHead(_ step: Int, _ title: String) -> some View {
    HStack(alignment: .firstTextBaseline) {
      Text(title).font(.ui(size: 14, weight: .semibold))
      Spacer(minLength: 8)
      Text("\(step) of 4").font(.ui(size: 12)).monospacedDigit().foregroundStyle(Theme.dim)
        .accessibilityLabel("Step \(step) of 4")
    }
  }

  @ViewBuilder private func activeCard(_ step: Int, title: String, data: TelegramSetup) -> some View {
    let errText = !error.isEmpty ? error : (data.trouble ?? "")
    VStack(alignment: .leading, spacing: 10) {
      cardHead(step, title)
      switch step {
      case 1:
        Text("Open BotFather in Telegram and send /newbot. Pick the name Alfred and a username that ends in bot.")
          .font(.ui(size: 13)).foregroundStyle(Theme.dim).fixedSize(horizontal: false, vertical: true)
        HStack(spacing: 8) {
          Button("Open BotFather") {
            openedFather = true
            NSWorkspace.shared.open(URL(string: "https://t.me/BotFather")!)
          }.buttonStyle(DarkPill(height: Look.s(34), soft: true, wide: false))
          Button {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString("/newbot", forType: .string)
            copiedCommand = true
          } label: {
            HStack(spacing: 6) {
              if copiedCommand {
                Image(systemName: "checkmark").font(.ui(size: 11, weight: .semibold)).foregroundStyle(Self.accentColor)
              }
              Text("Copy /newbot")
            }
          }.buttonStyle(DarkPill(height: Look.s(34), soft: true, wide: false))
            .accessibilityLabel(copiedCommand ? "Copy /newbot (copied)" : "Copy /newbot")
          Button("I have the code") {
            subStep = 2
            error = ""
          }.buttonStyle(DarkPill(height: Look.s(34), wide: false))
        }
        if backFromStart && data.step == "start" {
          backRow("Back to your bot", label: "Back to your bot") { backFromStart = false; error = "" }
        }
      case 2:
        Text("BotFather sends you a long code. Paste it here.")
          .font(.ui(size: 13)).foregroundStyle(Theme.dim).fixedSize(horizontal: false, vertical: true)
        HStack(spacing: 8) {
          SecureField("Paste code from BotFather", text: $token)
            .textFieldStyle(.plain)
            .accessibilityLabel("BotFather code")
            .onSubmit { submitToken() }
            .padding(.horizontal, 12).frame(height: Look.s(36))
            .background(Dial.charcoal, in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(!errText.isEmpty ? Self.warnColor.opacity(0.6) : Theme.cardLine))
          Button("Connect") { submitToken() }
            .buttonStyle(DarkPill(height: Look.s(34), wide: false))
            .disabled(busy || token.isEmpty)
        }
        if !errText.isEmpty {
          Text(errText).font(.ui(size: 12)).foregroundStyle(Self.warnColor).fixedSize(horizontal: false, vertical: true)
        }
        Toggle("Make it look like Alfred", isOn: $dress).toggleStyle(CrewCheckboxStyle())
        HStack(spacing: 14) {
          backRow("Back", label: "Back to step 1") { subStep = 1; error = "" }
          if backFromStart && data.step == "start" {
            backRow("Back to your bot", label: "Back to your bot") { backFromStart = false; error = "" }
          }
        }
      case 3:
        if let link {
          ViewThatFits(in: .horizontal) {
            HStack(alignment: .center, spacing: 18) {
              qrBox(link)
              startInfo(link)
            }
            VStack(alignment: .leading, spacing: 12) {
              qrBox(link)
              startInfo(link)
            }
          }
        } else {
          HStack(spacing: 10) {
            Text("This link expired.").font(.ui(size: 13)).foregroundStyle(Theme.dim)
            Button("Make a new link") { change("again") }
              .buttonStyle(DarkPill(height: Look.s(34), wide: false))
              .disabled(busy)
          }
        }
        if !errText.isEmpty {
          Text(errText).font(.ui(size: 12)).foregroundStyle(Self.warnColor).fixedSize(horizontal: false, vertical: true)
        }
        backRow("Back", label: "Back to paste the code") {
          backFromStart = true
          subStep = 2
          error = ""
        }
      default:
        Text(data.person ?? "Someone").font(.ui(size: 22, weight: .semibold))
        Text("Wants to connect on Telegram. Is that you?")
          .font(.ui(size: 13)).foregroundStyle(Theme.dim).fixedSize(horizontal: false, vertical: true)
        if let mini = data.miniApp, !mini.relayUrl.isEmpty {
          Toggle("The full app inside Telegram", isOn: $miniChoice)
          Text(mini.notice ?? Self.notice).font(.ui(size: 12)).foregroundStyle(Theme.dim).fixedSize(horizontal: false, vertical: true)
        }
        HStack(spacing: 10) {
          Button("Yes") { change("yes", enabled: miniChoice) }
            .buttonStyle(DarkPill(height: Look.s(36), wide: false))
            .accessibilityLabel("Yes, connect this Telegram account")
          Button("No") { change("no") }
            .buttonStyle(DarkPill(height: Look.s(36), soft: true, wide: false))
            .accessibilityLabel("No, this is not me")
        }.disabled(busy)
        lookStatusView
        if !errText.isEmpty {
          Text(errText).font(.ui(size: 12)).foregroundStyle(Self.warnColor).fixedSize(horizontal: false, vertical: true)
        }
        backRow("Back", label: "Back to press Start") { change("no") }
      }
    }
    .padding(14)
    .frame(maxWidth: .infinity, alignment: .leading)
    .card(14)
  }

  @ViewBuilder private func qrBox(_ link: URL) -> some View {
    if let image = PhoneCode.qr(link.absoluteString) {
      Image(nsImage: image)
        .interpolation(.none)
        .resizable()
        .frame(width: Look.s(120), height: Look.s(120))
        .padding(8)
        .background(.white, in: RoundedRectangle(cornerRadius: 10))
        .accessibilityLabel("Scan to open your bot in Telegram")
    }
  }

  private func startInfo(_ link: URL) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      Text("Scan with your phone, or open it here and press Start.")
        .font(.ui(size: 13)).foregroundStyle(Theme.dim).fixedSize(horizontal: false, vertical: true)
      Button("Open your bot") { NSWorkspace.shared.open(link) }
        .buttonStyle(DarkPill(height: Look.s(34), wide: false))
      lookStatusView
    }.frame(maxWidth: .infinity, alignment: .leading)
  }

  @ViewBuilder private func connectedView(_ data: TelegramSetup) -> some View {
    let errText = !error.isEmpty ? error : (data.trouble ?? "")
    VStack(alignment: .leading, spacing: 14) {
      VStack(alignment: .leading, spacing: 12) {
        HStack(alignment: .center, spacing: 12) {
          VStack(alignment: .leading, spacing: 2) {
            if let name = data.username, !name.isEmpty {
              Text("@" + name).font(.ui(size: 17, weight: .semibold))
            }
            Text("Connected").font(.ui(size: 12)).foregroundStyle(Theme.dim)
          }
          Spacer(minLength: 8)
          if let botLink {
            Button("Open Telegram") { NSWorkspace.shared.open(botLink) }
              .buttonStyle(DarkPill(height: Look.s(34), wide: false))
          }
        }
        HStack(spacing: 6) {
          Text("Try:").font(.ui(size: 12)).foregroundStyle(Theme.dim)
          ForEach(["/working", "/brief", "/usage"], id: \.self) { cmd in
            Text(cmd).font(Theme.mono(.caption)).padding(.horizontal, 8).padding(.vertical, 3)
              .background(Dial.charcoal, in: RoundedRectangle(cornerRadius: 7))
              .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Theme.cardLine))
          }
        }
        lookStatusView
        if !errText.isEmpty {
          Text(errText).font(.ui(size: 12)).foregroundStyle(Self.warnColor).fixedSize(horizontal: false, vertical: true)
        }
      }.padding(16).frame(maxWidth: .infinity, alignment: .leading).card(14)

      Button("Disconnect") { disconnecting = true }
        .buttonStyle(.plain)
        .font(.ui(size: 12))
        .foregroundStyle(Theme.dim)
        .padding(.top, 4)
        .accessibilityLabel("Disconnect Telegram")
        .disabled(busy)
    }
  }

  @ViewBuilder private var lookStatusView: some View {
    if !lookWords.isEmpty || showLookButton {
      HStack(spacing: 8) {
        if !lookWords.isEmpty {
          Text(lookWords)
            .font(.ui(size: 12))
            .foregroundStyle(data?.look == "failed" ? Self.warnColor : Theme.dim)
        }
        if showLookButton {
          Button(data?.look == "failed" ? "Try again" : "Make it look like Alfred") { change("look") }
            .buttonStyle(DarkPill(height: Look.s(26), soft: true, wide: false))
            .disabled(busy)
        }
      }
    }
  }

  private func backRow(_ title: String, label: String, action: @escaping () -> Void) -> some View {
    Button(title, action: action)
      .buttonStyle(.plain)
      .font(.ui(size: 12))
      .foregroundStyle(Theme.dim)
      .accessibilityLabel(label)
  }

  private func submitToken() {
    let value = token
    token = ""
    change("token", token: value, look: dress)
  }

  @MainActor private func refresh() async {
    guard local, !busy, let client = d.client else { return }
    let before = revision
    do {
      let result = try await client.telegram()
      guard !Task.isCancelled, before == revision, !busy else { return }
      data = result
      error = ""
      if ["confirm", "done", "hand"].contains(result.step) { backFromStart = false }
    } catch {
      guard !Task.isCancelled, before == revision, !busy else { return }
      self.error = error.localizedDescription
    }
  }

  @MainActor private func change(_ action: String, token: String? = nil, look: Bool? = nil, enabled: Bool? = nil, relayUrl: String? = nil, id: String? = nil) {
    guard local, !busy, let client = d.client else { return }
    busy = true
    revision += 1
    let before = revision
    Task {
      do {
        let result = try await client.telegram(action, token: token, look: look, enabled: enabled, relayUrl: relayUrl, id: id)
        if before == revision {
          data = result
          error = ""
          if ["token", "again", "no", "yes"].contains(action) { backFromStart = false }
          if action == "disconnect" {
            subStep = 1
            backFromStart = false
            openedFather = false
            copiedCommand = false
          }
        }
      } catch {
        if before == revision { self.error = error.localizedDescription }
      }
      busy = false
    }
  }
}

private struct CrewCheckboxStyle: ToggleStyle {
  func makeBody(configuration: Configuration) -> some View {
    Button {
      configuration.isOn.toggle()
    } label: {
      HStack(spacing: 9) {
        ZStack {
          RoundedRectangle(cornerRadius: 5, style: .continuous)
            .fill(configuration.isOn ? Theme.paper : Dial.charcoal)
            .frame(width: 16, height: 16)
          RoundedRectangle(cornerRadius: 5, style: .continuous)
            .strokeBorder(configuration.isOn ? Theme.paper : Theme.cardLine, lineWidth: 1)
            .frame(width: 16, height: 16)
          if configuration.isOn {
            Image(systemName: "checkmark")
              .font(.system(size: 10, weight: .bold))
              .foregroundStyle(Dial.charcoal)
          }
        }
        configuration.label.font(.ui(size: 13)).foregroundStyle(Theme.paper)
      }.contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityElement(children: .combine)
    .accessibilityValue(configuration.isOn ? "On" : "Off")
    .accessibilityAddTraits(configuration.isOn ? .isSelected : [])
  }
}
