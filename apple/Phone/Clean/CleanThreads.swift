import SwiftUI

/// Every chat of one project, or of all of them: who is on it, what happens right now, and its helpers.
struct CleanThreads: View {
    static let everywhere = "threads:"
    static func route(_ project: String) -> String { everywhere + project }

    /// Empty: all projects.
    var project: String
    @Binding var path: [String]
    var model = AppModel.shared
    var clean = CleanModel.shared
    @Environment(\.accessibilityReduceMotion) private var still
    @Environment(\.dynamicTypeSize) private var type

    enum Group_: String, CaseIterable {
        case needs = "Needs you", working = "Working", done = "Done", earlier = "Earlier"
        static func of(_ a: Agent) -> Group_ {
            switch a.state {
            case .waiting, .failed: .needs
            case .working: .working
            case .done: .done
            case .idle: .earlier
            }
        }
    }

    @State private var filesError: String?
    @State private var changed: [(chat: String, file: ChangedFile)] = []
    @State private var made: [Artifact] = []
    @State private var showChanges: Changes?
    @State private var showFiles: Shown?
    @State private var browsing = false
    /// An older gateway can't list a project's folders.
    @State private var browsable = true
    private struct Shown: Identifiable { var id: String; var first: Artifact? }

    private var threads: [Agent] {
        model.state.leads.filter { !$0.isChief && (project.isEmpty || $0.project == project) }.sorted { $0.at > $1.at }
    }

