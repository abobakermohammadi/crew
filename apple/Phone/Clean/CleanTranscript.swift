import SwiftUI

/// Plain readable text: your words in a bubble, the agent's as prose, tools folded into one grey line.
enum Block: Identifiable {
    case you(ChatMessage), said(ChatMessage, key: String), tools([ChatMessage]), met(ChatMessage)
    var id: String {
        switch self {
        case .you(let m): m.id
        case .said(_, let key): key
        case .tools(let list): "tools \(list.first?.id ?? "")"
        case .met(let m): "met \(m.id)"
        }
    }
    /// A reply keeps one identity while it is being written and after: it is named by the question before it,
    /// not by its own id, which changes when it is done.
    static func keyed(_ rows: [ChatMessage]) -> [(key: String, message: ChatMessage)] {
        var asked: String?, n = 0
        return rows.map { row in
            if row.role == .you { (asked, n) = (row.id, 0) }
            guard row.role == .agent, let asked else { return (row.id, row) }
            n += 1
            return ("reply \(asked) \(n)", row)
        }
    }
    /// The ids of the messages this block shows.
    var messages: [String] {
        switch self {
        case .you(let m): [m.id]
        case .said(let m, _): [m.id]
        case .tools(let list): list.map(\.id)
        case .met(let m): [m.id]
        }
    }
    static func from(_ rows: [ChatMessage]) -> [Block] {
        var out: [Block] = []
        for (key, row) in keyed(rows) {
            switch row.role {
            case .you: out.append(.you(row))
            case .agent: out.append(.said(row, key: key))
            case .tool:
                if row.card == "met" { out.append(.met(row)) }
                else if case .tools(let list) = out.last { out[out.count - 1] = .tools(list + [row]) }
                else { out.append(.tools([row])) }
            }
        }
        return out
    }
}

/// "Edit(page.tsx)" or name "Bash" with the command as text.
struct ToolCall {
    var name: String, what: String
    init(_ m: ChatMessage) {
        if let name = m.name, !name.isEmpty {
            (self.name, what) = (name, m.text)
        } else if let open = m.text.firstIndex(of: "("), m.text.hasSuffix(")"), !m.text[..<open].contains(" ") {
            name = String(m.text[..<open])
            what = String(m.text[m.text.index(after: open)..<m.text.index(before: m.text.endIndex)])
        } else {
            (name, what) = ("", m.text)
        }
    }
    enum Kind: CaseIterable { case edit, read, run, search, other }
    var kind: Kind {
        switch name {
        case "Edit", "MultiEdit", "Write", "Update", "NotebookEdit", "apply_patch": .edit
        case "Read": .read
        case "Bash", "shell", "exec_command": .run
        case "Grep", "Glob", "WebSearch", "Search": .search
        default: .other
        }
    }

    /// The line in the chat: what kind of steps and how many, never a command or a path.
    static func calm(_ rows: [ChatMessage], running: Bool = false) -> String {
        // A line with no tool name is already a sentence, like Alfred's notes.
        if rows.count == 1, let one = rows.first, ToolCall(one).name.isEmpty { return ToolCall(one).what }
        let calls = rows.map(ToolCall.init)
        let parts: [String] = Kind.allCases.compactMap { kind in
            let list = calls.filter { $0.kind == kind }
            guard !list.isEmpty else { return nil }
            let n = kind == .edit || kind == .read ? Set(list.map(\.what)).count : list.count
            return switch kind {
            case .edit: n == 1 ? "\(running ? "editing" : "edited") a file" : "edited \(n) files"
            case .read: n == 1 ? "\(running ? "reading" : "read") a file" : "read \(n) files"
            case .run: n == 1 ? "\(running ? "running" : "ran") a command" : "ran \(n) commands"
            case .search: n == 1 ? (running ? "searching" : "searched once") : "searched \(n) times"
            case .other: n == 1 ? (running ? "working on a step" : "1 step") : "\(n) steps"
            }
        }
        let line = parts.joined(separator: ", ")
        return line.prefix(1).uppercased() + line.dropFirst()
    }

