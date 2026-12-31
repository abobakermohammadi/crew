import SwiftUI

/// The pages of the Settings window, in their groups.
enum SettingsPage: String, CaseIterable, Identifiable {
  case profile, accounts, usage, struggles, plugins, skills, appearance, notifications, devices, mac, fromOthers, alfred, telegram, about
  var id: String { rawValue }
  /// Plugins and From others get their entries only when available.
  static let groups: [[SettingsPage]] = [[.profile, .accounts, .usage, .struggles], [.appearance, .notifications], [.devices, .mac], [.alfred, .telegram, .about]]
  var title: String {
    switch self {
    case .mac: "This Mac"
    case .fromOthers: "From others"
    case .alfred: "Alfred"
    default: rawValue.capitalized
    }
  }
  var icon: String {
    switch self {
    case .profile: "person.crop.circle"
    case .accounts: "person.2"
    case .usage: "gauge.with.needle"
    case .struggles: "exclamationmark.bubble"
    case .plugins: "powerplug"
    case .skills: "book.closed"
    case .appearance: "circle.lefthalf.filled"
    case .notifications: "bell"
    case .devices: "iphone"
    case .mac: "waveform.path.ecg"
    case .fromOthers: "tray.and.arrow.down"
    case .alfred: "cloud"
    case .telegram: "paperplane"
    case .about: "info.circle"
    }
  }
  /// Words that find a page from the search field.
  var words: String {
    switch self {
    case .profile: "name picture you"
    case .accounts: "codex claude sign in login"
    case .usage: "limits reset week hours"
    case .struggles: "problems wrong failures errors report send bug"
    case .plugins: "connectors skills"
    case .skills: "skills claude codex opencode antigravity add remove"
    case .appearance: "zoom size look dark grey"
    case .notifications: "notify sound dock badge alerts"
    case .devices: "iphone watch windows pc qr pair connect away home tailscale"
    case .mac: "health heat memory storage apps clean"
    case .fromOthers: "pull requests contributions github pr others"
    case .alfred: "memory knows forget"
    case .telegram: "telegram bot alfred botfather phone"
    case .about: "version licences"
    }
  }
  static func matching(_ query: String, plugins: Bool = false, skills: Bool = false, owner: Bool = false) -> [[SettingsPage]] {
    let q = query.trimmingCharacters(in: .whitespaces)
    var first = Self.groups[0]
    if plugins { first.append(.plugins) }
    if skills { first.append(.skills) }
    var groups = [first] + Array(Self.groups.dropFirst())
    if owner { groups[2] = groups[2] + [.fromOthers] }
    if q.isEmpty { return groups }
    return groups.map { $0.filter { ($0.title + " " + $0.words).localizedCaseInsensitiveContains(q) } }.filter { !$0.isEmpty }
  }
  /// What used to be a page of its own.
  static func of(_ panel: Panel?) -> SettingsPage? {
    switch panel {
    case .accounts: .accounts
    case .memory: .alfred
    case .phone: .devices
    case .stats: .mac
    default: nil
    }
  }
}

/// Over the app, the app dimmed behind it; X or Escape closes.
struct SettingsWindow: View {
  @Environment(Desk.self) private var d
  let page: SettingsPage
  @State private var query = ""

