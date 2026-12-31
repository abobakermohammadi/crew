// Terminal pieces for the session screen, used by iPhone and Watch: the feed (row model),
// spinner, dot, cursor, typed-in text, light markdown, tool output, diff and live line.
// Rows set no font of their own: apply a monospaced font to the container.
import SwiftUI

// MARK: - Row model

/// What one session screen shows. Rows are `ChatMessage`s, so their identity is the message id.
@MainActor @Observable final class TerminalFeed {
    /// A message you sent that the chat does not show yet.
    struct Outgoing: Identifiable, Equatable {
        /// The request id. A retry reuses it, so the gateway never sends twice.
        let id: UUID
        var text: String
        /// The gateway accepted it.
        var sent = false
        /// Why it failed; show "retry".
        var failed: String?
        fileprivate var known: Set<String>
    }

    private(set) var messages: [ChatMessage] = []
    private(set) var live: LiveTurn?
    private(set) var rev: String?
    private(set) var loaded = false
    /// Rows that are new or grew, and should type in.
    private(set) var fresh: Set<String> = []
    private(set) var outbox: [Outgoing] = []
    /// Rows whose output is opened.
    var expanded: Set<String> = []
    /// Sent messages, oldest first, for the up arrow.
    private(set) var history: [String] = []
    private var cleared: Set<String> = []

    var rows: [ChatMessage] { cleared.isEmpty ? messages : messages.filter { !cleared.contains($0.id) } }

    func apply(_ chat: Chat) {
        if loaded {
            let old = Dictionary(messages.map { ($0.id, $0.text) }, uniquingKeysWith: { first, _ in first })
            for m in chat.messages where m.role != .you && old[m.id] != m.text { fresh.insert(m.id) }
        }
        if messages != chat.messages { messages = chat.messages }
        if live != chat.live { live = chat.live }
        rev = chat.rev
        loaded = true
        reconcile()
    }

    /// Drops sent lines once the chat has them.
    private func reconcile() {
        var used: Set<String> = []
        outbox.removeAll { item in
            guard let match = messages.first(where: {
                $0.role == .you && !item.known.contains($0.id) && !used.contains($0.id) && Self.same($0.text, item.text)
            }) else { return false }
            used.insert(match.id)
            return true
        }
    }

    private static func same(_ a: String, _ b: String) -> Bool {
        func key(_ s: String) -> Substring {
            // The gateway lists attached files under the words that were typed.
            (s.components(separatedBy: "\n\nAttached files (open them):").first ?? s).replacingOccurrences(of: "\u{200B}", with: "").trimmingCharacters(in: .whitespacesAndNewlines).prefix(200)
        }
        return key(a) == key(b)
    }

    func typed(_ id: String) { fresh.remove(id) }

    /// Clears the screen only; the conversation on the Mac is untouched.
    func clear() {
        cleared.formUnion(messages.map(\.id))
        outbox.removeAll { $0.sent || $0.failed != nil }
    }

    /// Adds a "sending" line. The same text that failed before keeps its request id.
    func queue(_ text: String) -> Outgoing {
        if history.last != text { history.append(text) }
        if let i = outbox.firstIndex(where: { $0.failed != nil && $0.text == text }) {
            outbox[i].failed = nil
            return outbox[i]
        }
        let item = Outgoing(id: UUID(), text: text, known: Set(messages.map(\.id)))
        outbox.append(item)
        return item
    }

    func retrying(_ id: UUID) { update(id) { $0.failed = nil } }
    func confirmed(_ id: UUID) { update(id) { $0.sent = true }; reconcile() }
    func failed(_ id: UUID, _ why: String) { update(id) { $0.failed = why } }
    private func update(_ id: UUID, _ change: (inout Outgoing) -> Void) {
        if let i = outbox.firstIndex(where: { $0.id == id }) { change(&outbox[i]) }
    }
}

extension Approval {
    /// The gateway's answers dictionary: question text to the chosen labels, in option order.
    /// `picked` is keyed by question index.
    func answers(picked: [Int: Set<String>]) -> [String: String]? {
        guard let questions, !questions.isEmpty else { return nil }
        return Dictionary(questions.enumerated().map { index, q in
            (q.question, q.options.map(\.label).filter { picked[index, default: []].contains($0) }.joined(separator: ", "))
        }, uniquingKeysWith: { first, _ in first })
    }
}

// MARK: - Moving parts

/// The CLI's spinner glyph.
struct TerminalSpinner: View {
    var kind: AgentKind = .claude
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if reduceMotion {
            Text("✻").accessibilityHidden(true)
        } else {
            let glyphs = CellText.spinner(kind)
            TimelineView(.periodic(from: .now, by: 0.12)) { context in
                Text(glyphs[Int(context.date.timeIntervalSinceReferenceDate / 0.12) % glyphs.count])
            }
            .accessibilityHidden(true)
        }
    }
}

