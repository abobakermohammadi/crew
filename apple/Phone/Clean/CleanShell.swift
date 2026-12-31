import Combine
import SwiftUI

enum CleanTab: String, CaseIterable { case home, clawd, everything }

/// The clean style: three places and one floating bar. A session opens over it.
struct CleanShell: View {
    var model = AppModel.shared
    var clean = CleanModel.shared
    @State private var path: [String] = []
    @State private var tab = CleanTab.home
    @State private var keyboard = false
    @State private var showScreen = false
    @AppStorage("crew.awayOfferPending") private var awayOfferPending = false
    @AppStorage("crew.awayOffered") private var awayOffered = false
    @Namespace private var zoom
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if model.paired && model.screen != "pairing" {
                    Group {
                        switch tab {
                        case .home: CleanHome(path: $path)
                        case .clawd: CleanBot(path: $path)
                        case .everything: CleanEverything(path: $path)
                        }
                    }
                    .safeAreaInset(edge: .bottom, spacing: 0) {
                        if !keyboard { FloatingBar(tab: $tab, waiting: model.state.approvals.count + (model.state.hands?.count ?? 0)) }
                    }
                } else {
                    CleanPairing()
                }
            }
            .background(Dial.page.ignoresSafeArea())
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(for: String.self) { id in
                if id.hasPrefix(CleanThreads.everywhere) {
                    CleanThreads(project: String(id.dropFirst(CleanThreads.everywhere.count)), path: $path)
                } else if id.hasPrefix(RoomRoute.prefix) {
                    RoomDestination(route: id, path: $path)
                } else if reduceMotion {
                    CleanSession(id: id, path: $path)
                } else {
                    CleanSession(id: id, path: $path).navigationTransition(.zoom(sourceID: "c-\(id)", in: zoom))
                }
            }
        }
        // A sheet's round bottom corners would show the light page behind it: a dark foot covers that.
        .overlay(alignment: .bottom) {
            if clean.sheet != nil {
                Color.clear.frame(height: 0)
                    .background(alignment: .bottom) { Dial.page.frame(height: 90) }
                    .ignoresSafeArea()
                    .allowsHitTesting(false)
            }
        }
        .environment(\.crewZoom, reduceMotion ? nil : zoom)
        .environment(\.font, Dial.text(.body))
        .foregroundStyle(Dial.ink)
        .tint(Dial.ink)
        .sheet(item: Binding { clean.sheet } set: { clean.sheet = $0 }) { sheet in
            Group { switch sheet {
            case .numbers: CleanNumbers()
            case .health(let name): CleanHealthSheet(name: name)
            case .settings: CleanSettings()
            case .feed: CleanFeed { id in
                clean.sheet = nil
                if id == "chief" { tab = .clawd } else { path = [id] }
            }
            case .newChat(let project, let task): CleanNewChat(project: project, task: task) { path.append($0) }
            } }
            .presentationBackground(Dial.page)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in keyboard = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in keyboard = false }
        .onChange(of: model.agentToShow, initial: true) {
            guard let agent = model.agentToShow else { return }
            clean.sheet = nil
            if agent == "chief" { path = []; tab = .clawd } else { path = [agent] }
            model.agentToShow = nil
        }
        // A request from a notification or link goes on top, so nothing else may be in the way.
        .onChange(of: model.approvalToShow) { if model.approvalToShow != nil { clean.sheet = nil } }
        // What the CLI style's palette can ask for.
        .onChange(of: model.startInProject, initial: true) {
            guard let project = model.startInProject else { return }
            model.startInProject = nil
            clean.sheet = .newChat(project, task: "")
        }
        .onChange(of: model.state) { old, new in
            clean.changed(from: old, to: new)
            model.outbox.seen(new.agents)
        }
        .onChange(of: model.link, initial: true) {
            let down = model.link != .live && model.link != .unpaired
            Reach.shared.set("state", down: down)
            // Back again: what could not be read while it was away.
            if !down && (clean.projects == nil || clean.projectsError != nil) { Task { await clean.refresh() } }
        }
        .onChange(of: model.paired, initial: true) {
            if model.paired && awayOfferPending && !awayOffered && !model.demo {
                awayOfferPending = false
                awayOffered = true
                clean.settingsPage = .away
                clean.sheet = .settings
            }
        }
        .onChange(of: awayOfferPending) {
            if model.paired && awayOfferPending && !awayOffered && !model.demo {
                awayOfferPending = false
                awayOffered = true
                clean.settingsPage = .away
                clean.sheet = .settings
            }
        }
        .task { await open(model.screen) }
        .task(id: "\(model.paired)-\(model.demo)") {
            if model.paired && !model.demo { await clean.checkWelcome() }
        }
        .fullScreenCover(isPresented: Binding { clean.showingWelcome } set: { if !$0 { clean.showingWelcome = false } }) {
            CleanWelcome(path: $path, tab: $tab)
        }
        // The Windows PC can only offer to trust apps the Mac has heard of.
        .task(id: CrewStore.shared.client?.pairing) {
            if !model.demo, let client = CrewStore.shared.client { await PCScreen.register(client, keys: .device(UIDevice.current.model)) }
        }
    }

    /// `-screen <name>`, for screenshots.
    private func open(_ screen: String?) async {
        guard let screen else { return }
        // The page first; what it shows fills in after.
        if screen == "everything" || screen == "feed" { tab = .everything }
        await clean.refresh()
        await clean.refreshHealth()
        switch screen {
        case "home-open":
            // Puts the cards off so the folded-open project is on screen.
            clean.snoozed = Set(Need.list(model.state).map(\.id))
            clean.openProjects = ["harbor"]
        case "threads": path = [CleanThreads.everywhere]
        case "rooms":
            clean.snoozed = Set(Need.list(model.state).map(\.id))
            await RoomsModel.shared.refresh()
        case "room", "room-board":
            await RoomsModel.shared.refresh()
            path = [RoomRoute.open("demo1")]
        case "room-setup": path = [RoomRoute.new]
        case "room-resting":
            await RoomsModel.shared.refresh()
            path = [RoomRoute.open("demo2")]
        case "bot", "chief", "morning", "memory": tab = .clawd
        case "lanes":
            tab = .clawd
            #if DEBUG
            try? await Task.sleep(for: .seconds(0.8))
            clean.demoPulse()
            #endif
        case "everything", "feed": tab = .everything
        case "session", "chat", "picker", "context", "handoff", "todos", "changes", "tasks", "artifacts", "artifact", "move", "queue", "notes", "limit-line": path = ["a1"]
        case "openonmac": path = ["a5"]
        case "approval": model.approvalToShow = model.state.approvals.first?.id
        case "health": clean.sheet = .health(clean.health?.machines.first?.name ?? "Mac")
        case "limits": clean.sheet = .numbers
        case "settings": clean.sheet = .settings
        case "usage": clean.settingsPage = .usage; clean.sheet = .settings
        case "plugins": clean.sheet = .settings; clean.settingsPage = .plugins
        case "accounts": clean.settingsPage = .accounts; clean.sheet = .settings
        case "newchat", "newsession", "projects", "accountout", "model":
            clean.sheet = .newChat(clean.projects?.projects.first, task: "")
        case "home-more":
            clean.snoozed = Set(Need.list(model.state).map(\.id))
            clean.openProjects = ["crew"]
        case "welcome":
            clean.showingWelcome = true
        default: break
        }
        if screen == "feed" { clean.sheet = .feed }
    }
}

