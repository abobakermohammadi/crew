import SwiftUI

/// Project -> place -> picker -> task. Everything is prefilled with the last choice.
struct NewSessionView: View {
    var project: CrewProject
    var open: (String) -> Void
    var model = AppModel.shared
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var places: [PlaceOption] = []
    @State private var place: String?
    @State private var picker: PickerModel
    @State private var picking = false
    @State private var task = ""
    @State private var dictation = Dictation()
    @State private var busy = false
    @State private var job: String?
    @State private var error: String?
    /// The same request keeps its id across retries.
    @State private var request: (key: String, id: UUID)?
    @State private var askCloud: PlaceOption?
    @State private var better: CrewError.Better?
    @State private var account: String?

    init(project: CrewProject, open: @escaping (String) -> Void) {
        self.project = project
        self.open = open
        _picker = State(initialValue: PickerModel(project: project.name))
    }

    private var recorder: LiveRecorder { dictation.recorder }
    private var text: String { task.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var ready: Bool {
        place != nil && picker.harness.map(picker.usable) == true && !text.isEmpty && !busy && !recorder.isRecording
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    LinkBanner()
                    if let job {
                        JournalView(job: job) { agent in
                            dismiss()
                            open(agent)
                        }
                    } else {
                        form
                    }
                    ErrorLine(text: error)
                    if let better {
                        Button("use \(better.label) (\(better.left)% left)") {
                            account = better.id
                            Task { await start() }
                        }
                        .buttonStyle(CrewButtonStyle(filled: true))
                        .disabled(busy)
                    }
                    if places.isEmpty && error != nil {
                        Button("try again") { error = nil; Task { await load() } }.buttonStyle(CrewButtonStyle())
                    }
                }
                .font(Theme.mono(.callout))
                .padding()
            }
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge: .bottom) { if job == nil { footer } }
            .crewScreen()
            .navigationTitle(project.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("close") { dismiss() } } }
            .task { await load() }
            .onChange(of: recorder.words) { dictation.hear($task) }
            .sheet(isPresented: $picking) { PickerSheet(picker: picker, place: place) }
            .cloudConfirm($askCloud) { Task { await start(confirmCloud: true) } }
        }
    }

    @ViewBuilder private var form: some View {
        Text("where").foregroundStyle(Theme.orange).accessibilityAddTraits(.isHeader)
        if places.isEmpty && error == nil { Text("✻ checking machines…").foregroundStyle(Theme.yellow) }
        PlaceList(places: places, selected: place) { new in
            place = new
            Task { await model.load(picker, place: new) }
        }
        Text("who").foregroundStyle(Theme.orange).accessibilityAddTraits(.isHeader)
        Button { picking = true } label: {
            PickLine(line: picker.loaded ? picker.line : "asking your Mac…")
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .crewBox(Theme.orange.opacity(0.6), padding: 12)
        ErrorLine(text: picker.failure)
        Text("task").foregroundStyle(Theme.orange).accessibilityAddTraits(.isHeader)
        HStack(alignment: .bottom, spacing: 8) {
            TextField("> what should it do?", text: $task, axis: .vertical)
                .lineLimit(3...10)
                .padding(12)
                .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Theme.orange))
            TalkButton(recorder: recorder, busy: dictation.transcribing) {
                error = nil
                dictation.begin(task)
            } failed: {
                error = $0.localizedDescription
            } finished: {
                dictate($0, $1)
            }
        }
        if recorder.isRecording { Text("● listening…").foregroundStyle(Theme.red) }
        if dictation.transcribing { TranscribingLine() }
    }

    private var footer: some View {
        VStack(alignment: .leading, spacing: 8) {
            // At the largest sizes it would cover the task; the same facts are right above.
            if let place, picker.loaded, !typeSize.isAccessibilitySize {
                Text("\(placeName(place)) · \(picker.line) · on its own new crew/ branch")
                    .font(Theme.mono(.footnote)).foregroundStyle(Theme.dim)
            }
            Button {
                if let option = places.first(where: { $0.place == place }), option.confirm != nil { askCloud = option }
                else { Task { await start() } }
            } label: {
                Text(busy ? "starting…" : "start").frame(maxWidth: .infinity)
            }
            .buttonStyle(CrewButtonStyle(filled: true))
            .disabled(!ready)
        }
        .padding()
        .background(.black)
    }

    private func load() async {
        do {
            let options = try await model.projectOptions(project.id)
            places = options.places
            let last = options.last
            place = places.first { $0.ok && $0.place == last?.place }?.place ?? places.first { $0.ok }?.place
            await model.load(picker, place: place)
            if picker.loaded, let harness = last?.harness {
                picker.select(Pick(harness: harness, model: last?.model, effort: last?.effort))
            }
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func dictate(_ file: URL, _ words: String) {
        dictation.finish(file: file, words: words, text: $task) { try await model.voice($0, agent: nil) }
            apply: { result, before, _ in
                // A task is dictation only, so no routing: just the Mac's words.
                if !result.transcript.isEmpty { task = Dictation.join(before, result.transcript) }
            }
            failed: { error = $0.localizedDescription }
    }

    private func start(confirmCloud: Bool = false) async {
        guard let place else { return }
        busy = true
        error = nil
        better = nil
        defer { busy = false }
        if picker.pick.harness != "codex" || place != "mac" { account = nil }
        let key = [place, picker.line, text].joined(separator: "\n")
        if request?.key != key { request = (key, UUID()) }
        do {
            dictation.sent()
            job = try await model.startSession(project: project.id, place: place, pick: picker.pick, task: text,
                                               confirmCloud: confirmCloud, requestId: request?.id ?? UUID(), account: account)
            picker.remember()
        } catch {
            self.error = error.localizedDescription
            if (error as? CrewError)?.code == "account_out" { better = (error as? CrewError)?.better }
        }
    }
}

extension View {
    /// The cloud needs a yes each time: it may upload the repo's history.
    func cloudConfirm(_ option: Binding<PlaceOption?>, go: @escaping () -> Void) -> some View {
        alert("Send to the cloud?", isPresented: Binding { option.wrappedValue != nil } set: { if !$0 { option.wrappedValue = nil } },
              presenting: option.wrappedValue) { _ in
            Button("Go back", role: .cancel) {}
            Button("Send to cloud", action: go)
        } message: {
            Text($0.note ?? "This may upload the repo's history.")
        }
    }
}

/// Places as numbered rows; ones that can't run say why.
struct PlaceList: View {
    var places: [PlaceOption]
    var selected: String?
    var pick: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(places) { option in
                let on = option.place == selected
                Button { pick(option.place) } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text("❯").opacity(on ? 1 : 0).accessibilityHidden(true)
                        VStack(alignment: .leading) {
                            Text(placeName(option.place))
                            if !option.ok { Text("└ \(option.why ?? "can't run here")").font(Theme.mono(.footnote)) }
                        }
                        Spacer(minLength: 0)
                    }
                    .foregroundStyle(!option.ok ? Theme.dim : on ? Theme.orange : .white)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
                .disabled(!option.ok)
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
    }
}
