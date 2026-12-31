#if DEBUG
import Foundation

/// Canned data for `-demo` (and `-demo-big`), so screens can be shown without a gateway.
enum Demo {
    private static let now = Int(Date().timeIntervalSince1970 * 1000)

    private static func agent(_ id: String, _ kind: AgentKind, _ title: String, _ doing: String, _ project: String,
                              _ state: AgentState, parent: String? = nil, canStop: Bool = false, canSend: Bool = true) -> Agent {
        Agent(id: id, kind: kind, tool: kind.rawValue, title: title, doing: doing, project: project, machine: "MacBook",
              state: state, at: now, canSend: canSend && parent == nil, canStop: canStop, approvalId: nil,
              parentId: parent, model: parent != nil ? "sonnet" : kind == .claude ? "opus" : nil,
              effort: parent == nil && kind == .claude ? "high" : nil)
    }

    private static let jobs = ["Write tests", "Check the layout", "Read the docs", "Fix the build", "Review diff", "Search code"]

    /// Live workers under a lead. Ids are "<lead>-<n>".
    private static func team(_ lead: String, _ project: String, _ states: [AgentState]) -> [Agent] {
        let kinds: [AgentKind] = [.claude, .antigravity, .codex, .claude, .orca]
        return states.enumerated().map { i, state in
            agent("\(lead)-\(i)", kinds[i % kinds.count], jobs[i % jobs.count],
                  state == .failed ? "exit code 1" : state == .waiting ? "Bash(npm install)" : "Edit(page.tsx)",
                  project, state, parent: lead)
        }
    }

    /// Fills in each lead's team counts, finished workers included.
    private static func counted(_ agents: [Agent], finished: [String: Int]) -> [Agent] {
        let teams = Teams(CrewState(rev: "", at: 0, away: false, machines: [], agents: agents, approvals: []))
        return agents.map { a in
            guard a.parentId == nil else { return a }
            let workers = teams.workers(of: a.id).map(\.agent)
            let done = finished[a.id] ?? 0
            guard !workers.isEmpty || done > 0 else { return a }
            func count(_ s: AgentState) -> Int { workers.filter { $0.state == s }.count }
            var lead = a
            lead.team = Team(total: workers.count + done, working: count(.working), waiting: count(.waiting),
                             done: done, failed: count(.failed))
            return lead
        }
    }

    private static func approval(_ id: String, _ agent: String, _ project: String, _ title: String, _ detail: String,
                                 age: Int = 0, truncated: Bool = false, note: String? = nil, questions: [Question]? = nil) -> Approval {
        Approval(id: id, agentId: agent, project: project, title: title, detail: detail, note: note,
                 truncated: truncated, at: now - age, questions: questions)
    }

    private static func crew(_ agents: [Agent], finished: [String: Int]) -> CrewState {
        var state = CrewState(
            rev: "demo", at: now, away: true,
            machines: [Machine(name: "MacBook", connected: true), Machine(name: "Mac mini", connected: false, note: "asleep")],
            agents: counted(agents, finished: finished),
            approvals: [
                approval("p1", "a1", "harbor", "Bash", "npm test"),
                approval("p2", "a3", "meadow", "Question", "Which look should I build?", age: 60_000, questions: [
                    Question(question: "Which look?", header: "Look", multiSelect: false,
                             options: [Choice(label: "Terminal", description: "black and orange"), Choice(label: "Paper")]),
                    Question(question: "Which pages?", header: "Pages", multiSelect: true,
                             options: [Choice(label: "Home"), Choice(label: "Pricing"), Choice(label: "Docs")]),
                ]),
                approval("p3", "a6", "crew", "Bash",
                         "for f in tests/*.mjs; do\n  node --test \"$f\" || echo \"failed: $f\"\ndone",
                         age: 120_000, truncated: true),
            ])
        state.hands = [Hands(id: "h1", agentId: "a2", project: "harbor",
                             reason: "Sign in to GitHub in Chrome so I can open the pull request.",
                             app: "Google Chrome", url: "https://github.com/login", at: now, worker: "explorer")]
        return state
    }