    var body: some View {
        let grouped = Dictionary(grouping: threads, by: Group_.of)
        let working = threads.filter { $0.state == .working }.count
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                VStack(alignment: .leading, spacing: 20) {
                    CleanBanner()
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text("\(working)").font(Dial.number(54)).monospacedDigit().contentTransition(.numericText())
                        Text("working on it").font(Dial.text(.subheadline)).foregroundStyle(Clean.dim)
                    }
                    .accessibilityElement(children: .combine)
                    ForEach(Group_.allCases, id: \.self) { group in
                        if let list = grouped[group], !list.isEmpty {
                            VStack(alignment: .leading, spacing: 4) {
                                HStack(spacing: 8) {
                                    CleanHeading(text: group.rawValue).fixedSize()
                                    Text("\(list.count)").font(Dial.text(.footnote)).foregroundStyle(Clean.dim).monospacedDigit()
                                    Spacer(minLength: 0)
                                }
                                ForEach(list) { thread($0) }
                            }
                        }
                    }
                    if threads.isEmpty { Sleeping(text: "No chats yet.") }
                }
                .padding(.horizontal, 22)
                if let filesError {
                    CleanError(text: "Some files didn't load: \(filesError)")
                    Button("Try again") { Task { await loadFiles() } }.buttonStyle(CleanButtonStyle())
                }
                if !project.isEmpty { files.lightSheet().padding(.horizontal, 8) }
            }
            .padding(.vertical, 8)
            .animation(still ? nil : Clean.fold, value: threads.map { "\($0.id)\($0.state.rawValue)" })
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if let home = clean.projects?.projects.first(where: { $0.name == project }) {
                HStack(spacing: 10) {
                    if browsable { Button("All files") { browsing = true }.buttonStyle(DialPillStyle()) }
                    Button("New chat") { clean.sheet = .newChat(home, task: "") }.buttonStyle(DialPillStyle())
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 8)
                .background(Dial.page)
            }
        }
        .background(Dial.page.ignoresSafeArea())
        .navigationTitle(project.isEmpty ? "All chats" : project)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
        .sheet(isPresented: $browsing) {
            if let home = clean.projects?.projects.first(where: { $0.name == project }) {
                CleanFilesSheet(project: home.id, name: project, shared: made)
            }
        }
        .sheet(item: $showFiles) { ArtifactsSheet(artifacts: made, first: $0.first) }
        .sheet(item: $showChanges) { ChangesSheet(changes: $0) }
        .task(id: threads.map { "\($0.id) \($0.state.rawValue)" }) { await loadFiles() }
    }

    /// The files changed last, then what was made. Only what the Mac reports.
    private var files: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("Files").font(Dial.text(.title3)).accessibilityAddTraits(.isHeader).padding(.bottom, 10)
            if made.isEmpty && changed.isEmpty { Text("No files shared yet").font(Dial.text(.subheadline)).foregroundStyle(Clean.dim) }
            ForEach(made.prefix(browsable ? 6 : made.count)) { item in
                fileRow(item.name, icon: item.kind == "image" ? "photo" : "doc", note: item.size.map { Clean.bytes(Double($0)) } ?? "") {
                    showFiles = Shown(id: item.id, first: item)
                }
            }
            ForEach(Array(changed.prefix(8).enumerated()), id: \.offset) { _, entry in
                let lines = (entry.file.added ?? 0) + (entry.file.removed ?? 0)
                fileRow(URL(filePath: entry.file.path).lastPathComponent, icon: "doc.text",
                        note: lines > 0 ? "\(lines) lines" : entry.file.status) {
                    showChanges = Changes(files: changed.filter { $0.chat == entry.chat }.map(\.file))
                }
            }
        }
        .padding(.horizontal, 25).padding(.vertical, 24)
        .frame(maxWidth: .infinity, minHeight: 260, alignment: .topLeading)
    }

    private func fileRow(_ name: String, icon: String, note: String, open: @escaping () -> Void) -> some View {
        Button(action: open) {
            HStack(spacing: 12) {
                Image(systemName: icon).frame(width: 18)
                Text(name).font(Dial.text(.callout)).lineLimit(1).truncationMode(.middle)
                Spacer(minLength: 8)
                Text(note).font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
            }
            .frame(minHeight: 46).contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .hairline()
        .accessibilityElement(children: .combine)
    }

    private func loadFiles() async {
        guard !project.isEmpty else { return }
        if let home = clean.projects?.projects.first(where: { $0.name == project }) {
            do {
                _ = try await model.files(project: home.id)
                browsable = true
            } catch {
                if error.localizedDescription == noFilesRoute { browsable = false }
            }
        }
        var changes: [(chat: String, file: ChangedFile)] = [], artifacts: [Artifact] = []
        var problem: String?
        for chat in threads.prefix(6) {
            do {
                let c = try await model.changes(chat.id)
                changes += c.files.map { (chat.id, $0) }
                let a = try await model.artifacts(chat.id)
                artifacts += a.filter { new in !artifacts.contains { $0.id == new.id } }
            } catch is CancellationError {
            } catch { problem = error.localizedDescription }
            if Task.isCancelled { return }
        }
        changed = changes
        filesError = problem
        made = artifacts.sorted { ($0.at ?? 0) > ($1.at ?? 0) }
    }

    private func thread(_ a: Agent) -> some View {
        let helpers = model.state.workers(of: a.id)
        let line = [project.isEmpty ? a.project : nil, a.doing.isEmpty ? nil : a.doing].compactMap(\.self).joined(separator: ", ")
        return VStack(alignment: .leading, spacing: 0) {
            Button { path.append(a.id) } label: {
                HStack(alignment: .top, spacing: 12) {
                    Creature(kind: a.kind, color: Dial.ink, asleep: a.state == .idle).frame(width: 28, height: 24)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(a.title).font(Dial.text(.callout).weight(.medium)).lineLimit(type.isAccessibilitySize ? nil : 1)
                        if !line.isEmpty {
                            Text(line).font(Dial.text(.footnote)).foregroundStyle(Clean.dim).lineLimit(type.isAccessibilitySize ? nil : 1)
                                .contentTransition(.opacity)
                        }
                    }
                    Spacer(minLength: 6)
                    if a.state == .working || a.state == .waiting || a.state == .failed || clean.unread.contains(a.id) {
                        StateMark(state: a.state, unread: clean.unread.contains(a.id)).padding(.top, 4)
                    }
                }
                .padding(.vertical, 9)
                .frame(minHeight: 52, alignment: .top)
                .contentShape(Rectangle())
            }
            .buttonStyle(PressStyle())
            .accessibilityElement(children: .ignore)
            .accessibilityAddTraits(.isButton)
            .accessibilityLabel("\(a.title), \(a.tool), \(clean.spoken(a))" + (line.isEmpty ? "" : ", \(line)"))
            if a.state == .working, !helpers.isEmpty {
                Branches(workers: helpers) { path.append($0) }.padding(.leading, 40)
            }
        }
    }
}