    static func summary(_ rows: [ChatMessage]) -> String {
        if rows.count == 1, let one = rows.first {
            let call = ToolCall(one)
            if call.name.isEmpty { return call.what }
            let verb = switch call.kind {
            case .edit: one.status == "running" ? "Editing" : "Edited"
            case .read: one.status == "running" ? "Reading" : "Read"
            case .run: one.status == "running" ? "Running" : "Ran"
            case .search: one.status == "running" ? "Searching" : "Searched"
            case .other: call.name
            }
            return "\(verb) \(call.what)"
        }
        let calls = rows.map(ToolCall.init)
        let parts: [String] = Kind.allCases.compactMap { kind in
            let list = calls.filter { $0.kind == kind }
            guard !list.isEmpty else { return nil }
            let n = kind == .edit || kind == .read ? Set(list.map(\.what)).count : list.count
            let s = n == 1 ? "" : "s"
            return switch kind {
            case .edit: "edited \(n) file\(s)"
            case .read: "read \(n) file\(s)"
            case .run: "ran \(n) command\(s)"
            case .search: "searched \(n) time\(s)"
            case .other: "\(n) step\(s)"
            }
        }
        let line = parts.joined(separator: ", ")
        return line.prefix(1).uppercased() + line.dropFirst()
    }
}

/// Your message, on the right.
struct YouBubble: View {
    var text: String
    /// Off where the chat brings its own, fuller menu.
    var copies = true
    @Environment(\.dynamicTypeSize) private var type
    @ScaledMetric(relativeTo: .callout) private var leading: CGFloat = 4
    var body: some View {
        // The gateway lists attached files by path under the words: here they are just counted.
        let parts = text.components(separatedBy: "\n\nAttached files (open them):")
        let attached = parts.count > 1 ? parts[1].split(separator: "\n").count : 0
        VStack(alignment: .trailing, spacing: 4) {
            Text(parts[0])
            if attached > 0 {
                Label("\(attached) file\(attached == 1 ? "" : "s")", systemImage: "paperclip").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
            }
        }
            .fixedSize(horizontal: false, vertical: true)
            .font(Dial.text(.body))
            .lineSpacing(leading)
            .padding(.horizontal, 15).padding(.vertical, 11)
            .foregroundStyle(Dial.ink)
            .background(Dial.bubble, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
            .frame(maxWidth: .infinity, alignment: .trailing)
            .padding(.leading, type.isAccessibilitySize ? 12 : 36)
            .contextMenu { if copies { Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = text } } }
    }
}

