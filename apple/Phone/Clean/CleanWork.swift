import SwiftUI
import WebKit

extension AppModel {
    private func gateway() throws -> GatewayClient {
        guard let client = CrewStore.shared.client else { throw CrewError(message: "Not paired with your Mac.") }
        return client
    }
    func changes(_ agent: String) async throws -> Changes {
        #if DEBUG
        if demo { return CleanDemo.changes }
        #endif
        return try await gateway().changes(agent: agent)
    }
    func tasks(_ agent: String) async throws -> [WorkTask] {
        #if DEBUG
        if demo { return CleanDemo.tasks }
        #endif
        return try await gateway().tasks(agent: agent).tasks
    }
    func artifacts(_ agent: String) async throws -> [Artifact] {
        #if DEBUG
        if demo { return CleanDemo.artifacts }
        #endif
        return try await gateway().artifacts(agent: agent).artifacts
    }
    func artifactData(_ id: String) async throws -> Data {
        #if DEBUG
        if demo { return CleanDemo.data(id) }
        #endif
        return try await gateway().artifact(id: id)
    }
    func setMode(_ agent: String, mode: String, confirmFull: Bool) async throws {
        if demo { return }
        try await gateway().setMode(agent: agent, mode: mode, confirmFull: confirmFull)
    }
}

enum Work: String, Identifiable {
    case changes, tasks, artifacts
    var id: String { rawValue }
}

/// Changes, tasks and artifacts, one tap from the chat. Only what the gateway offers and has something in it.
struct WorkBar: View {
    var id: String
    /// Changes when the session does, so the numbers are read again.
    var stamp: String
    var open: (String) -> Void
    var model = AppModel.shared
    @State private var changes: Changes?
    @State private var tasks: [WorkTask]?
    @State private var artifacts: [Artifact]?
    @State private var showing: Work?

    var body: some View {
        ViewThatFits(in: .horizontal) {
            shortcuts(labelled: true)
            shortcuts(labelled: false)
        }
        .padding(.horizontal, 18)
        .task(id: stamp) {
            // The first read is at once; later ones wait for the turn to settle.
            if changes != nil || tasks != nil { try? await Task.sleep(for: .seconds(2)) }
            guard !Task.isCancelled else { return }
            await load()
            switch model.screen {
            case "changes": showing = .changes
            case "tasks": showing = .tasks
            case "artifacts", "artifact": showing = .artifacts
            default: break
            }
        }
        .sheet(item: $showing) { work in
            switch work {
            case .changes: ChangesSheet(changes: changes ?? Changes(files: []))
            case .tasks: TaskSheet(tasks: tasks ?? []) {
                showing = nil
                open($0)
            }
            case .artifacts: ArtifactsSheet(artifacts: artifacts ?? [])
            }
        }
    }

    private func shortcuts(labelled: Bool) -> some View {
        HStack(spacing: 16) {
            chip(.changes, "Changes", "plusminus", changes?.files.count, labelled)
            chip(.tasks, "Tasks", "checklist", tasks?.count, labelled)
            chip(.artifacts, "Artifacts", "doc.richtext", artifacts?.count, labelled)
            Spacer(minLength: 0)
        }
    }

    @ViewBuilder private func chip(_ work: Work, _ name: String, _ icon: String, _ count: Int?, _ labelled: Bool) -> some View {
        if let count, count > 0 {
            Button { showing = work } label: {
                HStack(spacing: 6) {
                    Image(systemName: icon)
                    if labelled { Text(name) }
                    Text("\(count)").foregroundStyle(Clean.dim).monospacedDigit()
                }
                .font(Dial.text(.footnote).weight(.medium))
                .foregroundStyle(Clean.dim)
                .lineLimit(1)
                .cleanTarget()
            }
            .buttonStyle(PressStyle())
            .accessibilityElement(children: .ignore)
            .accessibilityAddTraits(.isButton)
            .accessibilityLabel("\(name), \(count)")
        }
    }

    private func load() async {
        // A gateway that doesn't know a route answers with an error: that button simply stays away.
        async let c = try? model.changes(id)
        async let t = try? model.tasks(id)
        async let a = try? model.artifacts(id)
        (changes, tasks, artifacts) = await (c, t, a)
    }
}

private struct SheetList<Content: View>: View {
    var title: String
    @ViewBuilder var content: Content
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 10) { content }.padding(16)
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }
}

struct ChangesSheet: View {
    var changes: Changes
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var open: Set<String> = []

