import Observation
import SwiftUI

enum SlashKey: Equatable { case up, down, tab, enter, escape }
enum SlashKeyResult: Equatable { case ignored, moved, closed, take(SlashCommand) }

struct SlashSection: Equatable, Identifiable {
    var title: String?
    var commands: [SlashCommand]
    var id: String { title ?? "all" }
}

/// What the field says, what is on show and which row is picked. Pure, so the keyboard can be tested.
struct SlashState: Equatable {
    static let maxVisible = 8, rowHeight: CGFloat = 34, headerHeight: CGFloat = 24, pad: CGFloat = 6

    var all: [SlashCommand] = []
    var text = ""
    var selected = 0
    var closed = false

    static func query(in text: String) -> String? {
        guard text.hasPrefix("/") else { return nil }
        let query = String(text.dropFirst())
        return query.contains(where: \.isWhitespace) ? nil : query
    }

    var query: String? { closed ? nil : Self.query(in: text) }

    /// By name (prefix first), falling back to the help only when no name matches.
    static func filter(_ all: [SlashCommand], _ query: String) -> [SlashCommand] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !needle.isEmpty else { return all }
        let named = all.enumerated().compactMap { index, command -> (Int, Int, SlashCommand)? in
            let name = command.name.lowercased()
            if name.hasPrefix(needle) { return (0, index, command) }
            if name.contains(needle) { return (1, index, command) }
            return nil
        }
        if !named.isEmpty { return named.sorted { ($0.0, $0.1) < ($1.0, $1.1) }.map(\.2) }
        return all.filter { (($0.about + " " + ($0.hint ?? "")).lowercased()).contains(needle) }
    }

    private var found: [SlashCommand] { query.map { Self.filter(all, $0) } ?? [] }
    /// In the order they stand on the screen, so the arrow keys never jump between groups.
    var results: [SlashCommand] { sections.flatMap(\.commands) }
    var visible: Bool { !results.isEmpty }

    static func sourceTitle(_ source: String) -> String {
        switch source {
        case "built in": return "Built in"
        case "user": return "Your commands"
        case "project": return "Project"
        case "skill": return "Skills"
        case "plugin": return "Plugins"
        case "": return "Commands"
        default: return source.prefix(1).uppercased() + String(source.dropFirst())
        }
    }

    /// Grouped only when there is more than one place the commands come from.
    var sections: [SlashSection] {
        let found = found
        guard !found.isEmpty else { return [] }
        guard Set(found.map(\.source)).count > 1 else { return [SlashSection(title: nil, commands: found)] }
        var order = [String](), groups = [String: [SlashCommand]]()
        for command in found {
            if groups[command.source] == nil { order.append(command.source) }
            groups[command.source, default: []].append(command)
        }
        return order.map { SlashSection(title: Self.sourceTitle($0), commands: groups[$0] ?? []) }
    }

    /// Never more than eight command rows in sight; the rest scrolls.
    var height: CGFloat {
        var rows = 0, total = Self.pad * 2
        for section in sections {
            if rows >= Self.maxVisible { break }
            if section.title != nil { total += Self.headerHeight }
            for _ in section.commands {
                if rows >= Self.maxVisible { break }
                total += Self.rowHeight
                rows += 1
            }
        }
        return total
    }

    mutating func type(_ newText: String) {
        guard newText != text else { return }
        let reopened = Self.query(in: text) == nil && Self.query(in: newText) != nil
        text = newText
        selected = 0
        if reopened { closed = false }
    }

    mutating func key(_ key: SlashKey) -> SlashKeyResult {
        let list = results
        guard !list.isEmpty else { return .ignored }
        let index = min(max(0, selected), list.count - 1)
        switch key {
        case .up:
            selected = index == 0 ? list.count - 1 : index - 1
            return .moved
        case .down:
            selected = index == list.count - 1 ? 0 : index + 1
            return .moved
        case .escape:
            closed = true
            return .closed
        case .enter, .tab:
            selected = index
            closed = true
            return .take(list[index])
        }
    }

    /// Needs words when the hint is required (`<goal>`), not optional (`[tag]`).
    static func needsWords(_ command: SlashCommand) -> Bool {
        guard let hint = command.hint?.trimmingCharacters(in: .whitespacesAndNewlines), !hint.isEmpty else { return false }
        if hint.contains("<") { return true }
        return !hint.hasPrefix("[")
    }
    static func filled(_ command: SlashCommand) -> String { "/" + command.name + " " }
    static func sent(_ command: SlashCommand) -> String { "/" + command.name }
}

