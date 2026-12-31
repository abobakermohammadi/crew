// Settings, in the same sections as the Mac's (desktop/Sources/Settings.swift).
import SwiftUI
import UserNotifications
import WatchConnectivity

enum SettingsPage: String, CaseIterable, Identifiable {
    case accounts, usage, struggles, plugins, mac, devices, away, appearance, notifications, alfred, about
    var id: String { rawValue }
    static let groups: [[SettingsPage]] = [[.accounts, .usage, .struggles, .plugins], [.mac, .devices, .away], [.appearance, .notifications], [.alfred, .about]]
    var title: String {
        switch self {
        case .mac: "This Mac"
        case .plugins: "Connectors and plugins"
        case .away: AwayAddressRule.title
        default: rawValue.capitalized
        }
    }
    var icon: String {
        switch self {
        case .accounts: "person.2"
        case .usage: "gauge.with.needle"
        case .struggles: "exclamationmark.bubble"
        case .mac: "desktopcomputer"
        case .plugins: "powerplug"
        case .devices: "iphone"
        case .away: "globe"
        case .appearance: "circle.lefthalf.filled"
        case .notifications: "bell"
        case .alfred: "cloud"
        case .about: "info.circle"
        }
    }
}

struct CleanSettings: View {
    var clean = CleanModel.shared
    @Environment(\.dismiss) private var dismiss
    @State private var path: [SettingsPage] = []

    var body: some View {
        NavigationStack(path: $path) {
            List {
                ForEach(SettingsPage.groups, id: \.self) { group in
                    Section {
                        ForEach(group) { page in
                            NavigationLink(value: page) { Label(page.title, systemImage: page.icon).frame(minHeight: 32) }
                        }
                    }
                }
            }
            .safeAreaInset(edge: .top, spacing: 0) { CleanBanner().padding(.horizontal, 20) }
            .font(Dial.text(.callout))
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .navigationDestination(for: SettingsPage.self) { page in
                destination(page).navigationTitle(page.title).navigationBarTitleDisplayMode(.inline)
            }
        }
        .onAppear {
            if let page = clean.settingsPage {
                clean.settingsPage = nil
                path = [page]
            }
        }
    }

    @ViewBuilder private func destination(_ page: SettingsPage) -> some View {
        switch page {
        case .accounts: CleanAccounts()
        case .usage: UsageSettings()
        case .struggles: StrugglesSettings()
        case .plugins: CleanPlugins()
        case .mac: MacSettings()
        case .devices: DeviceSettings(close: { dismiss() })
        case .away: CleanAway(onPairAgain: { dismiss(); model.unpair() })
        case .appearance: Form { Section("Look") { CleanStylePicker() } }
        case .notifications: NotificationSettings()
        case .alfred: AlfredSettings()
        case .about: AboutSettings()
        }
    }
}

/// Every account of every tool, then the numbers.
private struct UsageSettings: View {
    var clean = CleanModel.shared
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 26) {
                CleanBanner()
                UsageList()
                StatsCard().cleanCard()
            }
            .padding(18)
        }
        .background(Dial.page.ignoresSafeArea())
        .refreshable { await clean.refreshUsage() }
        .task { await clean.refreshUsage() }
    }
}

/// The Mac's health, its screen, and where Claude asks.
private struct MacSettings: View {
    var model = AppModel.shared
    var clean = CleanModel.shared
    @State private var screen: ScreenRequest?
    @State private var health: String?
    @State private var changingAway = false
    @State private var error: String?

    private var machines: [String] {
        let known = model.state.machines.map(\.name)
        return known + (clean.health?.machines.map(\.name) ?? []).filter { !known.contains($0) }
    }