  var body: some View {
    ZStack {
      Color.black.opacity(0.55).onTapGesture { d.settings = nil }.accessibilityHidden(true)
      VStack(spacing: 0) {
        HStack {
          Text("Settings").font(.ui(size: 15, weight: .semibold)).accessibilityAddTraits(.isHeader)
          Spacer()
          Button { d.settings = nil } label: { Image(systemName: "xmark").frame(width: 28, height: 28).contentShape(Rectangle()) }
            .help("Close (Esc)").accessibilityLabel("Close settings")
        }.padding(.horizontal, 20).frame(height: Look.s(50))
        Divider()
        HStack(spacing: 0) {
          list.frame(width: Look.s(200))
          Divider()
          content.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
      }.frame(maxWidth: Look.s(968), maxHeight: Look.s(724))
        .background(Theme.raised.opacity(1), in: RoundedRectangle(cornerRadius: 16))
        .background(Look.page, in: RoundedRectangle(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(Theme.cardLine))
        .clipShape(RoundedRectangle(cornerRadius: 16)).shadow(color: .black.opacity(0.5), radius: 40, y: 16)
        .padding(32)
    }.accessibilityAddTraits(.isModal)
      .task {
        // Entries only where the server answers.
        struct Answer: Decodable {}
        if d.demo { d.hasSkills = true; return }
        guard let client = d.client else { return }
        let answer: Answer? = try? await client.get("v1/plugins")
        d.hasPlugins = answer != nil
        if d.sameMac {
          let skillsAnswer: Answer? = try? await client.get("v1/skills")
          d.hasSkills = skillsAnswer != nil
        }
        if LocalCrew.available {
          let pr = try? await client.fromOthers()
          d.isRepoOwner = pr?.owner == true
        }
      }
  }

  private var list: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 2) {
        HStack(spacing: 8) {
          Image(systemName: "magnifyingglass").foregroundStyle(Theme.dim)
          TextField("Search", text: $query).textFieldStyle(.plain)
            .onSubmit { if let first = SettingsPage.matching(query, plugins: d.hasPlugins, skills: d.hasSkills || d.sameMac, owner: d.isRepoOwner).first?.first { d.settings = first } }
        }.padding(.horizontal, 10).frame(height: Look.s(32)).background(Theme.paper.opacity(0.06), in: RoundedRectangle(cornerRadius: 8)).padding(.bottom, 8)
        ForEach(Array(SettingsPage.matching(query, plugins: d.hasPlugins, skills: d.hasSkills || d.sameMac, owner: d.isRepoOwner).enumerated()), id: \.offset) { i, group in
          if i > 0 { Divider().padding(.vertical, 6) }
          ForEach(group) { item in
            Button { d.settings = item } label: {
              HStack(spacing: 10) {
                Image(systemName: item.icon).font(.ui(size: 13)).frame(width: Look.s(17))
                Text(item.title)
                Spacer(minLength: 0)
              }.padding(.horizontal, 10).frame(height: Look.row)
                .background(Theme.paper.opacity(item == page ? 0.1 : 0), in: RoundedRectangle(cornerRadius: 8)).contentShape(Rectangle())
            }.accessibilityAddTraits(item == page ? .isSelected : [])
          }
        }
      }.padding(12)
    }.scrollIndicators(.never)
  }

  @ViewBuilder private var content: some View {
    switch page {
    case .mac: HealthPage()
    case .profile: scrolled { ProfilePage() }
    case .accounts: scrolled { AccountsPage() }
    case .usage: scrolled { UsagePage() }
    case .struggles: scrolled { StrugglesPage() }
    case .plugins: PluginsPage().padding(20)
    case .skills: SkillsPage().padding(20)
    case .appearance: scrolled { AppearancePage() }
    case .notifications: scrolled { NotificationsPage() }
    case .devices: scrolled { DevicesPage() }
    case .fromOthers: scrolled { FromOthersPage() }
    case .alfred: scrolled {
      VStack(alignment: .leading, spacing: 18) {
        Picker("Where Alfred lives", selection: Binding(get: { d.alfredHome }, set: { d.alfredHome = $0; d.alfredOnScreen = $0 != .nowhere; d.alfredHiddenUntil = .distantPast })) {
          ForEach(AlfredHome.allCases, id: \.self) { home in Text(home.title).tag(home) }
        }
        MemoryPage()
      }
    }
    case .telegram: scrolled { TelegramPage() }
    case .about: scrolled { AboutPage() }
    }
  }
  private func scrolled<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
    ScrollView {
      content().frame(maxWidth: 560, alignment: .leading).padding(28).frame(maxWidth: .infinity)
    }.scrollIndicators(.never)
  }
}

// MARK: Profile