@MainActor @Observable final class SlashModel {
    private static let builtInTour = SlashCommand(name: "tour", about: "Show Alfred's welcome tour", hint: nil, source: "built in")
    private static func withTour(_ list: [SlashCommand]) -> [SlashCommand] {
        list.contains(where: { $0.name == "tour" }) ? list : list + [builtInTour]
    }
    var state = SlashState()
    private var loadedKey = ""

    var visible: Bool { state.visible }
    func sync(_ text: String) { state.type(text) }

    /// Nothing is kept while the server is away, and a tool with no commands shows nothing.
    func load(text: String, harness: String? = nil, project: String? = nil, agent: String? = nil, client: GatewayClient?, demo: Bool = false) async {
        sync(text)
        guard !demo, let client else {
            state.all = demo ? Self.withTour(Snapshots.commands) : [Self.builtInTour]
            loadedKey = ""
            return
        }
        guard SlashState.query(in: text) != nil else { return }
        let agentID = agent?.isEmpty == false ? agent : nil
        let tool = harness?.isEmpty == false ? harness : nil
        guard agentID != nil || tool != nil else {
            state.all = [Self.builtInTour]
            loadedKey = ""
            return
        }
        let key = [agentID ?? "", tool ?? "", project ?? ""].joined(separator: "\u{1}")
        if key == loadedKey { return }
        loadedKey = key
        state.all = [Self.builtInTour]
        do {
            let reply = try await client.commands(agent: agentID, harness: agentID == nil ? tool : nil, project: agentID == nil ? project : nil)
            try Task.checkCancellation()
            guard key == loadedKey else { return }
            state.all = Self.withTour(reply.commands)
        } catch {
            guard key == loadedKey else { return }
            state.all = [Self.builtInTour]
            loadedKey = ""
        }
    }

    func choose(_ command: SlashCommand, write: (String) -> Void, send: () -> Void) {
        state.closed = true
        if SlashState.needsWords(command) {
            write(SlashState.filled(command))
        } else {
            write(SlashState.sent(command))
            send()
        }
    }

    @discardableResult
    func key(_ key: SlashKey, text: String, write: @escaping (String) -> Void, send: @escaping () -> Void) -> Bool {
        sync(text)
        switch state.key(key) {
        case .ignored: return false
        case .moved, .closed: return true
        case .take(let command):
            choose(command, write: write, send: send)
            return true
        }
    }

    func handle(_ press: KeyPress, text: String, write: @escaping (String) -> Void, send: @escaping () -> Void) -> KeyPress.Result {
        // Arrow keys arrive marked as number pad keys: only real modifiers count.
        guard press.modifiers.isDisjoint(with: [.command, .option, .control, .shift]) else { return .ignored }
        let key: SlashKey
        if press.key == .upArrow { key = .up }
        else if press.key == .downArrow { key = .down }
        else if press.key == .tab { key = .tab }
        else if press.key == .return { key = .enter }
        else if press.key == .escape { key = .escape }
        else { return .ignored }
        return self.key(key, text: text, write: write, send: send) ? .handled : .ignored
    }
}

private struct SlashKeys: ViewModifier {
    let slash: SlashModel
    let text: String
    let write: (String) -> Void
    let send: () -> Void

    func body(content: Content) -> some View {
        content.onKeyPress(keys: [.upArrow, .downArrow, .tab, .return, .escape]) { press in
            slash.handle(press, text: text, write: write, send: send)
        }
    }
}

/// Floats right above the field, attached to it, so nothing moves and the field keeps the focus.
private struct SlashOverlay: ViewModifier {
    let slash: SlashModel
    let text: String
    let harness: String?
    let project: String?
    let agent: String?
    let client: GatewayClient?
    let demo: Bool
    let write: (String) -> Void
    let send: () -> Void
    @Environment(\.accessibilityReduceMotion) private var still

    private var taskKey: [String] {
        [SlashState.query(in: text) != nil ? "1" : "0", harness ?? "", project ?? "", agent ?? "", client == nil || demo ? "0" : "1"]
    }

    func body(content: Content) -> some View {
        content
            .onChange(of: text, initial: true) { _, value in slash.sync(value) }
            .task(id: taskKey) {
                await slash.load(text: text, harness: harness, project: project, agent: agent, client: client, demo: demo)
            }
            .aboveField(slash.visible, still: still) { SlashList(slash: slash, write: write, send: send) }
            .animation(still ? nil : .spring(duration: 0.2, bounce: 0), value: slash.visible)
    }
}