    var body: some View {
        Form {
            Section("Health") {
                if clean.health == nil {
                    Text(clean.healthError ?? "Your Mac has not answered yet.").foregroundStyle(Clean.dim)
                    Button("Try again") { Task { await clean.refreshHealth() } }
                }
                ForEach(machines, id: \.self) { name in
                    Button { health = name } label: { LabeledContent(name, value: "Open") }
                }
            }
            Section {
                Button("Control my Mac", systemImage: "cursorarrow.rays") {
                    screen = ScreenRequest(machine: model.state.machines.first { $0.connected }?.name ?? "Mac")
                }
            } footer: {
                Text("See its screen and use it from here.")
            }
            Section {
                Toggle(changingAway ? "Switching…" : "Ask me here", isOn: Binding { model.state.away } set: { setAway($0) })
                    .disabled(changingAway || model.link != .live)
                CleanError(text: error)
            } footer: {
                Text(model.link != .live ? "This needs your Mac to answer."
                     : model.state.away ? "On: Claude asks here (iPhone and Watch) instead of on the Mac."
                     : "Off: Claude asks on the Mac. Nothing to approve shows up here.")
            }
        }
        .task { await clean.refreshHealth() }
        .fullScreenCover(item: $screen) { ScreenView(machine: $0.machine, reason: $0.reason) }
        .sheet(isPresented: Binding { health != nil } set: { if !$0 { health = nil } }) {
            if let health { CleanHealthSheet(name: health).presentationBackground(Dial.page) }
        }
    }

    private func setAway(_ on: Bool) {
        changingAway = true
        error = nil
        Task {
            defer { changingAway = false }
            do { try await model.setAway(on) } catch { self.error = error.localizedDescription }
        }
    }
}

/// What is connected, in plain words.
private struct DeviceSettings: View {
    var close: () -> Void
    var model = AppModel.shared
    @State private var confirm = false

    private var live: Bool { model.demo || model.link == .live }

    private var mac: String {
        if live { return "Connected" }
        switch model.link {
        case .unpaired: return "Not paired"
        case .connecting: return "Connecting…"
        case .offline(let why): return why
        case .live: return "Connected"
        }
    }

    private var windows: String {
        guard live else { return "Unknown until your Mac answers" }
        guard let pc = model.state.machines.first(where: { $0.name.localizedCaseInsensitiveContains("windows") || $0.name.localizedCaseInsensitiveContains("pc") })
        else { return "Not set up. Add it on your Mac." }
        return pc.connected ? "Connected" : pc.note ?? "Not connected"
    }

    private var watch: String {
        guard WCSession.isSupported(), WCSession.default.activationState == .activated else { return "Unknown" }
        let session = WCSession.default
        return !session.isPaired ? "No Watch paired with this iPhone" : !session.isWatchAppInstalled ? "Install Crew from the Watch app" : "Installed"
    }

    var body: some View {
        Form {
            Section("Devices") {
                row("Mac", mac)
                row("Windows PC", windows)
                row("Apple Watch", watch)
                ForEach(model.state.machines.filter { !$0.name.localizedCaseInsensitiveContains("mac") && !$0.name.localizedCaseInsensitiveContains("windows") && !$0.name.localizedCaseInsensitiveContains("pc") }, id: \.name) {
                    row($0.name, $0.connected ? "Connected" : $0.note ?? "Not connected")
                }
            }
            if let at = model.lastUpdate {
                Section { row("Last news", at.formatted(date: .omitted, time: .shortened)) }
            }
            Section {
                NavigationLink(value: SettingsPage.away) {
                    Label(AwayAddressRule.title, systemImage: "globe")
                }
            } footer: {
                Text("At home Crew works on the same Wi-Fi without it.")
            }
            Section {
                Button("Pair again", role: .destructive) { confirm = true }.disabled(model.demo)
            } footer: {
                Text("Forgets this Mac, then you scan its code again.")
            }
        }
        .confirmationDialog("Unpair from your Mac? You will need to scan the code again.", isPresented: $confirm, titleVisibility: .visible) {
            Button("Unpair", role: .destructive) { close(); model.unpair() }
        }
    }

    private func row(_ name: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(name)
            Text(value).font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
        }
        .accessibilityElement(children: .combine)
    }
}

private struct NotificationSettings: View {
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase
    @State private var permission = UNAuthorizationStatus.notDetermined

    var body: some View {
        Form {
            Section {
                switch permission {
                case .notDetermined:
                    Button("Turn on notifications") {
                        Task {
                            await Notifications.enable()
                            permission = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
                        }
                    }
                case .denied:
                    Button("Notifications are off: open Settings") {
                        if let url = URL(string: UIApplication.openNotificationSettingsURLString) { openURL(url) }
                    }
                default:
                    Text("Notifications allowed")
                }
            } footer: {
                Text("Alerts while Crew is closed need Apple push set up on your Mac's gateway. Until then, open Crew to see what's new.")
            }
        }
        .task(id: scenePhase) { permission = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus }
    }
}

