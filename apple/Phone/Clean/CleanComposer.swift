import SwiftUI

/// The field, "+", who answers, the mic and send. No commands to know: everything is a button.
/// Voice only fills the field; the person presses send.
struct CleanComposer: View {
    var agent: Agent
    @Binding var path: [String]
    var sent: () -> Void
    /// Whether this session's model, effort and permissions can be changed from here.
    var canPick = false
    var handoff: (() -> Void)? = nil
    /// Counts up when the model window is asked for from outside (Alfred's menu).
    var models = 0
    var model = AppModel.shared
    var clean = CleanModel.shared
    var dictation: Dictation
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var still
    @Environment(\.dynamicTypeSize) private var type
    @State private var error: String?
    @State private var note: String?
    /// A draft that voice says belongs to another agent.
    @State private var other: (id: String, text: String)?
    @State private var unknown: String?
    @State private var stopping = false
    @State private var files: [Attachment] = []
    @State private var notes: PictureShow?
    /// The harness list, for the model window and the permission modes.
    @State private var picker: PickerModel?
    @State private var showModels = false
    @State private var mode: String?
    @State private var handingOver = false
    /// The pick when the model window opened: only a change made in it is applied.
    @State private var opened: Pick?

    private var recorder: LiveRecorder { dictation.recorder }
    private var text: Binding<String> {
        Binding { model.outgoing[agent.id]?.text ?? "" } set: { model.outgoing[agent.id, default: .init()].text = $0 }
    }
    private var draft: String { text.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var canTry: Bool { agent.canSend || agent.canQueue == true || agent.state == .working }
    private var running: Bool { agent.state == .working && !openOnMac }
    private var openOnMac: Bool { agent.openOnMac == true }
    private var project: CrewProject? { clean.projects?.projects.first { $0.name == agent.project } }
    private var stoppable: Bool { agent.canStop && draft.isEmpty && files.isEmpty && !recorder.isRecording }
    private var hasMessage: Bool { !draft.isEmpty || !files.isEmpty }
    /// Antigravity and another computer's sessions can't take files through the gateway.
    private var canAttach: Bool {
        !openOnMac && agent.kind != .antigravity
            && clean.health?.machines.first { $0.name == agent.machine }?.platform != "windows"
    }
    private var modes: [HarnessMode] { agent.isChief ? [] : picker?.harness?.modes ?? [] }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            CleanError(text: error)
            if agent.isChief { CleanAttachment(note: text) }
            if openOnMac {
                if agent.mode == "full" { FullAccessMark().frame(maxWidth: .infinity) }
                openCard
            } else if !canTry {
                Text("Read only for now: this agent can't take messages from Crew.")
                    .font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
            }
            if let note { Text(note).font(Dial.text(.footnote)).foregroundStyle(Clean.dim) }
            if let other, let target = model.agent(other.id) {
                Button("Open draft for \(toolName(target.tool)), \(target.project)") {
                    model.outgoing[other.id, default: .init()].text = other.text
                    self.other = nil
                    path.append(other.id)
                }
                .buttonStyle(CleanButtonStyle())
            }
            if dictation.transcribing { Text("Writing it down…").font(Dial.text(.footnote)).foregroundStyle(Clean.dim) }
            if !openOnMac {
                SlashMenu(agent: agent, text: text.wrappedValue) { command in
                    let words = "/" + command.name
                    if Slash.needsWords(command) { text.wrappedValue = words + " " } else { send(words) }
                }
                if running && hasMessage { afterThis }
                field
            }
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
        .task(id: agent.id) {
            mode = UserDefaults.standard.string(forKey: "mode.\(agent.id)")
            if canPick { await reload() }
            if model.screen == "picker" {
                opened = picker?.pick
                showModels = true
            }
        }
        .onChange(of: models) {
            opened = picker?.pick
            showModels = picker != nil
        }
        .sheet(isPresented: $showModels, onDismiss: closePicker) {
            if let picker { CleanPicker(picker: picker) }
        }
        .alert("Continue with \(picker?.line.replacingOccurrences(of: " · ", with: ", ") ?? "")?", isPresented: $handingOver) {
            Button("Go back", role: .cancel) { Task { await reload() } }
            Button("Continue") { applyPick() }
        } message: {
            Text("It starts a new chat there with a summary of this one.")
        }
        .onChange(of: model.restored[agent.id], initial: true) {
            if let back = model.restored.removeValue(forKey: agent.id) { files.append(contentsOf: back) }
        }
        // The words land in the field as they are spoken.
        .onChange(of: recorder.words) { dictation.hear(text) }
        .onChange(of: scenePhase) { if scenePhase == .background { recorder.cancel() } }
        .alert("Send \(unknown ?? "") to \(toolName(agent.tool))?",
               isPresented: Binding { unknown != nil } set: { if !$0 { unknown = nil } }, presenting: unknown) { line in
            Button("Cancel", role: .cancel) {}
            Button("Send") { send(line) }
        } message: { _ in
            Text("It goes to the agent exactly as typed.")
        }
    }