/// Name and picture, kept on this Mac only. Taken from the Mac's user until changed.
enum Profile {
  static func name(_ saved: String) -> String {
    let trimmed = saved.trimmingCharacters(in: .whitespacesAndNewlines)
    if !trimmed.isEmpty { return trimmed }
    let full = NSFullUserName().trimmingCharacters(in: .whitespacesAndNewlines)
    return full.isEmpty ? "You" : full
  }
  static func initial(_ name: String) -> String { String(name.prefix(1)).uppercased() }
  /// Kept small: it is only ever shown small.
  static func picture(from url: URL) -> Data? {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 192] as CFDictionary)
    else { return nil }
    return NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
  }
}

struct Portrait: View {
  @Environment(Desk.self) private var d
  var size: CGFloat
  var body: some View {
    Group {
      if let data = d.profilePicture, let image = NSImage(data: data) { Image(nsImage: image).resizable().scaledToFill() }
      else {
        Text(Profile.initial(Profile.name(d.profileName))).font(.system(size: size * 0.45, weight: .semibold))
          .foregroundStyle(Theme.onPaper).frame(maxWidth: .infinity, maxHeight: .infinity).background(Theme.paper.opacity(0.85))
      }
    }.frame(width: size, height: size).clipShape(Circle()).accessibilityHidden(true)
  }
}

private struct ProfilePage: View {
  @Environment(Desk.self) private var d
  var body: some View {
    @Bindable var desk = d
    VStack(alignment: .leading, spacing: 18) {
      Title("Profile")
      HStack(spacing: 16) {
        Portrait(size: Look.s(64))
        VStack(alignment: .leading, spacing: 8) {
          Button("Choose a picture…") {
            let panel = NSOpenPanel()
            panel.allowedContentTypes = [.image]
            if panel.runModal() == .OK, let url = panel.url { d.profilePicture = Profile.picture(from: url) }
          }.chip()
          if d.profilePicture != nil { Button("Remove picture") { d.profilePicture = nil }.foregroundStyle(Theme.dim).font(.ui(size: 12)) }
        }
      }
      VStack(alignment: .leading, spacing: 6) {
        Text("Name").font(.ui(size: 12)).foregroundStyle(Theme.dim)
        TextField(Profile.name(""), text: $desk.profileName).textFieldStyle(.plain).padding(.horizontal, 12).frame(height: Look.s(34)).card(10)
      }
      Text("Kept on this Mac. There is no account and nothing is sent anywhere.").font(.ui(size: 12)).foregroundStyle(Theme.dim)
    }
  }
}

private struct Title: View {
  let text: String
  init(_ text: String) { self.text = text }
  var body: some View { Text(text).font(.ui(size: 22, weight: .semibold)).accessibilityAddTraits(.isHeader) }
}

// MARK: Usage

enum UsageWords {
  /// How much of the window's time is gone: the small "now" mark. Unknown windows have none.
  static func now(_ window: LimitWindow, at: Date = .now) -> Double? {
    let name = window.name.lowercased()
    let length: Double? = name.hasPrefix("5h") ? 5 * 3600 : name.hasPrefix("week") ? 7 * 86400 : nil
    guard let length, let reset = window.resetsAt else { return nil }
    let left = Double(reset) / 1000 - at.timeIntervalSince1970
    guard left > 0, left <= length else { return nil }
    return 1 - left / length
  }
  static func name(_ window: LimitWindow) -> String { window.name == "5h" ? "5 hours" : window.name == "week" ? "week" : window.label }
  static func when(_ ms: Int?, now: Date = .now) -> String {
    guard let ms else { return "" }
    let at = Date(timeIntervalSince1970: Double(ms) / 1000)
    guard at > now else { return "" }
    return at.timeIntervalSince(now) < 20 * 3600 ? at.formatted(date: .omitted, time: .shortened) : at.formatted(.dateTime.weekday(.abbreviated))
  }
  /// The limit closest to its end, for the ring and the menu.
  static func tightest(_ limits: [ToolLimit]) -> LimitWindow? { limits.flatMap(\.windows).max { $0.used < $1.used } }
}

