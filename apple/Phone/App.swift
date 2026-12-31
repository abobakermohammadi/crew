import SwiftUI
import WidgetKit

@main struct CrewApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    var body: some Scene { WindowGroup { RootView() } }
}

struct RootView: View {
    var model = AppModel.shared
    /// "clean" (the default) or "cli". Everything works in both.
    @AppStorage("style") private var style = "clean"
    @Environment(\.scenePhase) private var scenePhase
    @State private var path: [String] = []
    @State private var tab = CrewTab.crew
    @State private var chosen: PaletteAction?
    @State private var showSettings = false
    /// Only the CLI style shows boot lines; the clean one reads nothing extra before its first frame.
    @State private var booting = UserDefaults.standard.string(forKey: "style") == "cli" && !AppModel.shared.booted && PairingStore.load() != nil
    @Namespace private var zoom
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var incoming: Pairing?
    @State private var error: String?

    var body: some View {
        SwiftUI.Group {
            if style == "cli" { terminal } else { CleanShell() }
        }
        .sheet(item: Binding { model.approvalToShow.map(Shown.init) } set: { model.approvalToShow = $0?.id }) {
            if style == "cli" { ApprovalView(id: $0.id) } else { CleanApprovalSheet(id: $0.id) }
        }
        .fullScreenCover(item: Binding { model.screenRequest } set: { model.screenRequest = $0 }) {
            ScreenView(machine: $0.machine, reason: $0.reason)
        }
        .tint(style == "cli" ? Theme.orange : Dial.ink)
        .preferredColorScheme(.dark)
        .onOpenURL(perform: open)
        .alert("Pair with \(incoming?.name ?? "this Mac")?", isPresented: Binding { incoming != nil } set: { if !$0 { incoming = nil } },
               presenting: incoming) { pairing in
            Button("Cancel", role: .cancel) {}
            Button("Pair") { pair(pairing) }
        } message: { pairing in
            Text("""
                A link wants to connect Crew to \(pairing.urls.map(\.absoluteString).joined(separator: ", ")). \
                Only continue if you just opened Connect iPhone on your own Mac.\
                \(model.paired ? " This replaces your current Mac." : "")
                """)
        }
        .alert("Pairing failed", isPresented: Binding { error != nil } set: { if !$0 { error = nil } }) {
            Button("OK") {}
        } message: {
            Text(error ?? "")
        }
        .onChange(of: scenePhase, initial: true) {
            guard !model.demo else { return }
            switch scenePhase {
            case .active: CrewStore.shared.start()
            case .background:
                PhoneDrafts.flush()
                CrewStore.shared.stop()
                WidgetCenter.shared.reloadAllTimelines()
            default: break
            }
        }
        .onChange(of: model.state, initial: true) { syncOutside() }
        .onChange(of: scenePhase) { if scenePhase == .active { syncOutside() } }
        // The first live answer can equal the saved data, so the state alone does not change.
        .onChange(of: model.link) { syncOutside() }
    }

    private var terminal: some View {
        NavigationStack(path: $path) {
            Group {
                if model.paired && model.screen != "pairing" {
                    Group {
                        switch tab {
                        case .crew: HomeView(path: $path)
                        case .feed: FeedView(path: $path)
                        case .projects: ProjectsView(path: $path)
                        }
                    }
                    .safeAreaInset(edge: .bottom, spacing: 0) { BottomLine(tab: $tab) { model.showPalette = true } }
                } else {
                    PairingView()
                }
            }
            .navigationDestination(for: String.self) { chat($0) }
        }
        .environment(\.crewZoom, reduceMotion ? nil : zoom)
        .sheet(isPresented: Binding { model.showPalette } set: { model.showPalette = $0 }, onDismiss: perform) {
            Palette { chosen = $0 }
        }
        .sheet(isPresented: $showSettings) { SettingsView() }
        .overlay {
            if booting {
                BootLines { withAnimation(.easeOut(duration: 0.15)) { booting = false } }
                    .transition(.opacity)
                    .onAppear { model.booted = true }
            }
        }
        .task {
            switch model.screen {
            case "feed": tab = .feed
            case "palette": model.showPalette = true
            case "projects", "newsession": tab = .projects
            case "chat", "handoff", "picker": path = ["a1"]
            case "chief": path = ["chief"]
            case "approval": model.approvalToShow = model.state.approvals.first?.id
            default: break
            }
        }
        .onChange(of: model.agentToShow, initial: true) {
            guard let agent = model.agentToShow else { return }
            path = [agent]
            model.agentToShow = nil
        }
    }

    private struct Shown: Identifiable { var id: String }

    /// Grows out of the creature that was tapped; a plain push from anywhere else.
    @ViewBuilder private func chat(_ id: String) -> some View {
        if let source = model.zoomSource, source.hasSuffix("-\(id)"), !reduceMotion {
            ChatView(id: id, path: $path).navigationTransition(.zoom(sourceID: source, in: zoom))
        } else {
            ChatView(id: id, path: $path)
        }
    }

    /// Runs what was picked, once the palette is out of the way.
    private func perform() {
        guard let action = chosen else { return }
        chosen = nil
        switch action {
        case .tab(let new): path = []; tab = new
        case .chat(let id): model.zoomSource = nil; path = [id]
        case .approval(let id): model.approvalToShow = id
        case .newSession(let project): path = []; tab = .projects; model.startInProject = project
        case .settings: showSettings = true
        case .screen:
            model.screenRequest = ScreenRequest(machine: model.state.machines.first { $0.connected }?.name ?? "Mac")
        }
    }

    /// Live Activity and widgets.
    private func syncOutside() {
        // Saved data from last time must not start or end anything.
        guard scenePhase == .active, model.paired, model.link == .live else { return }
        LiveActivity.sync(model.state, mac: PairingStore.load()?.name ?? "Mac")
        WidgetCenter.shared.reloadAllTimelines()
    }

    private func open(_ url: URL) {
        guard url.scheme == "crew" else { return }
        if url.host == "approval" {
            // Only shows the request; answering is still up to the person.
            model.approvalToShow = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                .queryItems?.first { $0.name == "id" }?.value
        } else if !model.demo {
            if let pairing = Pairing(link: url.absoluteString) { incoming = pairing }
            else { error = "That link is not a Crew pairing code." }
        }
    }

    private func pair(_ pairing: Pairing) {
        Task {
            do { try await model.pair(pairing) } catch { self.error = error.localizedDescription }
        }
    }
}
