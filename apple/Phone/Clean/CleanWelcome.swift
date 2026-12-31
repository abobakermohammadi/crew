import SwiftUI

/// Alfred's first-run welcome talk on iPhone. Presented over the app; skipping never blocks anything.
struct CleanWelcome: View {
    @Binding var path: [String]
    @Binding var tab: CleanTab
    var model = AppModel.shared
    var clean = CleanModel.shared
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var payload: WelcomePayload?
    @State private var talk = WelcomeTalk()
    @State private var nameDraft = ""
    @State private var loading = false
    @State private var error: String?
    @State private var busySignIn = false
    @FocusState private var nameFocus: Bool

    private var mood: AlfredState {
        if talk.typing || loading { return .thinking }
        if talk.stage == .topics && !talk.askedTopics.isEmpty { return .replying }
        return .idle
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if loading && payload == nil {
                    VStack(spacing: 12) {
                        ProgressView()
                        Text("Waking Alfred…").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if let error, payload == nil {
                    VStack(spacing: 14) {
                        CleanError(text: error)
                        ButtonRow {
                            Button("Try again") { Task { await load() } }.buttonStyle(CleanButtonStyle())
                            Button("Skip") { finish(skip: true) }.buttonStyle(CleanButtonStyle(primary: true))
                        }
                    }
                    .padding(24)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if let payload {
                    ScrollViewReader { proxy in
                        ScrollView {
                            VStack(alignment: .leading, spacing: 14) {
                                ForEach(talk.entries) { entry in entryRow(entry, payload: payload).id(entry.id) }
                                if talk.typing { Dots().padding(.vertical, 4).id("typing") }
                                Color.clear.frame(height: 1).id("bottom")
                            }
                            .padding(.horizontal, 20)
                            .padding(.vertical, 16)
                            .contentShape(Rectangle())
                            .onTapGesture { talk.revealAll() }
                        }
                        .onChange(of: talk.entries.count) {
                            withAnimation(still ? nil : Clean.ink) { proxy.scrollTo("bottom", anchor: .bottom) }
                        }
                        .onChange(of: talk.typing) {
                            withAnimation(still ? nil : Clean.ink) { proxy.scrollTo("bottom", anchor: .bottom) }
                        }
                    }
                    controls(payload)
                        .padding(.horizontal, 18)
                        .padding(.vertical, 12)
                        .background(Dial.page)
                }
            }
            .background(Dial.page.ignoresSafeArea())
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    HStack(spacing: 8) {
                        AlfredView(state: mood, size: 32, lowPower: false, compact: true)
                        Text("Alfred").font(Clean.title(.headline))
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityAddTraits(.isHeader)
                }
                ToolbarItem(placement: .cancellationAction) {
                    Button("Skip") { finish(skip: true) }
                        .accessibilityHint("Closes the welcome tour")
                }
            }
        }
        .task { await load() }
        .task(id: talk.pending.count) {
            guard !still, talk.typing else { return }
            try? await Task.sleep(for: .milliseconds(420))
            guard !Task.isCancelled else { return }
            _ = talk.revealNext()
        }
    }

    @ViewBuilder private func entryRow(_ entry: WelcomeEntry, payload: WelcomePayload) -> some View {
        switch entry.kind {
        case .alfred(let text):
            Text(text).font(Dial.text(.body)).foregroundStyle(Dial.ink)
                .frame(maxWidth: .infinity, alignment: .leading)
        case .you(let text):
            YouBubble(text: text)
        case .tools:
            toolsCard(payload)
        case .preview(let topic):
            VStack(alignment: .leading, spacing: 10) {
                CleanTopicPreview(topic: topic)
                if let label = topic.showLabel, let target = topic.target {
                    Button(label) { finish(skip: false, target: target) }
                        .buttonStyle(CleanButtonStyle())
                }
            }
        }
    }

