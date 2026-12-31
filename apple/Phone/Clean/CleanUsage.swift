// Every account of every tool with its 5 hour and week windows. Used by the AI limits tile and Settings.
import SwiftUI

struct UsageAccount: Identifiable {
    var id: String, tool: String, name: String
    var windows: [LimitWindow] = []
    var note: String? = nil

    static let tools = [("claude", "Claude"), ("codex", "Codex"), ("antigravity", "Google")]

    /// Crew's own and linked accounts, else what the Mac reads for the tool. Never an empty tool.
    @MainActor static func all(_ clean: CleanModel) -> [UsageAccount] {
        let logins = clean.logins?.accounts ?? []
        return tools.flatMap { tool, title -> [UsageAccount] in
            var out = logins.filter { $0.tool == tool }.map { a in
                UsageAccount(id: a.id, tool: tool, name: a.label, windows: Array(a.windows.prefix(2)),
                             note: !a.signedIn ? "Signed out" : a.back ?? (a.windows.isEmpty ? silent(tool) : nil))
            }
            if tool == "codex" && !logins.contains(where: { $0.source == "orca" }) {
                out += clean.accounts.filter { a in !out.contains { $0.name == a.label } }
                    .map { UsageAccount(id: $0.id, tool: tool, name: $0.label, windows: Array($0.windows.prefix(2)),
                                        note: $0.windows.isEmpty ? silent(tool) : nil) }
            }
            if !out.isEmpty { return out }
            let limit = clean.limits?.tools.first { $0.id == tool }
            let windows = limit?.known == true ? Array(limit?.windows.prefix(2) ?? []) : []
            return [UsageAccount(id: tool, tool: tool, name: title, windows: windows, note: windows.isEmpty ? limit?.why ?? silent(tool) : nil)]
        }
    }

    private static func silent(_ tool: String) -> String {
        tool == "claude" ? "Claude tells its limits after the next answer." : "Not read yet. It shows after the next chat."
    }

    /// "resets 14:30", or the day when it is far off. Empty when unknown or past.
    static func resets(_ ms: Int?, now: Date = .now) -> String {
        guard let ms else { return "" }
        let at = Date(timeIntervalSince1970: Double(ms) / 1000)
        guard at > now else { return "" }
        let soon = at.timeIntervalSince(now) < 20 * 3600
        return "resets " + (soon ? at.formatted(date: .omitted, time: .shortened) : at.formatted(.dateTime.weekday(.abbreviated).hour().minute()))
    }
}

/// The plain list: tool, account, a bar per window with its reset time.
struct UsageList: View {
    var clean = CleanModel.shared
    @State private var asking = false

    var body: some View {
        let waiting = clean.limits == nil && clean.logins == nil
        let problem = clean.limitsError ?? clean.accountsError
        VStack(alignment: .leading, spacing: 18) {
            if waiting {
                Text(problem ?? "Your Mac has not answered yet.").foregroundStyle(Clean.dim)
                retry
            } else {
                let all = UsageAccount.all(clean)
                ForEach(UsageAccount.tools, id: \.0) { tool, title in
                    VStack(alignment: .leading, spacing: 12) {
                        CleanHeading(text: title)
                        ForEach(all.filter { $0.tool == tool }) { row($0) }
                    }
                }
                if let problem {
                    CleanError(text: "Some of this is old: \(problem)")
                    retry
                }
            }
        }
        .font(Dial.text(.callout))
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var retry: some View {
        Button(asking ? "Asking…" : "Try again") {
            asking = true
            Task { await clean.refreshUsage(); asking = false }
        }
        .buttonStyle(CleanButtonStyle())
        .disabled(asking)
    }

    private func row(_ account: UsageAccount) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(account.name).font(Dial.text(.callout).weight(.semibold)).lineLimit(2)
            ForEach(account.windows, id: \.name) { window in
                let reset = UsageAccount.resets(window.resetsAt)
                VStack(alignment: .leading, spacing: 2) {
                    MeterBar(name: LimitRows.title(window.name), value: "\(Int(window.used.rounded()))% used", fraction: window.used / 100)
                    if !reset.isEmpty { Text(reset).font(Dial.text(.caption)).foregroundStyle(Clean.dim) }
                }
            }
            if let note = account.note { Text(note).font(Dial.text(.footnote)).foregroundStyle(Clean.dim) }
        }
        .accessibilityElement(children: .combine)
    }
}