/// The list itself: same dark raised card, rows and highlight as ModelPopup.
private struct SlashList: View {
    let slash: SlashModel
    let write: (String) -> Void
    let send: () -> Void
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        let state = slash.state
        let flat = state.results
        ScrollViewReader { proxy in
            ScrollView(.vertical) {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(state.sections) { section in
                        if let title = section.title {
                            Text(title).foregroundStyle(Theme.supporting).padding(.horizontal, 10).padding(.vertical, 4)
                                .accessibilityAddTraits(.isHeader)
                        }
                        ForEach(section.commands) { command in
                            row(command, index: flat.firstIndex { $0.id == command.id } ?? 0)
                        }
                    }
                }.padding(SlashState.pad)
            }
            .scrollIndicators(.never)
            .frame(height: state.height)
            .onChange(of: state.selected) { _, _ in follow(proxy, count: flat.count, selected: state.selected) }
            .onChange(of: flat.map(\.id)) { _, _ in follow(proxy, count: flat.count, selected: state.selected) }
        }
        .font(.ui(size: 13))
        .frame(maxWidth: 380)
        .background(Theme.raised, in: RoundedRectangle(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(Theme.paper.opacity(0.12)))
        .shadow(color: .black.opacity(0.6), radius: 24, y: 10)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Slash commands")
    }

    private func row(_ command: SlashCommand, index: Int) -> some View {
        let on = slash.state.selected == index
        return Button(action: { slash.choose(command, write: write, send: send) }) {
            HStack(spacing: 10) {
                Text("/" + command.name).lineLimit(1)
                if let hint = command.hint, !hint.isEmpty { Text(hint).foregroundStyle(Theme.supporting).lineLimit(1) }
                Spacer(minLength: 8)
                if !command.about.isEmpty { Text(command.about).foregroundStyle(Theme.supporting).lineLimit(1).truncationMode(.tail) }
            }
            .padding(.horizontal, 10).frame(height: SlashState.rowHeight)
            .background(Theme.paper.opacity(on ? 0.12 : 0), in: RoundedRectangle(cornerRadius: 8))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .focusable(false)
        .onHover { over in if over { slash.state.selected = index } }
        .id(index)
        .accessibilityLabel(command.slashLabel)
        .accessibilityHint(SlashState.needsWords(command) ? "Puts the command in the message field" : "Sends the command")
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func follow(_ proxy: ScrollViewProxy, count: Int, selected: Int) {
        guard count > SlashState.maxVisible, selected >= 0, selected < count else { return }
        if still { proxy.scrollTo(selected, anchor: .center) }
        else { withAnimation(.easeOut(duration: 0.12)) { proxy.scrollTo(selected, anchor: .center) } }
    }
}

extension SlashCommand: Identifiable {
    var id: String { source + "/" + name }
    var slashLabel: String {
        var line = "/" + name
        if let hint, !hint.isEmpty { line += " " + hint }
        if !about.isEmpty { line += ", " + about }
        return line
    }
}

extension View {
    func slashKeys(_ slash: SlashModel, _ text: String, write: @escaping (String) -> Void, send: @escaping () -> Void) -> some View {
        modifier(SlashKeys(slash: slash, text: text, write: write, send: send))
    }
    func slashList(_ slash: SlashModel, text: String, harness: String? = nil, project: String? = nil, agent: String? = nil, client: GatewayClient?, demo: Bool = false, write: @escaping (String) -> Void, send: @escaping () -> Void) -> some View {
        modifier(SlashOverlay(slash: slash, text: text, harness: harness, project: project, agent: agent, client: client, demo: demo, write: write, send: send))
    }
}

extension View {
    /// Stands on the field's upper edge: a line of no height there, and the list with its bottom on that line.
    func aboveField<List: View>(_ shown: Bool, still: Bool, @ViewBuilder list: @escaping () -> List) -> some View {
        overlay(alignment: .top) {
            Color.clear.frame(height: 0).overlay(alignment: .bottomLeading) {
                if shown {
                    list().fixedSize(horizontal: false, vertical: true).padding(.bottom, 6)
                        .transition(still ? AnyTransition.identity : AnyTransition.scale(scale: 0.97, anchor: .bottomLeading).combined(with: .opacity))
                }
            }
        }
    }
}