    private func toolsCard(_ payload: WelcomePayload) -> some View {
        VStack(spacing: 8) {
            ForEach(payload.tools) { tool in
                HStack(spacing: 12) {
                    Creature(kind: AgentKind(rawValue: tool.id == "agy" ? "antigravity" : tool.id) ?? .other, color: Dial.ink)
                        .frame(width: 22, height: 18)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(tool.name).font(Dial.text(.callout).weight(.semibold))
                        Text(!tool.installed ? "Not installed on your Mac" : tool.signedIn == false ? "Not signed in yet" : "Ready")
                            .font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                    }
                    Spacer(minLength: 8)
                    if tool.installed && tool.signedIn == false && (tool.id == "codex" || tool.id == "claude") {
                        Button("Sign in") { Task { await signIn(tool.id) } }
                            .buttonStyle(CleanButtonStyle(primary: true))
                            .disabled(busySignIn)
                    }
                }
                .cleanCard(padding: 12, radius: 16)
            }
        }
    }

    @ViewBuilder private func controls(_ payload: WelcomePayload) -> some View {
        if !talk.typing {
            switch talk.stage {
            case .intro:
                VStack(spacing: 10) {
                    TextField("", text: $nameDraft, prompt: Text(payload.askName).foregroundStyle(Clean.dim))
                        .focused($nameFocus)
                        .padding(.horizontal, 14).frame(minHeight: 44)
                        .background(Dial.box, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .submitLabel(.continue)
                        .onSubmit { submitName(payload) }
                    Button("Keep going") { submitName(payload) }
                        .buttonStyle(CleanButtonStyle(primary: true))
                        .environment(\.wideButtons, true)
                }
                .onAppear { nameFocus = true }
            case .tools:
                VStack(spacing: 8) {
                    Button("What can Crew do?") { talk.goTopics(payload.promptTopic, reducedMotion: still) }
                        .buttonStyle(CleanButtonStyle(primary: true))
                        .environment(\.wideButtons, true)
                    Button(payload.doneChoice) { talk.finishPrompt(payload.doneChoice, reducedMotion: still) }
                        .buttonStyle(CleanButtonStyle())
                        .environment(\.wideButtons, true)
                }
            case .topics:
                VStack(spacing: 8) {
                    RoomFlow(spacing: 8) {
                        ForEach(payload.topics) { topic in
                            Button(topic.label) { talk.pickTopic(topic, reducedMotion: still) }
                                .buttonStyle(CleanButtonStyle())
                                .opacity(talk.askedTopics.contains(topic.id) ? 0.72 : 1)
                        }
                    }
                    Button(payload.doneChoice) { talk.finishPrompt(payload.doneChoice, reducedMotion: still) }
                        .buttonStyle(CleanButtonStyle(primary: true))
                        .environment(\.wideButtons, true)
                }
            case .closing:
                VStack(spacing: 8) {
                    Button(payload.firstStep) { finish(skip: false, prefill: payload.firstStep) }
                        .buttonStyle(CleanButtonStyle(primary: true))
                        .environment(\.wideButtons, true)
                    Button("Just open Crew") { finish(skip: false) }
                        .buttonStyle(CleanButtonStyle())
                        .environment(\.wideButtons, true)
                }
            }
        }
    }

    private func submitName(_ payload: WelcomePayload) {
        let clean = WelcomeRule.cleanName(nameDraft)
        nameDraft = clean
        if !clean.isEmpty, !model.demo, let client = CrewStore.shared.client {
            Task { _ = try? await client.welcomeAction("name", device: "iphone", name: clean) }
        }
        talk.submitName(clean, toolsSummary: payload.toolsSummary, reducedMotion: still)
    }

    private func signIn(_ tool: String) async {
        guard !model.demo, let client = CrewStore.shared.client else { return }
        busySignIn = true
        defer { busySignIn = false }
        _ = try? await client.logins(LoginChange(what: "add", tool: tool))
    }

    private func load() async {
        loading = true
        error = nil
        defer { loading = false }
        if model.demo {
            let demoTools = [
                WelcomeTool(id: "codex", name: "Codex", installed: true, signedIn: true, ready: true),
                WelcomeTool(id: "claude", name: "Claude Code", installed: true, signedIn: true, ready: true),
                WelcomeTool(id: "antigravity", name: "Antigravity", installed: false, signedIn: false, ready: false),
            ]
            if let url = WelcomeRule.locateHelloJSON(),
               let data = try? Data(contentsOf: url),
               let loaded = WelcomeRule.decodeTopicsJSON(data, device: "iphone", tools: demoTools) {
                payload = loaded
                talk.start(loaded, reducedMotion: still)
                return
            }
            let fallback = WelcomePayload(
                status: "welcome", seen: false, existing: false, replay: false, name: "", metDay: nil, device: "iphone",
                greeting: "Hi, I'm Alfred. I look after your crew.",
                intro: ["I keep track of your coding tools, what they are doing, and when something needs your yes.",
                        "Before we start, what should I call you?"],
                askName: "Your name (optional)",
                promptTopic: "What do you want to know?",
                doneChoice: "That's enough, let's start",
                firstStep: "Tell me what you want to make",
                quietLine: "I'm Alfred — I look after your crew. Say /tour anytime.",
                toolsSummary: WelcomeRule.summarizeTools(demoTools),
                tools: demoTools,
                topics: [
                    WelcomeTopic(id: "chats", label: "Chats with your agents", preview: "chats",
                                 sentences: ["Start a chat from anywhere, read replies cleanly, or dictate a message with your voice."],
                                 showLabel: "Show me", target: "new"),
                    WelcomeTopic(id: "limits", label: "What I cannot do", preview: "limits",
                                 sentences: ["I never read your passwords, sign into websites for you, or spend money without you."],
                                 showLabel: nil, target: nil),
                ]
            )
            payload = fallback
            talk.start(fallback, reducedMotion: still)
            return
        }
        guard let client = CrewStore.shared.client else { error = "Not paired with your Mac."; return }
        do {
            let loaded = try await client.welcome(device: "iphone", replay: clean.welcomeReplay)
            payload = loaded
            nameDraft = loaded.name
            talk.start(loaded, reducedMotion: still)
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func finish(skip: Bool, prefill: String? = nil, target: String? = nil) {
        clean.finishWelcome(skip: skip, name: nameDraft)
        dismiss()
        if let prefill, !prefill.isEmpty {
            clean.sheet = .newChat(clean.projects?.projects.first, task: prefill)
            return
        }
        if let target {
            switch target {
            case "new": clean.sheet = .newChat(clean.projects?.projects.first, task: "")
            case "rooms":
                if let first = RoomsModel.shared.list?.first { path = [RoomRoute.open(first.id)] }
                else { tab = .home }
            case "work": path = [CleanThreads.everywhere]
            case "accounts": clean.settingsPage = .accounts; clean.sheet = .settings
            case "plugins": clean.settingsPage = .plugins; clean.sheet = .settings
            case "devices": clean.settingsPage = .devices; clean.sheet = .settings
            case "struggles": clean.settingsPage = .struggles; clean.sheet = .settings
            default: tab = .home
            }
        }
    }
}

private struct CleanTopicPreview: View {
    var model = AppModel.shared
    var clean = CleanModel.shared
    let topic: WelcomeTopic

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            switch topic.preview {
            case "chats":
                Text("Chats").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                let list = model.state.leads.filter { !$0.isChief }.prefix(2)
                if list.isEmpty {
                    row(.claude, "Claude Code", "Ready")
                    row(.codex, "Codex", "Ready")
                } else {
                    ForEach(Array(list)) { a in row(a.kind, a.title, a.state.cleanLabel) }
                }
            case "rooms":
                Text(RoomsModel.shared.list?.first?.title ?? "Living board").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                HStack(spacing: 8) {
                    lane("Now", "Lead", "Planning")
                    lane("Check", "Reviewer", "Tests")
                    lane("Done", "Builder", "Saved")
                }
            case "safety":
                Text("Ask before running").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                Text("swift test --filter OfflineTests").font(.system(.footnote, design: .monospaced))
                    .padding(8).frame(maxWidth: .infinity, alignment: .leading)
                    .background(Dial.page, in: RoundedRectangle(cornerRadius: 8))
                HStack {
                    Text("Full command shown").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                    Spacer()
                    Text("Decline").font(Dial.text(.footnote)).padding(.horizontal, 10).padding(.vertical, 4).background(Dial.raised, in: Capsule())
                    Text("Allow").font(Dial.text(.footnote).weight(.semibold)).foregroundStyle(Dial.page).padding(.horizontal, 10).padding(.vertical, 4).background(Dial.ink, in: Capsule())
                }
            case "accounts":
                Text("Accounts & limits").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                if let tools = clean.limits?.tools, !tools.isEmpty {
                    ForEach(tools.prefix(2)) { t in
                        row(AgentKind(rawValue: t.id.lowercased()) ?? .other, t.id, t.windows.first.map { "\(Int($0.used))%" } ?? "Ready")
                    }
                } else {
                    row(.codex, "Codex", "5h · Ready")
                    row(.claude, "Claude", "5h · Ready")
                }
            case "connectors":
                Text("Shared across agents").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                RoomFlow(spacing: 6) {
                    ForEach(["GitHub", "Notion", "Linear", "Slack"], id: \.self) { name in
                        Text(name).font(Dial.text(.footnote)).padding(.horizontal, 10).padding(.vertical, 4)
                            .background(Dial.page, in: Capsule())
                    }
                }
            case "devices":
                Text("Your devices").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                RoomFlow(spacing: 6) {
                    ForEach(["Mac", "iPhone", "Apple Watch", "Tailscale"], id: \.self) { name in
                        Text(name).font(Dial.text(.footnote)).padding(.horizontal, 10).padding(.vertical, 4)
                            .background(Dial.page, in: Capsule())
                    }
                }
            case "sharing":
                Text("Private notes & updates").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                plain("Struggles", "Secrets hidden locally")
                plain("Mac updates", "Checked on your Mac")
            default:
                Text("Boundaries").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                plain("Passwords & logins", "Never read or stored")
                plain("Missing tools", "Never guessed")
            }
        }
        .cleanCard(padding: 12, radius: 16)
    }

    private func row(_ kind: AgentKind, _ title: String, _ detail: String) -> some View {
        HStack(spacing: 8) {
            Creature(kind: kind, color: Dial.ink).frame(width: 18, height: 14)
            Text(title).font(Dial.text(.subheadline)).lineLimit(1)
            Spacer()
            Text(detail).font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
        }
    }

    private func plain(_ title: String, _ detail: String) -> some View {
        HStack {
            Text(title).font(Dial.text(.subheadline))
            Spacer()
            Text(detail).font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
        }
    }

    private func lane(_ title: String, _ who: String, _ doing: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(Dial.text(.caption2)).foregroundStyle(Clean.dim)
            VStack(alignment: .leading, spacing: 2) {
                Text(who).font(Dial.text(.caption).weight(.semibold))
                Text(doing).font(Dial.text(.caption2)).foregroundStyle(Clean.dim)
            }
            .padding(6).frame(maxWidth: .infinity, alignment: .leading)
            .background(Dial.page, in: RoundedRectangle(cornerRadius: 8))
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
}