/// "●" for a tool: blinks while running, green when fine, red on error.
struct TerminalDot: View {
    var status: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        switch status {
        case "running":
            if reduceMotion {
                Text("●").foregroundStyle(Theme.dim)
            } else {
                TimelineView(.periodic(from: .now, by: 0.5)) { context in
                    Text("●").foregroundStyle(Theme.dim)
                        .opacity(Int(context.date.timeIntervalSinceReferenceDate / 0.5) % 2 == 0 ? 1 : 0.2)
                }
            }
        case "error": Text("●").foregroundStyle(Theme.red)
        default: Text("●").foregroundStyle(Theme.green)
        }
    }
}

/// Blinking block cursor.
struct TerminalCursor: View {
    var color = Theme.orange
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if reduceMotion {
            Text("█").foregroundStyle(color).accessibilityHidden(true)
        } else {
            TimelineView(.periodic(from: .now, by: 0.55)) { context in
                Text("█").foregroundStyle(color)
                    .opacity(Int(context.date.timeIntervalSinceReferenceDate / 0.55) % 2 == 0 ? 1 : 0)
            }
            .accessibilityHidden(true)
        }
    }
}

/// "✻ Cooking… (42s · 3.1k tokens)". Put a stop button next to it.
struct TerminalLiveLine: View {
    var live: LiveTurn
    var color: Color
    var kind: AgentKind = .claude

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let seconds = max(0, Int(context.date.timeIntervalSince1970 - Double(live.startedAt) / 1000))
            var parts = [seconds < 60 ? "\(seconds)s" : "\(seconds / 60)m \(seconds % 60)s"]
            if let tokens = live.tokens {
                parts.append(tokens < 1000 ? "\(tokens) tokens" : String(format: "%.1fk tokens", Double(tokens) / 1000))
            }
            if let queued = live.queued, queued > 0 { parts.append("\(queued) queued") }
            return HStack(alignment: .firstTextBaseline, spacing: 6) {
                TerminalSpinner(kind: kind).foregroundStyle(color).frame(minWidth: 12)
                Text("\(Text("\(live.verb)…").foregroundStyle(color)) \(Text("(\(parts.joined(separator: " · ")))").foregroundStyle(Theme.dim))")
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Working: \(live.verb)")
    }
}

// MARK: - Text

/// Light markdown that types itself in. A batch of any size finishes within about a third of a second.
struct TerminalText: View {
    var text: String
    var typing: Bool
    var done: () -> Void = {}
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var shown: Int?

    var body: some View {
        let count = shown ?? (typing && !reduceMotion ? 0 : text.count)
        TerminalMarkdown(text: typing && count < text.count ? String(text.prefix(count)) : text)
            .task(id: text) {
                let total = text.count
                var at = min(shown ?? (typing ? 0 : total), total)
                if typing && !reduceMotion {
                    let step = max(3, (total - at) / 12)
                    while at < total {
                        at = min(total, at + step)
                        shown = at
                        try? await Task.sleep(for: .milliseconds(25))
                        if Task.isCancelled { return }
                    }
                }
                shown = total
                done()
            }
    }
}

/// Bold, inline code, code blocks, lists and headings. Nothing else, and no tappable links:
/// agent text is untrusted.
struct TerminalMarkdown: View {
    var text: String

    private enum Block { case line(String), item(String, String), heading(String), code(String) }

    private var blocks: [Block] {
        var out: [Block] = [], code: [Substring]?
        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("```") {
                if let lines = code { out.append(.code(lines.joined(separator: "\n"))); code = nil } else { code = [] }
            } else if code != nil {
                code?.append(line)
            } else if trimmed.hasPrefix("- ") || trimmed.hasPrefix("* ") || trimmed.hasPrefix("• ") {
                out.append(.item("-", String(trimmed.dropFirst(2))))
            } else if let dot = trimmed.firstIndex(of: "."), trimmed[..<dot].count < 3, Int(trimmed[..<dot]) != nil,
                      trimmed[trimmed.index(after: dot)...].hasPrefix(" ") {
                out.append(.item(String(trimmed[...dot]), String(trimmed[dot...].dropFirst(2))))
            } else if trimmed.hasPrefix("#") {
                out.append(.heading(trimmed.drop { $0 == "#" }.trimmingCharacters(in: .whitespaces)))
            } else {
                out.append(.line(String(line)))
            }
        }
        if let lines = code { out.append(.code(lines.joined(separator: "\n"))) }
        return out
    }

    #if os(macOS)
    private static let cli = true  // Theme.blue follows the look by itself on the Mac.
    #else
    private static var cli: Bool { UserDefaults.standard.string(forKey: "style") == "cli" }
    #endif

    private static func inline(_ s: String) -> AttributedString {
        let cli = Self.cli
        var out = (try? AttributedString(markdown: s, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            ?? AttributedString(s)
        for run in out.runs {
            out[run.range].link = nil
            // Blue belongs to the CLI look only; the clean look lets code take the colour of the text around it.
            if cli, run.inlinePresentationIntent?.contains(.code) == true { out[run.range].foregroundColor = Theme.blue }
        }
        return out
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                switch block {
                case .line(let s): Text(Self.inline(s))
                case .heading(let s): Text(Self.inline(s)).bold()
                case .item(let marker, let s):
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(marker).foregroundStyle(Theme.dim)
                        Text(Self.inline(s))
                    }
                case .code(let s):
                    Text(s.isEmpty ? " " : s)
                        .padding(6)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Theme.panel)
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

// MARK: - Tool rows

/// Red and green changed lines. Shows `limit` lines, or all when nil.
struct TerminalDiff: View {
    var lines: [DiffLine]
    var limit: Int?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(lines.prefix(limit ?? lines.count).enumerated()), id: \.offset) { _, line in
                let color = line.sign == "+" ? Theme.green : line.sign == "-" ? Theme.red : Theme.dim
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(line.sign.isEmpty ? " " : line.sign)
                    Text(line.text.isEmpty ? " " : line.text).fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                }
                .foregroundStyle(color)
                .background(color.opacity(line.sign == "+" || line.sign == "-" ? 0.12 : 0))
            }
        }
    }
}