/// One bar: how much is used, and where "now" stands in the window.
struct LimitBar: View {
  let title: String
  let detail: String
  let used: Double
  var mark: Double? = nil
  var body: some View {
    VStack(spacing: 5) {
      HStack {
        Text(title).lineLimit(1)
        Spacer(minLength: 8)
        Text(detail).foregroundStyle(Theme.dim).monospacedDigit().lineLimit(1)
      }
      GeometryReader { g in
        ZStack(alignment: .leading) {
          Capsule().fill(Theme.paper.opacity(0.1))
          Capsule().fill(used >= 75 ? Color(red: 0.88, green: 0.66, blue: 0.29) : Theme.paper).frame(width: g.size.width * min(1, max(0, used / 100)))
        }
        // Over the bar, not in it: it is taller and would stretch it.
        .overlay(alignment: .leading) {
          if let mark { Rectangle().fill(Theme.dim).frame(width: 1.5, height: 11).offset(x: g.size.width * mark) }
        }
      }.frame(height: 5)
    }.accessibilityElement(children: .ignore).accessibilityLabel(title).accessibilityValue("\(Int(used)) percent used, \(detail)")
  }
}

private struct UsagePage: View {
  @Environment(Desk.self) private var d
  var body: some View {
    VStack(alignment: .leading, spacing: 22) {
      HStack {
        Title("Usage")
        Spacer()
        AddAccountButton()
      }
      ForEach(AccountLimit.all(d.limits, d.logins)) { a in group(a.title, a.windows, why: a.why) }
    }.task { await d.loadLogins() }
  }
  private func group(_ name: String, _ windows: [LimitWindow], why: String? = nil) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      Text(name).fontWeight(.semibold)
      if windows.isEmpty { Text(why ?? "No reading yet").font(.ui(size: 12)).foregroundStyle(Theme.dim) }
      ForEach(windows, id: \.name) { w in
        LimitBar(title: UsageWords.name(w).capitalized, detail: "\(Int(w.used))%" + (UsageWords.when(w.resetsAt).isEmpty ? "" : ", resets " + UsageWords.when(w.resetsAt)),
                 used: w.used, mark: UsageWords.now(w))
      }
    }
  }
}

// MARK: Appearance, Devices, About

private struct AppearancePage: View {
  @Environment(Desk.self) private var d
  var body: some View {
    VStack(alignment: .leading, spacing: 18) {
      Title("Appearance")
      HStack {
        Text("Size")
        Spacer()
        Button { d.zoom(by: -1) } label: { Image(systemName: "minus").frame(width: 28, height: 28).contentShape(Rectangle()) }.accessibilityLabel("Zoom out")
        Text("\(Int((d.zoom * 100).rounded()))%").monospacedDigit().frame(width: Look.s(48))
        Button { d.zoom(by: 1) } label: { Image(systemName: "plus").frame(width: 28, height: 28).contentShape(Rectangle()) }.accessibilityLabel("Zoom in")
      }
      Divider()
      Toggle("Charcoal and cream", isOn: Binding { d.dial } set: { d.dial = $0 }).disabled(d.cli)
      Toggle("Terminal look", isOn: Binding { d.cli } set: { d.cli = $0 })
    }.toggleStyle(.switch).tint(Theme.dim)
  }
}

private struct DevicesPage: View {
  @Environment(Desk.self) private var d
  var body: some View {
    VStack(alignment: .leading, spacing: 24) {
      Title("Devices")
      if d.demo || LocalCrew.available { PhoneCode() }
      else { Text("Connect the iPhone from the Mac that runs Crew.").foregroundStyle(Theme.dim) }
      SeenDevicesList()
      if d.demo || LocalCrew.available {
        AwayFromHomeRow()
      }
      Divider()
      if d.demo || LocalCrew.available {
        AndroidCard()
        Divider()
      }
      if d.demo || LocalCrew.available {
        ControlMac()
        Divider()
      }
      if let pc = d.hosts.first(where: { $0.device == .windows }) {
        HStack {
          Image(systemName: "desktopcomputer")
          Text(pc.name)
          Spacer()
          Text(d.liveHosts.contains { $0.name == pc.name } ? "Connected" : "Offline").foregroundStyle(Theme.dim)
        }
      } else { ConnectWindows() }
    }
  }
}

