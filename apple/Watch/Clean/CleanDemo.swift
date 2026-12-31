#if DEBUG
import SwiftUI

/// Sample data for screenshots. Launch with CREW_DEMO_SCREEN = now, who, room, left, alfred, mac, needs, done
/// (the pages), or home, projects, approval, branches, machines, session, effort, models, alfredchat, roomdetail, menu. Nothing is sent anywhere.
@MainActor enum CleanDemo {
    nonisolated static let screen = ProcessInfo.processInfo.environment["CREW_DEMO_SCREEN"]
    nonisolated static var on: Bool { screen != nil }

    static func start() {
        guard let screen else { return }
        WatchRooms.shared.seedSample()
        Router.shared.wantsTop = true
        CrewStore.shared.demo(screen == "needs" || screen == "approval" || screen == "home" ? state : calm)
        let router = Router.shared
        router.feed("a1").apply(chat("a1"))
        router.feed("chief").apply(Chat(agent: "chief", messages: [
            ChatMessage(id: "c1", role: .you, text: "what's going on?"),
            ChatMessage(id: "c2", role: .agent, text: "The Windows app is nearly done. Harbor needs your go-ahead.",
                        actions: [ChatAction(id: "b1", label: "open harbor")]),
        ]))
        switch screen {
        case "usage": router.path = [.usage]
        case "branches":
            var sample = calm
            var helpers = [
                agent("w1", .codex, "harbor", "Redirect tests", "Checking links", .working),
                agent("w2", .claude, "harbor", "Browser pass", "Checked Safari", .done),
                agent("w3", .other, "harbor", "Release notes", "", .idle),
                agent("w4", .codex, "harbor", "Build", "Waiting for review", .waiting),
                agent("w5", .claude, "harbor", "Run the suite", "One test failed", .failed)
            ]
            for index in helpers.indices {
                helpers[index].parentId = "a1"
                helpers[index].canSend = false
                helpers[index].canStop = false
            }
            sample.agents += helpers
            CrewStore.shared.demo(sample)
            router.path = [.chat("a1")]
        case "hive":
            var sample = calm
            let kinds: [AgentKind] = [.claude, .codex, .antigravity, .other]
            let states: [AgentState] = [.waiting, .working, .working, .failed, .working, .done, .idle, .working, .done, .idle, .done, .idle, .idle, .done]
            sample.agents = states.enumerated().map { i, state in agent("h\(i)", kinds[(i * 3) % 4], "harbor", "Chat \(i)", "", state) }
            CrewStore.shared.demo(sample)
        case "approval": router.path = [.approval("p1")]
        case "machines": router.path = [.machines]
        case "session": router.path = [.chat("a1")]
        case "alfredchat": router.path = [.chat("chief")]
        case "effort": router.path = [.effort("a1")]
        case "models": router.path = [.picker("a1")]
        case "menu": router.path = [.menu]
        case "roomdetail": router.path = [.room("demo1")]
        case "projects": router.open = ["harbor"]; router.path = [.projects]
        default: break
        }
    }

    private static func agent(_ id: String, _ kind: AgentKind, _ project: String, _ title: String, _ doing: String,
                              _ state: AgentState) -> Agent {
        Agent(id: id, kind: kind, tool: id == "chief" ? "Chief" : kind.rawValue, title: title, doing: doing, project: project,
              machine: "MacBook", state: state, at: Int(Date.now.timeIntervalSince1970 * 1000), canSend: true, canStop: true,
              approvalId: nil, model: "opus 5.6", effort: "high", context: ContextUse(used: 124_000, max: 200_000))
    }

    static var calm: CrewState {
        var s = state
        s.approvals = []
        s.hands = nil
        for i in s.agents.indices where s.agents[i].state == .waiting { s.agents[i].state = .done }
        return s
    }

