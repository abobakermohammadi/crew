#if DEBUG
import Foundation

/// Demo machines, projects, harnesses and a job journal.
@MainActor enum DemoProjects {
    private static let now = Int(Date().timeIntervalSince1970 * 1000)

    static let list = ProjectList(
        machines: [
            CrewMachine(name: "MacBook", platform: "mac", connected: true, battery: 84, cpu: 12, mem: 61, diskFree: 42),
            CrewMachine(name: "ThinkPad", platform: "windows", connected: true, battery: 37, cpu: 48, mem: 72, diskFree: 2),
        ],
        projects: [
            CrewProject(id: "harbor", name: "harbor", remote: "github.com/example/harbor", places: [
                ProjectPlace(machine: "mac", branch: "crew/showcase-a1", dirty: 0, ahead: 2, behind: 0, sessions: ["a1", "a2"],
                             worktrees: Worktrees(count: 3, bytes: 1_200_000_000)),
                ProjectPlace(machine: "windows", branch: "main", dirty: 3, ahead: 0, behind: 4, sessions: []),
            ], at: now - 120_000),
            CrewProject(id: "meadow", name: "meadow", remote: nil, places: [
                ProjectPlace(machine: "mac", branch: "main", dirty: 3, ahead: 0, behind: 0, sessions: ["a3", "a7", "a4"]),
            ], at: now - 5_400_000),
            CrewProject(id: "old", name: "old-site", remote: nil, places: [
                ProjectPlace(machine: "mac", branch: "main", dirty: 0, ahead: 0, behind: 0, sessions: []),
            ], at: now - 10 * 86_400_000),
        ])

    static let options = ProjectOptions(
        places: [PlaceOption(place: "mac", ok: true, why: nil, agents: ["claude", "codex", "antigravity"]),
                 PlaceOption(place: "windows", ok: false, why: "disk under 3 GB", agents: nil),
                 PlaceOption(place: "cloud", ok: true, why: nil, agents: ["claude", "codex"],
                             note: "Starting in the cloud may upload the repo's history.", confirm: "confirmCloud")],
        last: LastChoice(place: "mac", harness: "claude", model: "opus", effort: "high"))

    private static let modes = [HarnessMode(id: "ask", name: "Ask me", says: "Asks before it changes or runs anything."),
                                HarnessMode(id: "edits", name: "Edits are fine", says: "Changes files without asking."),
                                HarnessMode(id: "full", name: "Bypass permissions", says: "Does anything without asking, including running commands.")]

    static let harnesses = [
        Harness(id: "claude", name: "Claude Code", ready: true, why: nil, models: [
            HarnessModel(id: "opus", name: "opus 5.6", efforts: ["low", "medium", "high", "xhigh", "max"], effort: "high"),
            HarnessModel(id: "sonnet", name: "sonnet 5.6", efforts: ["low", "medium", "high"], effort: "medium"),
            HarnessModel(id: "haiku", name: "haiku 5.5", efforts: [], effort: nil),
        ], restingUntil: nil, modes: modes),
        Harness(id: "codex", name: "Codex", ready: true, why: nil, models: [
            HarnessModel(id: "gpt", name: "gpt codex", efforts: ["low", "medium", "high"], effort: "medium"),
        ], restingUntil: nil, modes: modes),
        Harness(id: "antigravity", name: "Antigravity", ready: false, why: "not signed in", models: [], restingUntil: nil),
        Harness(id: "opencode", name: "OpenCode", ready: true, why: nil,
                models: [HarnessModel(id: "openai/gpt-6.1", name: "GPT 6.1", efforts: ["low", "high"], effort: "high")],
                restingUntil: nil, modes: [modes[0], modes[2]]),
    ]

    private static var polls: [String: Int] = [:]
    private static let steps = ["save on crew/showcase-a1", "push that branch", "fetch on the other side",
                                "open the worktree", "start the agent with a handoff note"]

    /// One more journal line per call.
    static func job(_ id: String) async -> Job {
        try? await Task.sleep(for: .seconds(1.1))
        let n = min(steps.count, polls[id, default: 0] + 1)
        polls[id] = n
        let done = n == steps.count && polls[id + "!"] != nil
        if n == steps.count { polls[id + "!"] = 1 }
        let lines = steps.prefix(n).enumerated().map {
            JobLine(text: $0.element, status: $0.offset == n - 1 && !done ? "running" : "ok")
        }
        return Job(id: id, state: done ? "done" : "running", lines: lines, agentId: done ? "a2" : nil, error: nil)
    }
}
#endif