private struct AboutPage: View {
  @Environment(Desk.self) private var d
  @State private var checking = false
  @State private var note = ""
  var body: some View {
    let version = d.updateStatus?.currentVersion
    VStack(alignment: .leading, spacing: 12) {
      Title("About")
      Text("Crew" + (version.map { " " + $0 } ?? ""))
      Text("Crew runs Claude Code, Codex and your other coding tools as they are, each with its own sign-in. It is not made by their makers.")
        .foregroundStyle(Theme.dim).fixedSize(horizontal: false, vertical: true)
      if !d.demo && LocalCrew.available {
        HStack(spacing: 10) {
          Button(checking ? "Checking…" : "Check now") {
            Task {
              checking = true
              note = await d.checkAllUpdates()
              checking = false
            }
          }.buttonStyle(.plain).chip().disabled(checking)
          if d.updateStatus?.available != nil {
            Button("Update") { Task { await d.openUpdate() } }.buttonStyle(.plain).chip()
          }
        }
        if !note.isEmpty {
          Text(note).font(.ui(size: 12)).foregroundStyle(Theme.dim).fixedSize(horizontal: false, vertical: true)
        } else if let status = d.updateStatus, !status.error.isEmpty {
          Text(status.error).font(.ui(size: 12)).foregroundStyle(Theme.orange).fixedSize(horizontal: false, vertical: true)
        }
        Text("Updates come only from published GitHub Releases. Nothing about you is sent.")
          .font(.ui(size: 12)).foregroundStyle(Theme.dim).fixedSize(horizontal: false, vertical: true)
        Text("Your tools").font(.ui(size: 14, weight: .semibold)).padding(.top, 4)
        ForEach(d.toolUpdateStatus?.tools ?? []) { tool in
          HStack {
            Text(tool.name)
            Spacer()
            Text(tool.version ?? "Version not known").foregroundStyle(Theme.dim)
            if tool.available || tool.status == "Newest version not known" {
              if tool.status == "Newest version not known" {
                Text(tool.status).foregroundStyle(Theme.dim)
              }
              Button("Update") {
                Task { let message = await d.updateTool(tool.id); if !message.isEmpty { note = message } }
              }.buttonStyle(.plain).chip()
            } else { Text(tool.status).foregroundStyle(Theme.dim) }
          }
        }
      }
      Text("Licences of what Crew builds on are in the THIRD_PARTY files.").font(.ui(size: 12)).foregroundStyle(Theme.dim)
    }
  }
}

// MARK: The corner

