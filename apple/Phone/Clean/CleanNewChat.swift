import SwiftUI

/// Where a chat starts: your numbers, a field ready to type, and below it where, what it may do and who answers.
/// Send starts at once; only the cloud asks first.
struct CleanNewChat: View {
    var task: String
    var open: (String) -> Void
    var model = AppModel.shared
    var clean = CleanModel.shared
    @Environment(\.dismiss) private var dismiss
    @State private var projectID: String?
    @State private var places: [PlaceOption] = []
    @State private var place = "mac"
    @State private var picker = PickerModel()
    @State private var choosing = false
    @State private var mode: String?
    @State private var account: String?
    @State private var text = ""
    @State private var dictation = Dictation()
    @AppStorage("phoneLastPick") private var lastPick = Data()
    @State private var error: String?
    @State private var askCloud: PlaceOption?
    @Environment(\.dynamicTypeSize) private var type
    @FocusState private var focus: Bool

    init(project: CrewProject?, task: String = "", open: @escaping (String) -> Void) {
        self.task = task
        self.open = open
        _projectID = State(initialValue: project?.id)
    }

    private var projects: [CrewProject] { clean.projects?.projects ?? [] }
    private var project: CrewProject? { projects.first { $0.id == projectID } ?? projects.max { ($0.at ?? 0) < ($1.at ?? 0) } }
    private var recorder: LiveRecorder { dictation.recorder }
    private var words: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var modeID: String? { picker.harness?.modes?.contains { $0.id == mode } == true ? mode : nil }
    private var blocked: String? { places.first { $0.place == place }.flatMap { $0.ok ? nil : $0.why ?? "Can't start here right now." } }
    private var ready: Bool {
        WelcomeRule.isTourCommand(words) || (project != nil && chosen != nil && blocked == nil && !words.isEmpty && !recorder.isRecording)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    CleanBanner()
                    StatsCard()
                }
                .padding(18)
            }
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge: .bottom) { bottom }
            .fitSheet()
            .background(Dial.page.ignoresSafeArea())
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                }
            }
            .navigationBarTitleDisplayMode(.inline)
            .onAppear {
                text = task.isEmpty ? model.outgoing["newchat"]?.text ?? "" : task
                focus = model.screen == nil
            }
            .task {
                if clean.projects == nil { await clean.refresh() }
            }
            .task(id: project?.id) { await options() }
            .task(id: "\(project?.id ?? "") \(place)") { await tools() }
            .onChange(of: recorder.words) { dictation.hear($text) }
            .onChange(of: text) { model.outgoing["newchat", default: .init()].text = text }
            .onChange(of: picker.pick.harness) {
                mode = nil
                account = nil
            }
            .sheet(isPresented: $choosing) {
                CleanPicker(picker: picker, place: place, account: place == "mac" ? $account : nil)
            }
            .cloudConfirm($askCloud) { Task { await start(confirmCloud: true) } }
        }
    }

    private var bottom: some View {
        VStack(alignment: .leading, spacing: 4) {
            CleanError(text: error ?? blocked ?? clean.projectsError)
            if dictation.transcribing { Text("Writing it down…").font(Dial.text(.footnote)).foregroundStyle(Clean.dim) }
            HStack(alignment: .bottom, spacing: 2) {
                TextField("", text: $text, prompt: Text(recorder.isRecording ? "Listening…" : "Describe a task or ask a question").foregroundStyle(Clean.dim), axis: .vertical)
                    .accessibilityLabel("Describe a task or ask a question")
                    .lineLimit(1...(type.isAccessibilitySize ? 2 : 6))
                    .tint(Dial.ink)
                    .focused($focus)
                    .font(Dial.text(.body))
                    .padding(.vertical, 11).padding(.leading, 12).frame(minHeight: 44)
                TalkButton(recorder: recorder, busy: dictation.transcribing, clean: true) {
                    error = nil
                    dictation.begin(text)
                } failed: {
                    error = $0.localizedDescription
                } finished: {
                    dictate($0, $1)
                }
                Button {
                    if let option = places.first(where: { $0.place == place }), place == "cloud" || option.confirm != nil { askCloud = option }
                    else { Task { await start() } }
                } label: {
                    Image(systemName: "arrow.up").font(Dial.text(.body).weight(.bold)).foregroundStyle(Dial.page)
                        .frame(width: 30, height: 30)
                        .background(ready ? Dial.ink : Clean.dim, in: Circle())
                        .cleanTarget()
                }
                .buttonStyle(PressStyle())
                .disabled(!ready)
                .accessibilityLabel("Start")
            }
            .padding(.horizontal, 2)
            .darkCapsule(radius: 24)
            HStack(spacing: 2) {
                Menu {
                    ForEach(projects) { p in Button(p.name) { projectID = p.id } }
                } label: { foot("folder", project?.name ?? "No project") }
                .accessibilityLabel("Project")
                .accessibilityValue(project?.name ?? "No project")
                Spacer(minLength: 0)
                Menu {
                    ForEach(places) { p in
                        Button(Self.title(p.place) + (p.ok ? "" : ", " + (p.why ?? "not available"))) { place = p.place }.disabled(!p.ok)
                    }
                } label: { foot(place == "cloud" ? "cloud" : place == "windows" ? "pc" : "laptopcomputer", Self.title(place)) }
                .accessibilityLabel("Where it runs")
                .accessibilityValue(Self.title(place))
            }
            HStack(spacing: 4) {
                if let modes = picker.harness?.modes, !modes.isEmpty {
                    ModeMenu(modes: modes, selected: mode, choose: { chosen, _ in mode = chosen.id }, compactLabel: true)
                }
                Spacer(minLength: 0)
                Button { choosing = true } label: {
                    foot(nil, picker.loaded ? modelLine(picker.model?.name ?? picker.harness?.name, picker.pick.effort) : "Loading…",
                         kind: AgentKind(rawValue: picker.pick.harness) ?? .other)
                }
                .buttonStyle(PressStyle())
                .disabled(!picker.loaded)
                .accessibilityHint("Model and effort")
            }
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
        .background(Dial.page)
    }

    private func foot(_ icon: String?, _ label: String, kind: AgentKind? = nil) -> some View {
        HStack(spacing: 6) {
            if let kind { Creature(kind: kind, color: Dial.ink).frame(width: 18, height: 14) }
            if let icon { Image(systemName: icon) }
            Text(label).lineLimit(2).multilineTextAlignment(.leading)
        }
        .font(Dial.text(.footnote).weight(.medium))
        .foregroundStyle(Dial.ink.opacity(0.85))
        .padding(.horizontal, 4).cleanTarget()
    }

    private static func title(_ place: String) -> String { place == "mac" ? "This Mac" : placeName(place) }

    private func options() async {
        guard let project else { return }
        do {
            let options = try await model.projectOptions(project.id)
            places = options.places
            let ok = places.filter(\.ok)
            place = ok.first { $0.place == options.last?.place }?.place ?? ok.first { $0.place == "mac" }?.place ?? ok.first?.place ?? "mac"
            error = nil
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func tools() async {
        guard let project else { return }
        let next = PickerModel(project: project.name)
        await model.load(next, place: place)
        guard !Task.isCancelled else { return }
        picker = next
        if model.screen == "model" { choosing = true }
        #if DEBUG
        if model.screen == "accountout" {
            picker.select(harness: "codex")
            text = "Fix the tests"
            await start()
        }
        #endif
    }

    private func dictate(_ file: URL, _ heard: String) {
        dictation.finish(file: file, words: heard, text: $text) { try await model.voice($0, agent: nil) }
            apply: { result, before, _ in
                if !result.transcript.isEmpty { text = Dictation.join(before, result.transcript) }
            }
            failed: { error = $0.localizedDescription }
    }

    private func start(confirmCloud: Bool = false) async {
        if WelcomeRule.isTourCommand(words) {
            text = ""
            dismiss()
            clean.openWelcomeTour()
            return
        }
        guard let project, !words.isEmpty, let pick = chosen else { return }
        // An account choice belongs to Codex on the Mac only.
        if pick.harness != "codex" || place != "mac" { account = nil }
        dictation.sent()
        if picker.loaded {
            picker.remember()
            lastPick = (try? JSONEncoder().encode(picker.pick)) ?? Data()
        }
        let new = NewChat(project: project.id, projectName: project.name, place: place, pick: pick,
                          tool: picker.harness?.name ?? toolName(pick.harness), mode: account == nil ? modeID : nil,
                          account: account, confirmCloud: confirmCloud)
        // Its page opens now; the start goes on behind it.
        guard let id = model.startChat(new, text: words) else { return }
        text = ""
        open(id)
        dismiss()
    }

    /// The picked tool, or the last one while the list is still loading.
    private var chosen: Pick? {
        if picker.loaded { return picker.harness.map(picker.usable) == true ? picker.pick : nil }
        return try? JSONDecoder().decode(Pick.self, from: lastPick)
    }
}