    static let state: CrewState = {
        var agents = [
            Agent(id: "chief", kind: .other, tool: "Chief", title: "Chief", doing: "", project: "Chief", machine: "MacBook",
                  state: .idle, at: now, canSend: true, canStop: false, approvalId: nil),
            agent("a1", .claude, "Fix the showcase page", "Bash(npm test)", "harbor", .waiting, canStop: true),
            agent("a2", .codex, "Review PR 7", "reading diff", "harbor", .working, canStop: true),
            agent("a3", .antigravity, "Site recipe", "Which look should I build?", "meadow", .waiting),
            agent("a7", .claude, "Pricing page", "ready for you", "meadow", .done),
            agent("a4", .orca, "Nightly backup", "leading 9 workers", "meadow", .working, canSend: false),
            agent("a5", .claude, "Watch app", "done for now", "crew", .idle),
            agent("a6", .codex, "Gateway tests", "exit code 1", "crew", .failed),
        ]
        agents += team("a2", "harbor", [.working, .working, .working, .working, .waiting, .failed])
        agents += team("a4", "meadow", [.working, .working, .working, .working, .working, .working, .working, .failed, .waiting])
        agents += [agent("a2-0-0", .antigravity, "Check types", "tsc", "harbor", .working, parent: "a2-0"),
                   agent("a2-0-1", .claude, "Check lint", "waiting for a key", "harbor", .waiting, parent: "a2-0"),
                   agent("a2-0-1-0", .codex, "Find the config", "grep", "harbor", .working, parent: "a2-0-1")]
        agents += team("a7", "meadow", [.working, .working])
        for i in agents.indices {
            if agents[i].id == "a1" { agents[i].context = ContextUse(used: 106_000, max: 200_000) }
            if agents[i].id == "a2" { agents[i].context = ContextUse(used: 58_000, max: 272_000) }
            if agents[i].id == "a7" { agents[i].context = ContextUse(used: 41_000) }
            if agents[i].id == "a5" {
                agents[i].openOnMac = true
                agents[i].at = now - 4 * 86_400_000 // behind "Show more"
            }
        }
        return crew(agents, finished: ["a1": 3, "a2": 5, "a4": 12, "a5": 4])
    }()

    /// 12 leads and 180 workers.
    static let big: CrewState = {
        let kinds: [AgentKind] = [.claude, .codex, .orca, .antigravity]
        let projects = ["harbor", "meadow", "crew", "orchard"]
        let leadStates: [AgentState] = [.waiting, .working, .working, .working, .done, .working]
        var agents: [Agent] = []
        var finished: [String: Int] = [:]
        for n in 1...12 {
            let id = "a\(n)", project = projects[n % projects.count]
            agents.append(agent(id, kinds[n % kinds.count], "Team \(n)", "leading 15 workers", project,
                                [1, 3, 6].contains(n) ? .waiting : leadStates[n % leadStates.count], canStop: true))
            var workers = team(id, project, (0..<15).map { i in
                i == 3 && n % 3 == 0 ? .waiting : i == 7 && n % 4 == 0 ? .failed : .working
            })
            // The last three work for the first worker.
            for i in 12..<15 { workers[i].parentId = "\(id)-0" }
            agents += workers
            finished[id] = n
        }
        return crew(agents, finished: finished)
    }()

    static let chats: [String: [ChatMessage]] = [
        "chief": [
            ChatMessage(id: "c0", role: .you, text: "tell harbor to check the showcase on a phone"),
            ChatMessage(id: "c0a", role: .tool, text: "Asked harbor (claude)", status: "ok", name: ""),
            ChatMessage(id: "c0b", role: .tool, text: "Asked harbor (codex)", status: "ok", name: ""),
            ChatMessage(id: "c1", role: .tool, text: "Watched your video (0:42)", status: "ok", name: ""),
            ChatMessage(id: "c2", role: .tool, text: "Checked it against your projects", status: "ok", name: ""),
            ChatMessage(id: "m1", role: .agent, text: "**Three things since last night.**\n- harbor finished the showcase fix.\n- The gateway tests failed in crew.\n- meadow is waiting on a look.",
                        actions: [ChatAction(id: "b3", label: "ask crew what broke")], card: "morning"),
            ChatMessage(id: "c3", role: .agent, text: "A booking page trick. It fits **harbor**: try it on one page first.",
                        actions: [ChatAction(id: "b1", label: "give it to harbor"), ChatAction(id: "b2", label: "save idea")]),
        ],
        "a1": [
            ChatMessage(id: "1", role: .you, text: "The showcase page breaks on mobile. Fix it and run the tests."),
            ChatMessage(id: "2", role: .agent, text: "Found it: the grid had a fixed width. I changed it to fit the screen."),
            ChatMessage(id: "3", role: .tool, text: "Edit(showcase.tsx)", status: "ok"),
            ChatMessage(id: "4", role: .tool, text: "Bash(npm test)", status: "running"),
        ],
        "a2": [ChatMessage(id: "1", role: .agent, text: "Two small issues in PR 7: a missing null check and an unused import.")],
        "a2-0": [ChatMessage(id: "1", role: .tool, text: "Bash(npx tsc --noEmit)", status: "running")],
    ]
}
#endif