/// A message on its way: waiting its turn, sending, sent, or failed with "Try again" and "Edit".
struct OutgoingBubble: View {
    var message: OutgoingMessage
    /// Gets the chat, the words and the files back for the field.
    var edit: (_ chat: String, _ text: String, _ files: [Attachment]) -> Void
    /// A chat that is open on the Mac offers these instead of a retry.
    var newChat: ((String) -> Void)? = nil
    var model = AppModel.shared

    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            YouBubble(text: message.text).opacity(message.state == .waiting || message.state == .sending ? 0.55 : 1)
            if !message.files.isEmpty {
                Label("\(message.files.count) file\(message.files.count == 1 ? "" : "s")", systemImage: "paperclip")
                    .font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
            }
            switch message.state {
            case .waiting: quiet("Waiting its turn")
            // A new chat says what it is doing in its own line.
            case .sending: if message.new == nil { quiet("Sending…") }
            case .sent: quiet("Sent to your Mac")
            case .failed(let why):
                Label(why, systemImage: "exclamationmark.circle").font(Dial.text(.footnote)).foregroundStyle(Dial.red)
                    .multilineTextAlignment(.trailing)
                ButtonRow {
                    if let better = model.route.better[message.id], var new = message.new {
                        Button("Use \(better.label) (\(better.left)% left)") {
                            new.account = better.id
                            model.outbox.retry(message.id, with: new)
                        }
                        .buttonStyle(CleanButtonStyle(primary: true))
                    }
                    if let newChat, why.contains("open on your Mac") {
                        Button("New chat") { newChat(message.text) }.buttonStyle(CleanButtonStyle(primary: true))
                    } else {
                        Button("Try again") { model.outbox.retry(message.id) }.buttonStyle(CleanButtonStyle())
                    }
                    Button("Edit") {
                        if let back = model.outbox.edit(message.id) { edit(back.chat, back.text, back.files) }
                    }
                    .buttonStyle(CleanButtonStyle())
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }

    private func quiet(_ text: String) -> some View {
        Text(text).font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
    }
}

extension AppModel {
    /// "Edit" on a failed message: the words and files go back to that chat's field.
    func takeBack(_ chat: String, _ text: String, _ files: [Attachment]) {
        let typed = outgoing[chat]?.text ?? ""
        outgoing[chat, default: .init()].text = typed.isEmpty ? text : text + "\n\n" + typed
        if !files.isEmpty { restored[chat, default: []].append(contentsOf: files) }
    }
}

/// Tool calls as one grey line; tap for each call, tap a call for its diff or output.
struct ToolsLine: View {
    var rows: [ChatMessage]
    var feed: TerminalFeed
    @State private var open = false
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        let failed = rows.contains { $0.status == "error" }
        let running = rows.last { $0.status == "running" }
        VStack(alignment: .leading, spacing: 4) {
            Button {
                withAnimation(still ? nil : open ? Clean.ink : Clean.reveal) {
                    open.toggle()
                    // One call: its details are what you wanted.
                    if open && rows.count == 1, let id = rows.first?.id { feed.expanded.insert(id) }
                }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "chevron.right").font(Dial.text(.caption2).weight(.bold)).rotationEffect(.degrees(open ? 90 : 0))
                    Text(running.map { ToolCall.calm([$0], running: true) } ?? ToolCall.calm(rows)).lineLimit(1)
                    if running != nil { Dots() }
                    if failed { Image(systemName: "exclamationmark.circle").foregroundStyle(Dial.red).accessibilityLabel("Failed") }
                    Spacer(minLength: 0)
                }
                .font(Dial.text(.subheadline)).foregroundStyle(Clean.dim)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(PressStyle())
            .accessibilityValue(running == nil ? "" : "Working")
            if open {
                VStack(alignment: .leading, spacing: 4) { ForEach(rows) { detail($0) } }
                    .padding(.leading, 8)
                    .overlay(alignment: .leading) { Rectangle().fill(Dial.ink.opacity(0.18)).frame(width: 1) }
                    .padding(.leading, 18)
                    .transition(.opacity)
            }
        }
    }

    @ViewBuilder private func detail(_ row: ChatMessage) -> some View {
        let shown = feed.expanded.contains(row.id)
        VStack(alignment: .leading, spacing: 6) {
            if rows.count > 1 {
                Button {
                    if feed.expanded.remove(row.id) == nil { feed.expanded.insert(row.id) }
                } label: {
                    Text(ToolCall.summary([row])).font(Dial.text(.footnote))
                        .foregroundStyle(row.status == "error" ? Dial.red : Dial.ink.opacity(0.8))
                        .lineLimit(shown ? nil : 1)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
            }
            if shown {
                // One step alone has no row of its own: its command is shown here, after the tap.
                if rows.count == 1 { Text(ToolCall.summary([row])).font(Dial.text(.footnote)).textSelection(.enabled) }
                body(of: row)
            }
        }
    }

    @ViewBuilder private func body(of row: ChatMessage) -> some View {
        if let diff = row.diff, !diff.isEmpty {
            block {
                ForEach(Array(diff.enumerated()), id: \.offset) { _, line in
                    Text("\(line.sign) \(line.text)")
                        .foregroundStyle(line.sign == "-" ? Dial.red : Dial.ink.opacity(line.sign == "+" ? 1 : 0.6))
                }
            }
        } else if let output = row.output, !output.isEmpty {
            block { Text(output) }
        } else {
            block { Text(row.text) }
        }
    }

    private func block(@ViewBuilder content: () -> some View) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            VStack(alignment: .leading, spacing: 2, content: content)
                .font(.system(.footnote, design: .monospaced))
                .textSelection(.enabled)
                .padding(12)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Dial.box, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}
