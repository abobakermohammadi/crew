import Observation
import SwiftUI

/// What the clean screens share: limits, projects, health, put-off cards and Alfred's lanes.
/// Everything comes from `AppModel`'s gateway calls; nothing here is made up.
@MainActor @Observable final class CleanModel {
    static let shared = CleanModel()

    enum Sheet: Identifiable {
        case numbers, health(String), settings, feed, newChat(CrewProject?, task: String)
        var id: String {
            switch self {
            case .numbers: "numbers"
            case .health(let name): "health \(name)"
            case .settings: "settings"
            case .feed: "feed"
            case .newChat(let project, _): "new \(project?.id ?? "")"
            }
        }
    }

    var sheet: Sheet?
    /// The page Settings opens on, once.
    var settingsPage: SettingsPage?
    var limits: Limits?
    var limitsError: String?
    var accountsError: String?
    /// Codex accounts Orca knows, and Crew's own. They say which account is in use.
    var accounts: [CodexAccounts.Account] = []
    var logins: Logins?
    var projects: ProjectList?
    var health: Health?
    /// Why there is no health: an older gateway, or the Mac is away.
    var healthError: String?
    var projectsError: String?
    /// Cards put off with "Not now". Nothing is told to the Mac.
    var snoozed: Set<String> = []
    var openProjects: Set<String> = []
    var allSessions: Set<String> = []
    /// Quiet projects, shown after a tap.
    var moreProjects = false
    var usage: [String: UsageStats] = [:]
    var welcome: WelcomePayload?
    var showingWelcome = false
    var welcomeReplay = false
    var showQuietTour = false

    private var model: AppModel { .shared }

    /// The account a tool is using right now and its windows. Never an old or another account's reading:
    /// a fixed account, else the active Codex account, else what the Mac reads for the tool.
    func inUse(_ tool: String) -> (account: String?, windows: [LimitWindow]) {
        let now = Int(Date.now.timeIntervalSince1970 * 1000)
        func live(_ windows: [LimitWindow]) -> [LimitWindow] { windows.filter { $0.resetsAt.map { $0 > now } ?? true } }
        if let logins {
            let fixed = tool == "codex" ? logins.defaults.codex : tool == "claude" ? logins.defaults.claude : "auto"
            if fixed != "auto", let a = logins.accounts.first(where: { $0.id == fixed && $0.tool == tool }) {
                return (a.label, live(a.windows))
            }
        }
        if tool == "codex", let a = accounts.first(where: \.active) { return (a.label, live(a.windows)) }
        return (nil, live(limits?.tools.first { $0.id == tool && $0.known }?.windows ?? []))
    }

    /// The fullest window of the account in use: the one number a tool is shown with.
    func used(_ tool: String) -> LimitWindow? { inUse(tool).windows.max { $0.used < $1.used } }

    var worstLimit: (tool: String, window: LimitWindow)? {
        ["claude", "codex", "antigravity"].compactMap { id in used(id).map { (tool: id, window: $0) } }
            .max { $0.window.used < $1.window.used }
    }

    /// The accounts are slow to read, so never in the way of the rest.
    func refreshAccounts() async {
        if let new = try? await model.codexAccounts() { accounts = new }
        do {
            logins = try await model.logins()
            accountsError = nil
        } catch is CancellationError {
        } catch {
            accountsError = error.localizedDescription
        }
    }

    func refreshLimits() async {
        do {
            limits = try await model.limits()
            limitsError = nil
        } catch is CancellationError {
        } catch {
            limitsError = error.localizedDescription
        }
    }

    /// Limits and accounts together, for the usage pages.
    func refreshUsage() async {
        await refreshLimits()
        await refreshAccounts()
    }

    func refresh() async {
        await refreshLimits()
        Task { await refreshAccounts() }
        do {
            projects = try await model.projects()
            projectsError = nil
        } catch is CancellationError {
        } catch {
            // Silence from the Mac has its own quiet line.
            projectsError = (error as? CrewError)?.code == "unreachable" ? nil : error.localizedDescription
        }
    }

    func refreshHealth() async {
        do {
            health = try await model.health()
            healthError = nil
        } catch is CancellationError {
        } catch {
            healthError = error.localizedDescription
        }
    }

    func checkWelcome() async {
        guard !model.demo, let client = CrewStore.shared.client else { return }
        guard let loaded = try? await client.welcome(device: "iphone") else { return }
        welcome = loaded
        if loaded.status == "welcome" {
            welcomeReplay = false
            showingWelcome = true
        } else if loaded.status == "existing" {
            showQuietTour = true
        }
    }

    func openWelcomeTour() {
        sheet = nil
        welcomeReplay = true
        showingWelcome = true
    }

    func finishWelcome(skip: Bool, name: String = "") {
        showingWelcome = false
        showQuietTour = false
        let cleanName = WelcomeRule.cleanName(name)
        if !model.demo, let client = CrewStore.shared.client {
            Task { _ = try? await client.welcomeAction(skip ? "skip" : "complete", device: "iphone", name: cleanName.isEmpty ? nil : cleanName) }
        }
    }