    /// A chat that can't be answered from here: one short line and one button instead of the field.
    private var openCard: some View {
        VStack(spacing: 8) {
            Text("This chat is open on your Mac.").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
            ButtonRow {
                if !draft.isEmpty {
                    Button("Copy text") { UIPasteboard.general.string = draft }.buttonStyle(CleanButtonStyle())
                }
                Button("Start a new chat here") {
                    Task {
                        if project == nil { await clean.refresh() }
                        clean.sheet = .newChat(project, task: draft)
                    }
                }
                .buttonStyle(CleanButtonStyle(primary: true))
            }
        }
        .frame(maxWidth: .infinity)
    }

    /// While it answers: the arrow lines the words up, this puts them in now.
    private var afterThis: some View {
        HStack(spacing: 8) {
            Text("Goes out after this answer").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
            Spacer(minLength: 4)
            // Files can't go into a running turn, and stopping it would lose them.
            if files.isEmpty && (agent.canSteer == true || agent.canStop) {
                Button(agent.canSteer == true ? "Send now" : "Stop and send now") { steer() }
                    .font(Dial.text(.footnote).weight(.semibold)).buttonStyle(CleanTextAction())
            }
        }
        .padding(.horizontal, 8)
    }

    private func steer() {
        let line = draft
        guard !line.isEmpty else { return }
        dictation.sent()
        error = nil
        note = nil
        text.wrappedValue = ""
        sent()
        Task {
            do {
                let result = try await model.sendNow(line, to: agent)
                if result.queued == true { note = "Goes out after this answer" }
                else if result.steered == true { note = "Put into the running answer." }
                else if result.interrupted == true { note = "Stopped the answer to send this now." }
            } catch {
                // Never lost: the words go back into the field.
                model.takeBack(agent.id, line, [])
                self.error = error.localizedDescription
            }
        }
    }

