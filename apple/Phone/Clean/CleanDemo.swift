#if DEBUG
import Foundation

/// Demo readings for `-demo`, so the clean screens can be photographed.
@MainActor enum CleanDemo {
    private static let gb = 1_073_741_824.0
    private static var closed: Set<String> = []

    static var health: Health {
        var mac = MachineHealth(name: "MacBook", platform: "mac", at: Date.now.timeIntervalSince1970 * 1000, heat: 71,
                                thermal: "fair", cpu: 34, memUsed: 6.1 * gb, memTotal: 8 * gb, swapUsed: 1.4 * gb,
                                diskFree: 12 * gb, diskTotal: 228 * gb, battery: 84, charging: false)
        mac.apps = [HealthApp(id: "chrome", name: "Google Chrome", cpu: 41, mem: 2.3 * gb),
                    HealthApp(id: "claude", name: "Claude", cpu: 22, mem: 1.1 * gb, agent: true),
                    HealthApp(id: "xcode", name: "Xcode", cpu: 12, mem: 900_000_000),
                    HealthApp(id: "figma", name: "Figma", cpu: 4, mem: 600_000_000)].filter { !closed.contains($0.id) }
        mac.stuck = [StuckProcess(id: "py", name: "Python (render.py)", minutes: 1860, cpu: 99)].filter { !closed.contains($0.id) }
        var pc = MachineHealth(name: "ThinkPad", platform: "windows", cpu: 48, memUsed: 11.5 * gb, memTotal: 16 * gb,
                               diskFree: 2 * gb, diskTotal: 476 * gb, battery: 37, charging: true)
        pc.apps = [HealthApp(id: "edge", name: "Edge", cpu: 9, mem: 1.4 * gb)]
        return Health(machines: [mac, pc])
    }

    static let changes = Changes(files: [
        ChangedFile(path: "src/showcase.tsx", status: "modified", added: 2, removed: 2, diff: [
            DiffLine(sign: "-", text: "<div style={{ width: 960 }}>"), DiffLine(sign: "+", text: "<div style={{ maxWidth: 960 }}>"),
            DiffLine(sign: "-", text: "  <Grid columns={3} />"), DiffLine(sign: "+", text: "  <Grid min={240} />"),
        ]),
        ChangedFile(path: "tests/showcase.test.mjs", status: "added", added: 18, removed: 0, diff: [DiffLine(sign: "+", text: "test('wraps at 390px', …)")]),
        ChangedFile(path: ".env", status: "modified", why: "Hidden: it may hold secrets."),
    ])

    static let tasks = [
        WorkTask(id: "t1", title: "Bash npm test", kind: "tool", state: .working),
        WorkTask(id: "a2-0", title: "Write tests", kind: "agent", state: .working, doing: "Edit(page.tsx)", agentId: "a2-0"),
        WorkTask(id: "t3", title: "Check the layout", kind: "agent", state: .done),
    ]

    static let artifacts = [
        Artifact(id: "page", name: "showcase-report.html", kind: "page", size: 4200),
        Artifact(id: "notes", name: "notes.md", kind: "text", size: 900),
    ]

    static func data(_ id: String) -> Data {
        Data((id == "page"
              ? "<body style='font:17px -apple-system;padding:20px'><h1>Showcase</h1><p>Fits a 390 px screen now. 42 tests passed.</p></body>"
              : "# Notes\n\n- The grid had a **fixed width**.\n- It wraps now.").utf8)
    }

    static func stats(_ range: String) -> UsageStats {
        let cal = Calendar.current
        let days = (0..<182).compactMap { back -> UsageStats.Day? in
            guard back % 5 != 3, let date = cal.date(byAdding: .day, value: -back, to: .now) else { return nil }
            let c = cal.dateComponents([.year, .month, .day], from: date)
            return .init(date: String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!), count: 20 + (back * 37) % 400)
        }
        return UsageStats(range: range, sessions: 189, messages: 243_715, tokens: 58_200_000, activeDays: 71, streak: 12,
                          longestStreak: 31, peakHour: 18, favorite: "Opus", days: days,
                          models: [.init(name: "Opus", tool: "claude", tokens: 31_000_000), .init(name: "GPT", tool: "codex", tokens: 9_000_000)], building: nil)
    }

    static let todos = [TodoItem(id: "1", text: "Make the grid fit a phone", state: "done"),
                        TodoItem(id: "2", text: "Run the tests", state: "doing"),
                        TodoItem(id: "3", text: "Check it at 390 px", state: "todo")]

    static let accounts = [
        CodexAccounts.Account(id: "a-1", label: "sam…@example.com", active: true, windows: [LimitWindow(name: "week", used: 96, resetsAt: nil)]),
        CodexAccounts.Account(id: "a-demo", label: "kim…@example.com", active: false, windows: [LimitWindow(name: "week", used: 0, resetsAt: nil)]),
    ]

    static let logins = Logins(accounts: [
        LoginAccount(id: "own1", tool: "codex", label: "Private", name: "Private", state: "ok", signedIn: true,
                     windows: [LimitWindow(name: "week", used: 7, resetsAt: nil)]),
        LoginAccount(id: "own2", tool: "codex", label: "Studio", name: "Studio", state: "out", signedIn: true,
                     windows: [LimitWindow(name: "week", used: 100, resetsAt: nil)],
                     resumeAt: Int(Date.now.timeIntervalSince1970 + 7200) * 1000),
    ], pending: [], defaults: .init(codex: "auto", claude: "auto"))

    static func close(machine: String, id: String, force: Bool) -> CloseResult {
        // The stuck one ignores a polite ask, so "force quit" can be shown.
        if id == "py" && !force { return CloseResult(ok: true, closed: false) }
        closed.insert(id)
        return CloseResult(ok: true, closed: true)
    }
}
#endif