    func dismissQuietTour() {
        showQuietTour = false
        if !model.demo, let client = CrewStore.shared.client {
            Task { _ = try? await client.welcomeAction("dismiss", device: "iphone") }
        }
    }

    // MARK: Finished and unread

    /// Chats that finished while you were elsewhere. Memory only: a fresh launch shows no dots.
    var unread: Set<String> = []
    /// The chat that is open.
    var viewing: String?

    func spoken(_ agent: Agent) -> String {
        agent.state == .done ? (unread.contains(agent.id) ? "New reply" : "Finished") : agent.state.cleanLabel
    }

    func changed(from old: CrewState, to new: CrewState) {
        let was = Dictionary(old.agents.map { ($0.id, $0.state) }, uniquingKeysWith: { a, _ in a })
        for agent in new.agents where agent.parentId == nil && !agent.isChief {
            if agent.state != .done { unread.remove(agent.id) }
            else if was[agent.id] == .working && viewing != agent.id { unread.insert(agent.id) }
        }
    }

    // MARK: Lanes

    struct Pulse: Equatable { var serial: Int }
    /// Only what is travelling right now, from the journal lines the gateway writes after sending.
    /// There is no way back: the journal doesn't link an answer to its question, and nothing is guessed.
    private(set) var pulses: [String: Pulse] = [:]
    @ObservationIgnored private var seen: Set<String> = []
    private var serial = 0

    /// "Asked harbor (codex)" or "Sent to harbor codex". A name two sessions share is left out.
    static func target(of line: String, in agents: [Agent]) -> Agent? {
        let name: String
        if line.hasPrefix("Asked ") { name = String(line.dropFirst(6)) }
        else if line.hasPrefix("Sent to ") { name = String(line.dropFirst(8)) }
        else { return nil }
        let matches = agents.filter { $0.parentId == nil && !$0.isChief && (name == "\($0.project) (\($0.tool))" || name == "\($0.project) \($0.tool)") }
        return matches.count == 1 ? matches[0] : nil
    }

    /// `live` is false for what was already there when Alfred's screen opened: it shows, but nothing travels.
    func ingest(_ rows: [ChatMessage], live: Bool) {
        for row in rows where row.role == .tool && (row.name ?? "").isEmpty && row.status != "error" {
            guard let agent = Self.target(of: row.text, in: model.state.agents) else { continue }
            let new = !seen.contains(row.id)
            seen.insert(row.id)
            guard new else { continue }
            if live { pulse(agent.id) }
        }
    }

    private func pulse(_ id: String) {
        serial += 1
        let mine = serial
        pulses[id] = Pulse(serial: mine)
        Task {
            try? await Task.sleep(for: .seconds(1.4))
            if pulses[id]?.serial == mine { pulses[id] = nil }
        }
    }

    #if DEBUG
    /// For a photo of the lane: one message on its way.
    func demoPulse() { pulse("a1") }
    #endif
}

extension AppModel {
    func logins() async throws -> Logins {
        #if DEBUG
        if demo { return CleanDemo.logins }
        #endif
        guard let client = CrewStore.shared.client else { throw CrewError(message: "Not paired with your Mac.") }
        return try await client.logins()
    }

    /// New chats of this tool go on with this account.
    func useAccount(_ account: LoginAccount) async throws -> Logins {
        #if DEBUG
        if demo {
            var new = CleanDemo.logins
            if account.tool == "codex" { new.defaults.codex = account.id } else { new.defaults.claude = account.id }
            return new
        }
        #endif
        guard let client = CrewStore.shared.client else { throw CrewError(message: "Not paired with your Mac.") }
        return try await client.logins(LoginChange(what: "default", tool: account.tool, account: account.id))
    }

    func space(_ agent: String) async throws -> ChatSpace {
        #if DEBUG
        if demo {
            return ChatSpace(total: 106_000, max: 200_000, parts: [
                SpacePart(name: "Setup", tokens: 21_000), SpacePart(name: "Files and commands", tokens: 62_000),
                SpacePart(name: "Answers", tokens: 19_000), SpacePart(name: "Your messages", tokens: 4_000),
            ], estimated: true, at: 0)
        }
        #endif
        guard let client = CrewStore.shared.client else { throw CrewError(message: "Not paired with your Mac.") }
        return try await client.space(agent: agent)
    }

    func health() async throws -> Health {
        #if DEBUG
        if demo { return CleanDemo.health }
        #endif
        guard let client = CrewStore.shared.client else { throw CrewError(message: "Not paired with your Mac.") }
        return try await client.health()
    }

    func close(machine: String, id: String, force: Bool) async throws -> CloseResult {
        #if DEBUG
        if demo { return CleanDemo.close(machine: machine, id: id, force: force) }
        #endif
        guard let client = CrewStore.shared.client else { throw CrewError(message: "Not paired with your Mac.") }
        return try await client.close(machine: machine, id: id, force: force)
    }
}

extension CrewState {
    /// Chats at work: a chat whose helpers are busy counts once, its helpers never on their own.
    var workingChats: [Agent] {
        leads.filter { lead in
            !lead.isChief && (lead.state == .working || (lead.team?.working ?? 0) > 0
                || workers(of: lead.id).contains { $0.state == .working })
        }.sorted { $0.at > $1.at }
    }
}