    /// One line that grows: plus, the words, microphone, send. What it may do and who answers sit below.
    private var field: some View {
        VStack(alignment: .leading, spacing: 2) {
            if recorder.isRecording {
                HStack {
                    Label("Listening", systemImage: "waveform").font(Dial.text(.subheadline))
                    Spacer()
                    Button("Cancel") { dictation.cancel(text) }.font(Dial.text(.subheadline)).foregroundStyle(Clean.dim).buttonStyle(CleanTextAction())
                }
                .padding(.horizontal, 8)
            }
            if !agent.isChief {
                AttachChips(files: $files) { file in
                    let shots = files.filter(\.isPicture)
                    notes = shots.firstIndex { $0.id == file.id }.map { PictureShow.local(shots, index: $0, chat: agent.id) }
                }
                // A sent picture leaves the field, so it never goes twice.
                .pictureNotes($notes) { original in files.removeAll { $0.id == original } }
            }
            HStack(alignment: .bottom, spacing: 2) {
                plus.frame(width: 44, height: 44)
                TextField("", text: text, prompt: Text(agent.isChief ? "Message Alfred" : "Message \(toolName(agent.tool))").foregroundStyle(Clean.dim), axis: .vertical)
                    .accessibilityLabel(agent.isChief ? "Message Alfred" : "Message \(toolName(agent.tool))")
                    .lineLimit(1...(type.isAccessibilitySize ? 2 : 8))
                    .font(Dial.text(.body))
                    .padding(.vertical, 11)
                    .frame(minHeight: 44)
                    .onKeyPress(keys: [.return], phases: .down) { press in
                        if press.modifiers.contains(.shift) || press.modifiers.contains(.option) { return .ignored }
                        submit()
                        return .handled
                    }
                // Dictation only: the words land in the field, and you press send.
                TalkButton(recorder: recorder, busy: dictation.transcribing, clean: true) {
                    error = nil
                    note = nil
                    other = nil
                    dictation.begin(text.wrappedValue)
                } failed: {
                    error = $0.localizedDescription
                } finished: {
                    transcribe($0, $1)
                }
                Button { stoppable ? stop() : submit() } label: {
                    Image(systemName: stoppable ? "stop.fill" : "arrow.up")
                        .font(.system(.footnote, weight: .bold))
                        .foregroundStyle(Dial.page)
                        .frame(width: 30, height: 30)
                        .background(Dial.ink, in: Circle())
                        .frame(width: 40, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
                .disabled(stoppable ? stopping : !hasMessage || !canTry || recorder.isRecording)
                .opacity(stoppable || (hasMessage && canTry) ? 1 : 0.35)
                .accessibilityLabel(stoppable ? "Stop agent" : "Send")
            }
            .padding(.horizontal, 4).padding(.vertical, 1)
            .darkCapsule(radius: 24)
            if canPick && !agent.isChief { underField }
            else if agent.mode == "full" { FullAccessMark().padding(.horizontal, 12) }
        }
    }

    private var underField: some View {
        HStack(spacing: 4) {
            // What the Mac says wins: full access is always on show.
            if !modes.isEmpty { ModeMenu(modes: modes, selected: agent.mode == "full" ? "full" : mode, choose: setMode) }
            else if agent.mode == "full" { FullAccessMark() }
            Spacer(minLength: 0)
            Button {
                opened = picker?.pick
                showModels = true
            } label: {
                Text(modelLine(agent.model ?? toolName(agent.tool), agent.effort))
                    .font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                    .lineLimit(2)
                    .padding(.horizontal, 4)
                    .cleanTarget()
            }
            .buttonStyle(PressStyle())
            .accessibilityHint("Model and effort")
        }
        .padding(.horizontal, 4)
    }

    @ViewBuilder private var plus: some View {
        if agent.isChief {
            ChiefAttachButton(clean: true)
        } else {
            AttachMenu(files: $files, allowed: canAttach, failed: { error = $0 }) {
                if project != nil { Button("New chat in \(agent.project)", systemImage: "square.and.pencil") { newChat() } }
                if let handoff, model.feed(agent.id).rows.contains(where: { $0.role == .agent }) {
                    Button("Pass to another agent", systemImage: "arrowshape.turn.up.right", action: handoff)
                }
                Button("Clear this screen", systemImage: "eraser") { model.feed(agent.id).clear() }
            }
        }
    }

    private func reload() async {
        let new = PickerModel(agent: agent)
        picker = new
        await model.load(new)
    }

    /// What was picked counts as soon as the window closes.
    private func closePicker() {
        guard let picker, picker.loaded, picker.pick != opened else { return }
        if picker.handsOff { handingOver = true } else { applyPick() }
    }

    private func applyPick() {
        guard let picker else { return }
        error = nil
        Task {
            do {
                let change = try await model.apply(picker)
                if let id = change.agentId, id != agent.id { path.append(id) }
            } catch {
                self.error = "Not changed. \(error.localizedDescription)"
                await reload()
            }
        }
    }

    private func setMode(_ chosen: HarnessMode, confirmed: Bool) {
        error = nil
        Task {
            do {
                try await model.setMode(agent.id, mode: chosen.id, confirmFull: confirmed)
                mode = chosen.id
                UserDefaults.standard.set(chosen.id, forKey: "mode.\(agent.id)")
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func newChat() {
        if let project { clean.sheet = .newChat(project, task: draft) }
    }

    private func stop() {
        stopping = true
        error = nil
        Task {
            defer { stopping = false }
            do { try await model.stop(agent.id) } catch { self.error = error.localizedDescription }
        }
    }

    private func submit() {
        let line = draft.isEmpty && !files.isEmpty ? "Look at the attached files." : draft
        guard !line.isEmpty, !recorder.isRecording, canTry, !openOnMac else { return }
        if WelcomeRule.isTourCommand(line) {
            text.wrappedValue = ""
            clean.openWelcomeTour()
            return
        }
        error = nil
        note = nil
        // A slash command goes to the agent only after a yes.
        if line.hasPrefix("/") && !line.dropFirst().prefix(while: { !$0.isWhitespace }).contains("/") { unknown = line }
        else { send(line) }
    }

    private func send(_ line: String) {
        guard files.count <= Attachment.maxCount, files.reduce(0, { $0 + $1.data.count }) <= Attachment.maxBytes else {
            error = "Send up to four files and 20 MB at a time."
            return
        }
        dictation.sent()
        note = nil
        other = nil
        text.wrappedValue = ""
        model.say(line, to: agent.id, files: files)
        files = []
        sent()
        // A multi-line field can write a pending autocorrection back after it was cleared.
        Task { if draft == line { text.wrappedValue = "" } }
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
        note = live ? "Checked by your Mac" : result.say ?? "Draft ready. Check it, then send."
    }
}

/// What is about to go to Alfred.
struct CleanAttachment: View {
    @Binding var note: String
    var upload = ChiefUpload.shared
    private var failed: Bool { if case .failed = upload.phase { true } else { false } }

    var body: some View {
        if upload.phase != .empty {
            VStack(alignment: .leading, spacing: 10) {
                if let item = upload.item {
                    Label(item.bytes > 0 ? "\(item.label), \(ChiefUpload.size(item.bytes))" : item.label, systemImage: "paperclip")
                }
                switch upload.phase {
                case .empty, .ready: EmptyView()
                case .preparing: Text("Getting it ready…").foregroundStyle(Clean.dim)
                case .sending(let done): ProgressView(value: min(1, max(0, done))).tint(Dial.ink)
                case .failed(let why): Text(why).foregroundStyle(Dial.red)
                case .sent: Text("Sent").foregroundStyle(Dial.ink)
                }
                ButtonRow {
                    if upload.phase == .ready || (failed && upload.item.map { $0.bytes <= ChiefUpload.maxBytes } == true) {
                        Button(failed ? "Try again" : "Send") { upload.send(note: note.trimmingCharacters(in: .whitespacesAndNewlines)) }
                            .buttonStyle(CleanButtonStyle(primary: true))
                    }
                    Button(upload.phase == .sent ? "OK" : "Cancel") { upload.clear() }.buttonStyle(CleanButtonStyle())
                }
            }
            .font(Dial.text(.subheadline))
            .padding(.horizontal, 6)
            // The note is only dropped once it really arrived.
            .onChange(of: upload.phase) { if upload.phase == .sent { note = "" } }
        }
    }
}