/// Bottom left: you, with a small ring for the tightest limit.
struct PersonButton: View {
  @Environment(Desk.self) private var d
  @State private var open = false
  var body: some View {
    let tight = UsageWords.tightest(d.limits)
    Button { open.toggle() } label: {
      HStack(spacing: 10) {
        Portrait(size: Look.s(24))
        Text(Profile.name(d.profileName)).lineLimit(1)
        Spacer(minLength: 8)
        if let tight {
          ZStack {
            Circle().stroke(Theme.paper.opacity(0.15), lineWidth: 2.5)
            Circle().trim(from: 0, to: min(1, tight.used / 100))
              .stroke(tight.used >= 75 ? Color(red: 0.88, green: 0.66, blue: 0.29) : Theme.paper, style: .init(lineWidth: 2.5, lineCap: .round)).rotationEffect(.degrees(-90))
          }.frame(width: 13, height: 13)
        }
      }.padding(.horizontal, 10).frame(height: Look.s(38)).contentShape(Rectangle())
    }.accessibilityLabel(Profile.name(d.profileName) + ", menu").accessibilityValue(tight.map { "\(Int($0.used)) percent of the tightest limit used" } ?? "")
      .popover(isPresented: $open, arrowEdge: .top) {
        VStack(spacing: 2) {
          row("Settings", "gearshape", "⌘ ,") { d.settings = .profile }
          row("Accounts", "person.2", d.logins.isEmpty ? "" : "\(d.logins.count)") { d.settings = .accounts }
          row("Usage", "gauge.with.needle", tight.map { "\(Int($0.used))%" + (UsageWords.when($0.resetsAt).isEmpty ? "" : ", " + UsageWords.when($0.resetsAt)) } ?? "") { d.settings = .usage }
          row("Connect iPhone", "iphone", "") { d.settings = .devices }
          row("Help", "questionmark.circle", "") { d.settings = .about }
        }.padding(8).frame(width: Look.s(240)).font(.ui(size: 13)).foregroundStyle(Theme.paper).background(Theme.raised)
          .buttonStyle(QuietButton()).task { await d.loadLogins() }
      }
  }
  private func row(_ title: String, _ icon: String, _ detail: String, _ go: @escaping () -> Void) -> some View {
    Button { open = false; go() } label: {
      HStack(spacing: 10) {
        Image(systemName: icon).frame(width: Look.s(17))
        Text(title)
        Spacer()
        Text(detail).font(.ui(size: 11.5)).foregroundStyle(Theme.dim)
      }.padding(.horizontal, 10).frame(height: Look.row).contentShape(Rectangle())
    }
  }
}

extension Desk {
  func loadLogins() async {
    if demo { if snapshot != "settings-accounts" { logins = AccountsPage.sample.accounts }; return }
    if let found = try? await client?.logins() { logins = found.accounts }
  }
  /// Where a chat runs, when not here: the sign at the end of its line.
  func elsewhere(_ a: Agent) -> (icon: String, name: String, offline: Bool)? {
    if a.where == "cloud" || a.machine == "Cloud" { return ("cloud", "In the cloud", false) }
    let other = state.machines.dropFirst().first { $0.name == a.machine }
    guard a.where == "pc" || other != nil else { return nil }
    return ("desktopcomputer", "On " + a.machine, a.offline == true || other?.connected == false)
  }
}


// MARK: Struggles

/// What /v1/struggles answers: a short count of what went wrong and the person's own words.
struct StrugglesAnswer: Decodable {
  struct Line: Decodable, Identifiable { let id, text: String }
  struct Week: Decodable { let count: Int; let show: Bool; let text: String }
  let count: Int
  let header, text: String
  let lines: [Line]
  let weekly: Week
  let version, system: String
}