private struct FloatingBar: View {
    @Binding var tab: CleanTab
    var waiting: Int
    @Environment(\.accessibilityReduceMotion) private var still
    @Namespace private var highlight

    var body: some View {
        HStack(spacing: 4) {
            item(.home, "Home") { Image(systemName: tab == .home ? "house.fill" : "house").font(Dial.text(.title3)) }
                .overlay(alignment: .topTrailing) {
                    if waiting > 0 && tab != .home {
                        Circle().fill(Dial.ink).frame(width: 9, height: 9).padding(.top, 8).padding(.trailing, 16)
                    }
                }
                .accessibilityValue(waiting > 0 ? "\(waiting) need\(waiting == 1 ? "s" : "") you" : "")
            item(.clawd, "Alfred") { AlfredView(size: 34, lowPower: true, compact: true).allowsHitTesting(false) }
            item(.everything, "Everything") { Image(systemName: tab == .everything ? "circle.grid.2x2.fill" : "circle.grid.2x2").font(Dial.text(.title3)) }
        }
        .padding(5)
        .animation(still ? nil : Clean.snap, value: tab)
        // It floats: the page runs on under it.
        .background(Dial.raised, in: Capsule())
        .overlay(Capsule().strokeBorder(Dial.line))
        .shadow(color: .black.opacity(0.45), radius: 16, y: 10)
        .padding(.top, 6).padding(.bottom, 2)
        .frame(maxWidth: .infinity)
        .environment(\.colorScheme, .dark)
    }

    private func item(_ value: CleanTab, _ name: String, width: CGFloat = 72, @ViewBuilder icon: () -> some View) -> some View {
        Button { tab = value } label: {
            icon()
                .foregroundStyle(tab == value ? Dial.ink : Clean.dim)
                .frame(width: width, height: 48)
                .background {
                    if tab == value { Capsule().fill(Dial.ink.opacity(0.14)).matchedGeometryEffect(id: "tab", in: highlight) }
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel(name)
        .accessibilityShowsLargeContentViewer { Text(name) }
        .accessibilityAddTraits(tab == value ? .isSelected : [])
    }
}