private struct AlfredSettings: View {
    @Environment(\.dismiss) private var dismiss
    var clean = CleanModel.shared
    @State private var memory = false
    var body: some View {
        Form {
            Section {
                Button("What Alfred knows", systemImage: "brain") { memory = true }
                Button("Show me around again", systemImage: "arrow.counterclockwise") {
                    dismiss()
                    clean.openWelcomeTour()
                }
            } footer: {
                Text("Read what he knows, correct or forget it, or take the welcome tour again.")
            }
        }
        .sheet(isPresented: $memory) { CleanMemory { _ in memory = false } }
    }
}

private struct AboutSettings: View {
    private func info(_ key: String) -> String { Bundle.main.object(forInfoDictionaryKey: key) as? String ?? "–" }
    var body: some View {
        Form {
            LabeledContent("Version", value: info("CFBundleShortVersionString"))
            LabeledContent("Build", value: info("CFBundleVersion"))
        }
    }
}


/// What went wrong, the person's own words, and sending only when they choose. Kept on the Mac.
private struct StrugglesAnswer: Decodable {
    struct Line: Decodable, Identifiable { let id, text: String }
    struct Week: Decodable { let count: Int; let show: Bool; let text: String }
    let count: Int
    let header, text: String
    let lines: [Line]
    let weekly: Week
    let version, system: String
}

private struct StrugglesSettings: View {
    @State private var data: StrugglesAnswer?
    @State private var draft = ""
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        List {
            if let error {
                Section { CleanError(text: error); Button("Try again") { Task { await load() } }.disabled(busy) }
            }
            if let data {
                Section("What went wrong") {
                    if data.lines.isEmpty { Text("Nothing recorded.").foregroundStyle(Clean.dim) }
                    ForEach(data.lines) { line in
                        HStack(alignment: .top, spacing: 10) {
                            Text(line.text).font(Dial.text(.callout))
                            Spacer(minLength: 8)
                            Button("Remove") { Task { await change(["do": "remove", "id": line.id]) } }
                                .font(Dial.text(.footnote)).foregroundStyle(Clean.dim).buttonStyle(.plain).disabled(busy)
                        }
                    }
                }
                Section {
                    TextField("Something annoying? Write it here.", text: $draft, axis: .vertical)
                        .lineLimit(1...4).font(Dial.text(.callout))
                    Button("Add") {
                        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
                        guard !text.isEmpty else { return }
                        draft = ""
                        Task { await change(["do": "add", "text": text]) }
                    }.disabled(busy || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                } footer: {
                    Text("Kept on your Mac only. Mail addresses, links, paths and secrets are hidden. Never chats, prompts, names or files.")
                }
                Section {
                    Text(data.count == 1 ? "1 thing noted" : "\(data.count) things noted").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                }
                if data.count > 0 {
                    Section {
                        ShareLink(item: data.text) { Label("Send", systemImage: "square.and.arrow.up").font(Dial.text(.callout)) }
                        Button("Sent, clear the list") { Task { await change(["do": "sent"]) } }.disabled(busy)
                        Button("Later") { Task { await change(["do": "later"]) } }.disabled(busy)
                        Button("Clear all", role: .destructive) { Task { await change(["do": "clear"]) } }.disabled(busy)
                    } footer: {
                        Text("Nothing is sent unless you send it.")
                    }
                }
            } else if error == nil {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .font(Dial.text(.callout))
        .task { await load() }
        .refreshable { await load() }
    }

    private func load() async {
        do {
            guard let client = CrewStore.shared.client else { throw CrewError(message: "Not paired with your Mac.") }
            data = try await client.get("v1/struggles")
            error = nil
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func change(_ body: [String: String]) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            guard let client = CrewStore.shared.client else { throw CrewError(message: "Not paired with your Mac.") }
            data = try await client.post("v1/struggles", json: body)
            error = nil
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }
}
