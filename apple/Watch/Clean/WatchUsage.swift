// Settings on the wrist: every account of every tool with both windows, and when each resets.
import SwiftUI

struct WatchUsage: View {
    private var store = CrewStore.shared
    @State private var tools: [ToolLimit] = []
    @State private var accounts: [LoginAccount] = []
    @State private var problem: String?
    @State private var asking = true

    private struct Row: Identifiable {
        var id: String, name: String
        var windows: [LimitWindow]
        var note: String?
    }

    private static let names = [("claude", "Claude"), ("codex", "Codex"), ("antigravity", "Google")]

    private func rows(_ tool: String, _ title: String) -> [Row] {
        let own = accounts.filter { $0.tool == tool }
        if !own.isEmpty {
            return own.map { a in
                Row(id: a.id, name: a.label, windows: Array(a.windows.prefix(2)),
                    note: !a.signedIn ? "Signed out" : a.back ?? (a.windows.isEmpty ? "Not read yet" : nil))
            }
        }
        let limit = tools.first { $0.id == tool }
        let windows = limit?.known == true ? Array(limit?.windows.prefix(2) ?? []) : []
        return [Row(id: tool, name: title, windows: windows,
                    note: windows.isEmpty ? (tool == "claude" ? "Shows after Claude's next answer" : "Not read yet") : nil)]
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                if tools.isEmpty && accounts.isEmpty {
                    if asking { ProgressView().frame(maxWidth: .infinity) }
                    else { Text(problem ?? "Your Mac has not answered yet.").foregroundStyle(WatchDetail()) }
                } else {
                    ForEach(Self.names, id: \.0) { tool, title in
                        SectionTitle(title)
                        ForEach(rows(tool, title)) { row($0) }
                    }
                    if let problem { Text("Some of this is old: \(problem)").foregroundStyle(Clean.red) }
                }
                if !asking { Button("Try again") { Task { await load() } }.buttonStyle(.block) }
            }
            .font(Face.font(.footnote))
        }
        .navigationTitle("Usage")
        .task { await load() }
    }

    private func row(_ row: Row) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(row.name).font(Face.font(.body, .semibold)).lineLimit(2)
            ForEach(row.windows, id: \.name) { window in
                HStack {
                    Text(window.name == "5h" ? "5 hours" : window.name.capitalized)
                    Spacer(minLength: 4)
                    Text("\(window.wholePercent)% left").monospacedDigit()
                }
                ProgressView(value: window.left).tint(Clean.tint(window.used / 100)).accessibilityHidden(true)
                if let back = window.back { Text(back).font(Face.font(.caption2)).foregroundStyle(WatchDetail()) }
            }
            if let note = row.note { Text(note).foregroundStyle(WatchDetail()) }
        }
        .accessibilityElement(children: .combine)
    }

    private func load() async {
        asking = true
        defer { asking = false }
        problem = nil
        do { tools = try await CleanData.limits() }
        catch is CancellationError { return }
        catch { problem = error.localizedDescription }
        do { accounts = try await CleanData.logins() }
        catch is CancellationError { return }
        catch { problem = error.localizedDescription }
    }
}
