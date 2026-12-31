import SwiftUI

/// Where a palette line leads.
enum PaletteAction {
    case tab(CrewTab), chat(String), approval(String), newSession(CrewProject), settings, screen
}

/// Everything the app can do in one line: type "tq", "new dojo", "brief".
struct Palette: View {
    var run: (PaletteAction) -> Void
    var model = AppModel.shared
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focused: Bool
    @State private var query = ""
    @State private var projects: [CrewProject] = []
    @State private var answer: String?
    @State private var limits: Limits?

    private struct Command: Identifiable {
        var id: String
        var title: String
        var hint: String
        /// nil = "brief" or "limits", answered right here.
        var action: PaletteAction?
    }

    private var commands: [Command] {
        var out = [
            Command(id: "brief", title: "brief", hint: "one line on everyone"),
            Command(id: "limits", title: "limits", hint: "how much is left"),
            Command(id: "crew", title: "crew", hint: "who is working", action: .tab(.crew)),
            Command(id: "feed", title: "feed", hint: "what agents shared", action: .tab(.feed)),
            Command(id: "projects", title: "projects", hint: "machines and repos", action: .tab(.projects)),
            Command(id: "settings", title: "settings", hint: "away, connection", action: .settings),
            Command(id: "screen", title: "screen", hint: "see my Mac", action: .screen),
        ]
        out += model.state.approvals.map {
            Command(id: "p\($0.id)", title: "review \($0.title) \($0.project)", hint: "needs you", action: .approval($0.id))
        }
        out += model.state.projects.flatMap(\.agents).map { agent in
            agent.isChief ? Command(id: "a\(agent.id)", title: "chief", hint: "talk to Chief", action: .chat(agent.id))
                : Command(id: "a\(agent.id)", title: "\(agent.project) \(agent.tool) \(agent.title)", hint: agent.state.label,
                          action: .chat(agent.id))
        }
        out += projects.map { Command(id: "n\($0.id)", title: "new \($0.name)", hint: "new session", action: .newSession($0)) }
        return out
    }

    private var matches: [Command] {
        let needle = query.lowercased().filter { !$0.isWhitespace }
        guard !needle.isEmpty else { return Array(commands.prefix(12)) }
        return Array(commands.compactMap { command in Self.score(needle, command.title).map { (command, $0) } }
            .sorted { $0.1 > $1.1 }.map(\.0).prefix(20))
    }

    /// The letters must appear in order. Runs and word starts count for more; short titles win ties.
    static func score(_ needle: String, _ title: String) -> Int? {
        let text = Array(title.lowercased())
        var at = 0, last = -2, total = 0
        for letter in needle {
            guard let found = text[at...].firstIndex(of: letter) else { return nil }
            total += found == last + 1 ? 8 : (found == 0 || text[found - 1] == " ") ? 6 : 1
            last = found
            at = found + 1
        }
        return total * 100 - text.count
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Text("❯").bold().foregroundStyle(Theme.orange).accessibilityHidden(true)
                TextField("type a command", text: $query)
                    .focused($focused)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.go)
                    .onSubmit { if let first = matches.first { choose(first) } }
                Button("esc") { dismiss() }.foregroundStyle(Theme.dim).frame(minWidth: 44, minHeight: 44)
                    .accessibilityLabel("Close")
            }
            .frame(minHeight: 48)
            Rectangle().fill(Theme.orange.opacity(0.5)).frame(height: 1)
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if let limits { LimitsView(limits: limits).padding(.vertical, 12) }
                    if let answer { Text("● \(answer)").foregroundStyle(Theme.paper).padding(.vertical, 12) }
                    ForEach(Array(matches.enumerated()), id: \.element.id) { index, command in
                        Button { choose(command) } label: {
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                Text("❯").opacity(index == 0 ? 1 : 0).accessibilityHidden(true)
                                Text(command.title).foregroundStyle(index == 0 ? Theme.orange : .white).lineLimit(1)
                                Spacer(minLength: 8)
                                Text(command.hint).foregroundStyle(Theme.dim).lineLimit(1)
                            }
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(PressStyle())
                    }
                    if matches.isEmpty { Text("nothing matches").foregroundStyle(Theme.dim).padding(.vertical, 12) }
                }
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .font(Theme.mono(.callout))
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .background(Color.black.ignoresSafeArea())
        .presentationDetents([.large])
        .onAppear { focused = true }
        .task { projects = (try? await model.projects())?.projects ?? [] }
    }

    private func choose(_ command: Command) {
        if let action = command.action {
            run(action)
            dismiss()
        } else if command.id == "limits" {
            answer = "…"
            Task {
                do {
                    limits = try await model.limits()
                    answer = nil
                } catch {
                    answer = error.localizedDescription
                }
            }
        } else {
            answer = "…"
            Task {
                do {
                    answer = try await model.brief().text
                    AccessibilityNotification.Announcement(answer ?? "").post()
                } catch {
                    answer = error.localizedDescription
                }
            }
        }
    }
}