/// The list on this Mac, what the person wrote, and sending it only when they choose.
private struct StrugglesPage: View {
  @Environment(Desk.self) private var d
  @State private var data: StrugglesAnswer?
  @State private var draft = ""
  @State private var error = ""
  @State private var busy = false
  @FocusState private var typing: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Title("Struggles")
      Text("A small list of what went wrong, to show whoever set up Crew for you. It keeps counts of failures and whatever you write here. Never chats, prompts, paths, names or files. Nothing is sent unless you send it.")
        .foregroundStyle(Theme.dim).fixedSize(horizontal: false, vertical: true)
      if let data {
        if data.lines.isEmpty {
          Text("Nothing recorded.").foregroundStyle(Theme.dim)
        } else {
          VStack(alignment: .leading, spacing: 8) {
            ForEach(data.lines) { line in
              HStack(alignment: .top, spacing: 10) {
                Text(line.text).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                Button("Remove") { Task { await change(["do": "remove", "id": line.id]) } }
                  .buttonStyle(.plain).font(.ui(size: 12)).foregroundStyle(Theme.dim)
              }
            }
          }
        }
        HStack(spacing: 8) {
          TextField("Something annoying? Write it here.", text: $draft)
            .textFieldStyle(.plain).focused($typing).onSubmit { add() }
            .padding(.horizontal, 10).frame(height: Look.s(32)).card(8)
          Button("Add") { add() }.buttonStyle(.plain).chip().disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        Text("Your words are kept on this Mac only. Mail addresses, links, paths and secrets are hidden as you type.")
          .font(.ui(size: 12)).foregroundStyle(Theme.dim).fixedSize(horizontal: false, vertical: true)
        if !error.isEmpty {
          Text(error).font(.ui(size: 12)).foregroundStyle(Theme.orange).fixedSize(horizontal: false, vertical: true)
        }
        Divider().padding(.vertical, 4)
        HStack(spacing: 10) {
          if data.count > 0 { Text("\(data.count) noted").font(.ui(size: 12)).foregroundStyle(Theme.dim) }
          Spacer(minLength: 8)
          if data.count > 0 {
            Button("Clear all") { Task { await change(["do": "clear"]) } }.buttonStyle(.plain).chip()
            Button("Fix these") {
              let text = data.text
              d.type(text, in: Fresh.key)
              if let crew = d.projects.first(where: { $0.name.caseInsensitiveCompare("Crew") == .orderedSame }) { d.fresh(crew) } else { d.fresh() }
              d.settings = nil
            }.buttonStyle(.plain).chip().help("Write this report in a new chat in the Crew project")
            ShareLink(item: data.text) { Label("Send…", systemImage: "square.and.arrow.up") }.buttonStyle(.plain).chip()
            Button("Sent") { Task { await change(["do": "sent"]) } }.buttonStyle(.plain).chip().help("Clear the list now that you sent it")
          } else {
            ShareLink(item: data.text) { Label("Share", systemImage: "square.and.arrow.up") }.buttonStyle(.plain).chip()
              .disabled(true)
          }
        }.disabled(busy)
      } else if error.isEmpty {
        ProgressView().controlSize(.small)
      } else {
        Text(error).font(.ui(size: 12)).foregroundStyle(Theme.orange)
        Button("Try again") { Task { await load() } }.buttonStyle(.plain).chip()
      }
    }.task { await load() }
  }

  private func add() {
    let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty, !busy, let client = d.client else { return }
    draft = ""
    Task {
      busy = true
      defer { busy = false }
      do { data = try await client.post("v1/struggles", json: ["do": "add", "text": text]); error = "" }
      catch { self.error = error.localizedDescription }
    }
  }

  private func change(_ body: [String: String]) async {
    guard !busy, let client = d.client else { error = "Connect to Crew on this Mac first."; return }
    busy = true
    defer { busy = false }
    do { data = try await client.post("v1/struggles", json: body); error = "" }
    catch { self.error = error.localizedDescription }
  }

  private func load() async {
    guard let client = d.client else { error = "Connect to Crew on this Mac first."; return }
    do { data = try await client.get("v1/struggles"); error = "" }
    catch { self.error = error.localizedDescription }
  }
}

/// The quiet line above the field at the start of a new chat. At most once a week; Send shares, Later hides it.
struct StrugglesWeekLine: View {
  @Environment(Desk.self) private var d
  @State private var data: StrugglesAnswer?

  var body: some View {
    Group {
      if let data, data.weekly.show, data.count > 0 {
        HStack(spacing: 10) {
          Text(data.weekly.text).font(.ui(size: 12)).foregroundStyle(Theme.dim).fixedSize(horizontal: false, vertical: true)
          Spacer(minLength: 8)
          ShareLink(item: data.text) { Text("Send").font(.ui(size: 12, weight: .medium)) }.buttonStyle(.plain)
          Button("Later") { Task { await later() } }.buttonStyle(.plain).font(.ui(size: 12)).foregroundStyle(Theme.dim)
            .help("Hide this for a week")
        }.padding(.horizontal, 12).padding(.vertical, 8).card(10)
      }
    }.task { await load() }
  }

  private func load() async {
    guard !d.demo, let client = d.client else { return }
    data = try? await client.get("v1/struggles")
  }

  private func later() async {
    guard let client = d.client else { return }
    data = try? await client.post("v1/struggles", json: ["do": "later"])
  }
}