    var body: some View {
        SheetList(title: "Changes") {
            if let why = changes.why { Text(why).foregroundStyle(Clean.dim) }
            ForEach(changes.files) { file in
                VStack(alignment: .leading, spacing: 8) {
                    Button {
                        withAnimation(still ? nil : Clean.reveal) { if open.remove(file.id) == nil { open.insert(file.id) } }
                    } label: {
                        HStack(spacing: 8) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(URL(filePath: file.path).lastPathComponent).font(Dial.text(.callout).weight(.medium)).lineLimit(2)
                                Text("\(file.status.capitalized), \(file.path)").font(Dial.text(.caption)).foregroundStyle(Clean.dim)
                                    .lineLimit(1).truncationMode(.head)
                            }
                            Spacer(minLength: 4)
                            if let added = file.added, added > 0 { Text("+\(added)").foregroundStyle(Dial.ink) }
                            if let removed = file.removed, removed > 0 { Text("−\(removed)").foregroundStyle(Dial.red) }
                        }
                        .font(Dial.text(.subheadline).monospacedDigit())
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(PressStyle())
                    if open.contains(file.id) {
                        if let why = file.why { Text(why).font(Dial.text(.footnote)).foregroundStyle(Clean.dim) }
                        if let diff = file.diff, !diff.isEmpty {
                            ScrollView(.horizontal, showsIndicators: false) {
                                VStack(alignment: .leading, spacing: 1) {
                                    ForEach(Array(diff.enumerated()), id: \.offset) { _, line in
                                        Text("\(line.sign) \(line.text)")
                                            .foregroundStyle(line.sign == "-" ? Dial.red : Dial.ink.opacity(line.sign == "+" ? 1 : 0.6))
                                    }
                                }
                                .font(.system(.footnote, design: .monospaced))
                                .textSelection(.enabled)
                            }
                        }
                        if file.truncated == true { Text("Cut off. The rest is on the Mac.").font(Dial.text(.footnote)).foregroundStyle(Dial.ink) }
                    }
                }
                .padding(.vertical, 4)
            }
            if changes.files.isEmpty && changes.why == nil { Text("Nothing changed.").foregroundStyle(Clean.dim) }
            if changes.truncated == true { Text("There is more on the Mac.").font(Dial.text(.footnote)).foregroundStyle(Clean.dim) }
        }
    }
}

private struct TaskSheet: View {
    var tasks: [WorkTask]
    var open: (String) -> Void

    var body: some View {
        SheetList(title: "Tasks") {
            if tasks.isEmpty { Text("No tasks in this chat").font(Dial.text(.subheadline)).foregroundStyle(Clean.dim).padding(.top, 16) }
            ForEach(tasks) { task in
                Button { if let agent = task.agentId { open(agent) } } label: {
                    HStack(spacing: 10) {
                        Circle().fill(task.state.cleanColor).frame(width: 8, height: 8)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(task.title).lineLimit(2).multilineTextAlignment(.leading)
                            if let doing = task.doing, !doing.isEmpty { Text(doing).font(Dial.text(.footnote)).foregroundStyle(Clean.dim).lineLimit(1) }
                        }
                        Spacer(minLength: 4)
                        Text(task.state.cleanLabel).font(Dial.text(.footnote)).foregroundStyle(task.state.cleanColor)
                        if task.agentId != nil { Image(systemName: "chevron.right").font(Dial.text(.caption)).foregroundStyle(Clean.dim) }
                    }
                    .font(Dial.text(.callout)).cleanTarget()
                }
                .buttonStyle(PressStyle())
                .disabled(task.agentId == nil)
            }
        }
    }
}