/// One row: "> you", "● agent", or "● Tool(args)" with its "└" output and diff.
struct TerminalRow: View {
    var message: ChatMessage
    var typing = false
    var expanded = false
    var toggle: () -> Void = {}
    var typed: () -> Void = {}

    private static let outputLines = 3
    private static let diffLines = 8

    static func title(_ m: ChatMessage) -> String {
        guard let name = m.name, !name.isEmpty else { return m.text }
        if m.text.isEmpty { return name }
        return m.text.hasPrefix(name) ? m.text : "\(name)(\(m.text))"
    }

    /// Everything in the row, for copying.
    static func plain(_ m: ChatMessage) -> String {
        guard m.role == .tool else { return m.text }
        return ([title(m), m.output ?? ""] + (m.diff ?? []).map { "\($0.sign) \($0.text)" })
            .filter { !$0.isEmpty }.joined(separator: "\n")
    }

    private var output: [Substring] {
        guard let text = message.output, !text.isEmpty else { return [] }
        return text.split(separator: "\n", omittingEmptySubsequences: false)
    }
    private var hidden: Int {
        max(0, output.count - Self.outputLines) + max(0, (message.diff?.count ?? 0) - Self.diffLines)
    }

    var body: some View {
        content
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
            .onTapGesture { if hidden > 0 { toggle() } }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(spoken)
            .accessibilityAddTraits(hidden > 0 ? .isButton : [])
            .accessibilityHint(hidden > 0 ? (expanded ? "Collapses the output" : "Shows \(hidden) more lines") : "")
            .accessibilityAction { if hidden > 0 { toggle() } }
    }

    private var spoken: String {
        switch message.role {
        case .you: "You: \(message.text)"
        case .agent: message.text
        case .tool:
            "Tool \(Self.title(message)), \(message.status == "running" ? "running" : message.status == "error" ? "failed" : "done"). "
                + (expanded ? Self.plain(message) : output.prefix(Self.outputLines).joined(separator: "\n"))
                + (message.diff.map { d in " \(d.filter { $0.sign == "+" }.count) lines added, \(d.filter { $0.sign == "-" }.count) removed." } ?? "")
        }
    }

    @ViewBuilder private var content: some View {
        switch message.role {
        case .you:
            Text("> \(message.text)")
                .foregroundStyle(Theme.paper.opacity(0.85))
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 6).padding(.vertical, 3)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.panel)
        case .agent:
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text("●").foregroundStyle(.white)
                TerminalText(text: message.text, typing: typing, done: typed).foregroundStyle(.white)
            }
        case .tool:
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    TerminalDot(status: message.status)
                    // A journal line (empty tool name) stays quiet.
                    Text(Self.title(message)).fontWeight(message.name == "" ? .regular : .bold)
                        .foregroundStyle(message.name == "" ? Theme.dim : .white).lineLimit(expanded ? nil : 3)
                }
                if !output.isEmpty || message.diff?.isEmpty == false {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text("└").foregroundStyle(Theme.dim)
                        VStack(alignment: .leading, spacing: 2) {
                            if !output.isEmpty {
                                Text(output.prefix(expanded ? output.count : Self.outputLines).joined(separator: "\n"))
                                    .foregroundStyle(message.status == "error" ? Theme.red : Theme.dim)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            if let diff = message.diff, !diff.isEmpty {
                                TerminalDiff(lines: diff, limit: expanded ? nil : Self.diffLines)
                            }
                            if hidden > 0 {
                                Text(expanded ? "show less" : "… +\(hidden) lines").foregroundStyle(Theme.dim)
                            }
                        }
                    }
                    .padding(.leading, 12)
                }
            }
        }
    }
}