    static var state: CrewState {
        CrewState(rev: "demo", at: Int(Date.now.timeIntervalSince1970 * 1000), away: true, machines: [], agents: [
            agent("a1", .claude, "harbor", "Fix the login redirect", "Editing auth.ts", .working),
            agent("a2", .codex, "Windows", "Write the tests", "Running tests", .working),
            agent("a3", .antigravity, "Watch", "Review the dial", "Drawing ticks", .working),
            agent("a4", .claude, "crew", "Watch clean style", "Wants to run a command", .waiting),
            agent("chief", .other, "Chief", "Chief", "", .idle),
        ], approvals: [Approval(id: "p1", agentId: "a4", project: "crew", title: "Run the tests?",
                                detail: "npm test", note: nil, truncated: false, at: 0, questions: nil)])
    }

    static func chat(_ id: String) -> Chat {
        Chat(agent: id, messages: [
            ChatMessage(id: "1", role: .you, text: "fix the login redirect"),
            ChatMessage(id: "2", role: .agent, text: "Found it. The redirect runs before the session loads."),
            ChatMessage(id: "3", role: .tool, text: "src/auth.ts", status: "ok", name: "Update", diff: [DiffLine(sign: "+", text: "await load()")]),
            ChatMessage(id: "4", role: .tool, text: "src/login.ts", status: "ok", name: "Update", diff: [DiffLine(sign: "-", text: "redirect()")]),
            ChatMessage(id: "5", role: .agent, text: "Done. Want me to run the tests?"),
        ], rev: "1")
    }

    private static let gb = 1_073_741_824.0
    static let health = Health(machines: [
        MachineHealth(name: "MacBook", platform: "mac", heat: 71, cpu: 38, memUsed: 6.9 * gb, memTotal: 8 * gb,
                      diskFree: 4 * gb, diskTotal: 228 * gb, battery: 64,
                      apps: [HealthApp(id: "x1", name: "Google Chrome", mem: 1.4 * gb), HealthApp(id: "x2", name: "claude", mem: 0.9 * gb, agent: true)],
                      stuck: [StuckProcess(id: "x3", name: "scrape.py", minutes: 1860, cpu: 98)]),
        MachineHealth(name: "ThinkPad", platform: "windows", cpu: 12, memUsed: 9 * gb, memTotal: 16 * gb, diskFree: 120 * gb, diskTotal: 500 * gb),
    ])
    static let limits = [
        ToolLimit(id: "claude", windows: [LimitWindow(name: "5h", used: 75, resetsAt: Int((Date.now.timeIntervalSince1970 + 5400) * 1000))], state: "low"),
        ToolLimit(id: "codex", windows: [LimitWindow(name: "week", used: 7)], state: "ok"),
        ToolLimit(id: "antigravity", windows: [LimitWindow(name: "day", used: 40)], state: "ok"),
    ]
    static let accounts = [
        LoginAccount(id: "a", tool: "claude", label: "Private", name: "Private", state: "ok", signedIn: true,
                     windows: [LimitWindow(name: "5h", used: 75), LimitWindow(name: "week", used: 22)]),
        LoginAccount(id: "b", tool: "codex", label: "Studio", name: "Studio", state: "ok", signedIn: true,
                     windows: [LimitWindow(name: "week", used: 7)]),
    ]
    static let harnesses = [
        Harness(id: "claude", name: "Claude", ready: true, why: nil, models: [
            HarnessModel(id: "opus 5.6", name: "opus 5.6", efforts: ["low", "medium", "high", "xhigh", "max"], effort: "high"),
            HarnessModel(id: "sonnet 5.6", name: "sonnet 5.6", efforts: ["low", "medium", "high"], effort: "medium"),
        ], restingUntil: nil),
        Harness(id: "codex", name: "Codex", ready: true, why: nil, models: [
            HarnessModel(id: "gpt-5.5", name: "gpt-5.5", efforts: ["low", "medium", "high"], effort: "medium")], restingUntil: nil),
        Harness(id: "antigravity", name: "Antigravity", ready: false, why: "not signed in", models: [], restingUntil: nil),
    ]
}
#endif