struct ArtifactsSheet: View {
    var artifacts: [Artifact]
    /// Opened straight from a row elsewhere.
    var first: Artifact? = nil
    var model = AppModel.shared
    @State private var path: [Artifact] = []
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack(path: $path) {
            ScrollView {
                LazyVStack(spacing: 10) {
                    if artifacts.isEmpty { Text("No files shared yet").font(Dial.text(.subheadline)).foregroundStyle(Clean.dim).padding(.top, 16) }
                    ForEach(artifacts) { item in
                        NavigationLink(value: item) {
                            HStack(spacing: 12) {
                                Image(systemName: icon(item.kind)).font(Dial.text(.body)).foregroundStyle(Clean.dim).frame(width: 30)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(item.name).lineLimit(2).truncationMode(.middle)
                                    if let size = item.size { Text(Clean.bytes(Double(size))).font(Dial.text(.caption)).foregroundStyle(Clean.dim) }
                                }
                                Spacer(minLength: 0)
                                Image(systemName: "chevron.right").font(Dial.text(.caption)).foregroundStyle(Clean.dim)
                            }
                            .font(Dial.text(.callout)).cleanTarget()
                        }
                        .buttonStyle(PressStyle())
                    }
                }
                .padding(16)
            }
            .navigationTitle("Artifacts")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
            .navigationDestination(for: Artifact.self) { ArtifactView(item: $0) }
        }
        .presentationDetents([.large])
        .onAppear {
            if let first { path = [first] }
            else if model.screen == "artifact", let page = artifacts.first(where: { $0.kind == "page" }) { path = [page] }
        }
    }

    private func icon(_ kind: String) -> String {
        switch kind {
        case "image": "photo"
        case "page": "globe"
        case "text": "doc.text"
        default: "doc"
        }
    }
}

/// Shown rendered. Web pages run shut in: no network, no way out, nothing of Crew's.
private struct ArtifactView: View {
    var item: Artifact
    var model = AppModel.shared
    @State private var data: Data?
    @State private var file: URL?
    @State private var attempt = 0
    @State private var error: String?

    var body: some View {
        Group {
            if let data {
                switch item.kind {
                case "image":
                    if let image = UIImage(data: data) {
                        ScrollView { Image(uiImage: image).resizable().scaledToFit() }
                    } else {
                        Text("That picture can't be read.").foregroundStyle(Clean.dim)
                    }
                case "page": SandboxedPage(html: String(decoding: data, as: UTF8.self)).ignoresSafeArea(edges: .bottom)
                case "text":
                    ScrollView {
                        let text = String(decoding: data.prefix(100_000), as: UTF8.self)
                        Group {
                            if item.name.lowercased().hasSuffix(".md") { Markdown(text: text) }
                            else { Text(text).font(.system(.footnote, design: .monospaced)).frame(maxWidth: .infinity, alignment: .leading) }
                        }
                        .textSelection(.enabled)
                        .padding()
                    }
                default: Text("Save or share it to open it.").foregroundStyle(Clean.dim)
                }
            } else if let error {
                VStack(spacing: 12) {
                    CleanError(text: error)
                    Button("Try again") { self.error = nil; attempt += 1 }.buttonStyle(CleanButtonStyle())
                }
                .padding()
            } else {
                ProgressView()
            }
        }
        .navigationTitle(item.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { if let file { ShareLink(item: file) } }
        .task(id: attempt) {
            do {
                let bytes = try await model.artifactData(item.id)
                data = bytes
                let folder = URL.temporaryDirectory.appending(path: "artifacts")
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                let url = folder.appending(path: URL(filePath: item.name).lastPathComponent)
                try bytes.write(to: url, options: .completeFileProtectionUntilFirstUserAuthentication)
                file = url
            } catch {
                self.error = error.localizedDescription
            }
        }
        .onDisappear { if let file { try? FileManager.default.removeItem(at: file) } }
    }
}

/// A web view with no network, no storage and no navigation. Scripts run only once the block list is in place.
struct SandboxedPage: UIViewRepresentable {
    var html: String

    private static let policy = """
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; \
        style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:">
        """
    private static let block = """
        [{"trigger":{"url-filter":"^https?:"},"action":{"type":"block"}},
         {"trigger":{"url-filter":"^wss?:"},"action":{"type":"block"}},
         {"trigger":{"url-filter":"^ftp:"},"action":{"type":"block"}},
         {"trigger":{"url-filter":"^file:"},"action":{"type":"block"}}]
        """

    final class Coordinator: NSObject, WKNavigationDelegate {
        var loaded = false
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            // Only the page itself: every link, redirect, form and script navigation is refused.
            guard !loaded, action.navigationType == .other, action.request.url?.absoluteString == "about:blank" else { return .cancel }
            loaded = true
            return .allow
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        view.allowsLinkPreview = false
        view.isOpaque = false
        view.backgroundColor = .white
        let page = Self.policy + html
        Task {
            let rules = try? await WKContentRuleListStore.default()
                .compileContentRuleList(forIdentifier: "crew-artifact", encodedContentRuleList: Self.block)
            if let rules {
                view.configuration.userContentController.add(rules)
                view.configuration.defaultWebpagePreferences.allowsContentJavaScript = true
            }
            view.loadHTMLString(page, baseURL: nil)
        }
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}
}
