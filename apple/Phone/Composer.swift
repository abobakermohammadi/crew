import SwiftUI

/// The prompt: "❯", multi-line, history, slash commands and the mic.
/// Voice only ever fills the prompt; the person presses send.
struct Composer: View {
    var agent: Agent
    @Binding var path: [String]
    var sent: () -> Void
    var command: (String) -> Void
    var model = AppModel.shared
    @Environment(\.scenePhase) private var scenePhase
    @State private var dictation = Dictation()
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var error: String?
    @State private var note: String?
    /// A draft that voice says belongs to another agent.
    @State private var other: (id: String, text: String)?
    /// Position in history while going through it with the arrows.
    @State private var recalled: Int?
    @State private var unknown: String?

    private static let commands = [("/brief", "one line on everyone"), ("/stop", "stop this agent"),
                                   ("/pass", "hand its last message to another agent"), ("/team", "who works for it"),
                                   ("/clear", "clear this screen"), ("/model", "who answers: harness and model"),
                                   ("/effort", "how hard it thinks")]

    private var recorder: LiveRecorder { dictation.recorder }
    private var text: Binding<String> {
        Binding { model.outgoing[agent.id]?.text ?? "" } set: { model.outgoing[agent.id, default: .init()].text = $0 }
    }
    private var draft: String { text.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var history: [String] { model.feed(agent.id).history }
    private var matches: [(String, String)] {
        let typed = text.wrappedValue
        guard typed.hasPrefix("/"), !typed.contains(where: \.isWhitespace) else { return [] }
        return Self.commands.filter { $0.0.hasPrefix(typed) }
    }
    /// A working agent can be tried: if it is still answering, the Mac says so and you can retry.
    private var canTry: Bool { agent.canSend || agent.state == .working }
    /// Commands work even when the agent cannot take messages.
    private var canSubmit: Bool { !draft.isEmpty && (canTry || draft.hasPrefix("/")) && !recorder.isRecording }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Rectangle().fill(Theme.dim.opacity(0.5)).frame(height: 1)
            ErrorLine(text: error)
            if agent.isChief { ChiefAttachment(note: text) }
            if !agent.canSend {
                Text(agent.state == .working ? "It is busy. If your Mac can't take the message, you can retry."
                     : "Read only for now: this agent can't take messages from Crew.")
                    .foregroundStyle(Theme.yellow)
            }
            if let note { Text(note).foregroundStyle(Theme.dim) }
            if let other, let target = model.agent(other.id) {
                Button("open draft for \(target.tool) · \(target.project) ›") {
                    model.outgoing[other.id, default: .init()].text = other.text
                    self.other = nil
                    path.append(other.id)
                }
                .buttonStyle(CrewButtonStyle())
            }
            if !matches.isEmpty {
                ViewThatFits(in: .vertical) {
                    commandList
                    ScrollView { commandList }
                }
                .frame(maxHeight: 200)
            }
            // Let go and the bars squeeze down into the prompt line.
            VStack(spacing: 0) {
                if recorder.isRecording {
                    HStack {
                        Waveform(level: recorder.level)
                        Spacer()
                        Button("cancel") { dictation.cancel(text) }.buttonStyle(CrewButtonStyle(color: Theme.dim))
                    }
                    .transition(reduceMotion ? .opacity : .scale(scale: 0.05, anchor: .bottom).combined(with: .opacity))
                }
            }
            .animation(.snappy(duration: 0.2), value: recorder.isRecording)
            if dictation.transcribing { TranscribingLine() }
            prompt
        }
        .font(Theme.mono(.callout))
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
        .background(.black)
        // The words land in the prompt as they are spoken.
        .onChange(of: recorder.words) { dictation.hear(text) }
        .onChange(of: scenePhase) { if scenePhase == .background { recorder.cancel() } }
        .alert("Send \(unknown ?? "") to \(agent.tool)?",
               isPresented: Binding { unknown != nil } set: { if !$0 { unknown = nil } }, presenting: unknown) { line in
            Button("Cancel", role: .cancel) {}
            Button("Send") { send(line) }
        } message: { _ in
            Text("Crew doesn't know this command, so it goes to the agent as typed.")
        }
    }

    private var commandList: some View {
        VStack(spacing: 0) {
            ForEach(matches, id: \.0) { name, help in
                Button { submit(name) } label: {
                    HStack(spacing: 12) {
                        Text(name).foregroundStyle(Theme.orange)
                        Text(help).foregroundStyle(Theme.dim).lineLimit(1)
                        Spacer(minLength: 0)
                    }
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
            }
        }
    }

    private var prompt: some View {
        HStack(alignment: .bottom, spacing: 4) {
            Button { model.showPalette = true } label: {
                Text("❯").foregroundStyle(agent.kind.color).bold()
                    .frame(minWidth: 24, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(PressStyle())
            .accessibilityLabel("Command palette")
            ZStack(alignment: .leading) {
                if text.wrappedValue.isEmpty {
                    HStack(spacing: 4) {
                        TerminalCursor(color: agent.kind.color)
                        Text("message \(agent.tool)").foregroundStyle(Theme.dim)
                    }
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
                }
                TextField("", text: text, axis: .vertical)
                    .lineLimit(1...6)
                    // The block cursor stands in while the prompt is empty.
                    .tint(text.wrappedValue.isEmpty ? .clear : agent.kind.color)
                    .accessibilityLabel("Prompt")
                    .onKeyPress(keys: [.return], phases: .down) { press in
                        if press.modifiers.contains(.shift) || press.modifiers.contains(.option) { return .ignored }
                        submit(draft)
                        return .handled
                    }
                    .onKeyPress(.upArrow) { older() ? .handled : .ignored }
                    .onKeyPress(.downArrow) { newer() ? .handled : .ignored }
            }
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            if !history.isEmpty {
                Button { older(force: true) } label: { Image(systemName: "arrow.up") }
                    .foregroundStyle(Theme.dim)
                    .frame(width: 44, height: 44)
                    .accessibilityLabel("Previous message")
            }
            if !draft.isEmpty {
                Button { submit(draft) } label: { Image(systemName: "return") }
                    .buttonStyle(CrewButtonStyle(filled: true))
                    .disabled(!canSubmit)
                    .accessibilityLabel("Send")
            }
            if agent.isChief { ChiefAttachButton() }
            TalkButton(recorder: recorder, busy: dictation.transcribing) {
                error = nil
                note = nil
                other = nil
                dictation.begin(text.wrappedValue)
            } failed: {
                error = $0.localizedDescription
            } finished: {
                transcribe($0, $1)
            }
        }
    }

    private func submit(_ line: String) {
        let line = line.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !line.isEmpty, !recorder.isRecording else { return }
        error = nil
        note = nil
        if Self.commands.contains(where: { $0.0 == line }) {
            text.wrappedValue = ""
            command(line)
        } else if !canTry {
            return
        } else if line.hasPrefix("/") && !line.dropFirst().prefix(while: { !$0.isWhitespace }).contains("/") {
            unknown = line
        } else {
            send(line)
        }
    }

    private func send(_ line: String) {
        dictation.sent()
        note = nil
        other = nil
        text.wrappedValue = ""
        recalled = nil
        model.submit(line, to: agent.id)
        sent()
        // A multi-line field can write a pending autocorrection back after it was cleared.
        Task { if draft == line { text.wrappedValue = "" } }
    }

    /// Up arrow. Only takes over when the prompt is empty or already showing history.
    @discardableResult private func older(force: Bool = false) -> Bool {
        let browsing = recalled.map { history.indices.contains($0) && history[$0] == text.wrappedValue } ?? false
        guard !history.isEmpty, force || browsing || text.wrappedValue.isEmpty else { return false }
        let next = browsing ? max(0, (recalled ?? 0) - 1) : history.count - 1
        recalled = next
        text.wrappedValue = history[next]
        return true
    }

    private func newer() -> Bool {
        guard let at = recalled, history.indices.contains(at), history[at] == text.wrappedValue else { return false }
        recalled = at + 1 < history.count ? at + 1 : nil
        text.wrappedValue = recalled.map { history[$0] } ?? ""
        return true
    }

    private func transcribe(_ file: URL, _ words: String) {
        let id = agent.id
        dictation.finish(file: file, words: words, text: text) { try await model.voice($0, agent: id) }
            apply: { apply($0, before: $1, live: $2) }
            failed: { error = $0.localizedDescription }
    }

    /// The Mac's answer. Called only while the draft is still as talking left it.
    private func apply(_ result: VoiceDraft, before: String, live: Bool) {
        if result.kind == "brief" {
            text.wrappedValue = before
            note = result.say ?? result.text
            return
        }
        let words = result.text.isEmpty ? result.transcript : result.text
        guard !words.isEmpty else {
            if !live { note = "Didn't catch that." }
            return
        }
        if result.kind == "send", let id = result.agentId, id != agent.id, model.agent(id)?.canSend == true {
            text.wrappedValue = before
            other = (id, words)
            return
        }
        let checked = Dictation.join(before, words)
        guard checked != text.wrappedValue else { return }
        text.wrappedValue = checked
        note = live ? "✓ checked by your Mac" : result.say ?? "Draft ready. Check it, then send."
    }
}

private struct Waveform: View {
    var level: Float
    private static let shape: [CGFloat] = [0.4, 0.7, 0.5, 1, 0.8, 0.6, 0.9, 0.5, 0.7, 0.4]
    var body: some View {
        HStack(spacing: 4) {
            ForEach(Self.shape.indices, id: \.self) { i in
                Rectangle().fill(Theme.orange)
                    .frame(width: 6, height: max(4, (CGFloat(level) * Self.shape[i] * 8).rounded() * 4))
            }
        }
        .frame(height: 32)
        .animation(.linear(duration: 0.08), value: level)
        .accessibilityLabel("Recording")
    }
}
