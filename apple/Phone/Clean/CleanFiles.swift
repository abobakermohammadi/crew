import PDFKit
import SwiftUI

/// A project's folders and files on the Mac, read only.
extension AppModel {
    func files(project: String, path: String = "", hidden: Bool = false) async throws -> ProjectFiles {
        #if DEBUG
        if demo {
            let at = Int(Date.now.timeIntervalSince1970 * 1000)
            return ProjectFiles(path: path, entries: path.isEmpty
                ? [ProjectFile(name: "src", path: "src", kind: "folder", size: 0, at: at, changed: true),
                   ProjectFile(name: "notes.md", path: "notes.md", kind: "file", size: 900, at: at)]
                : [ProjectFile(name: "showcase.tsx", path: "\(path)/showcase.tsx", kind: "file", size: 4200, at: at, changed: true)])
        }
        #endif
        guard let client = CrewStore.shared.client else { throw CrewError(message: "Not paired with your Mac.") }
        return try await client.files(project: project, path: path, hidden: hidden)
    }

    func projectFile(project: String, path: String) async throws -> Data {
        #if DEBUG
        if demo { return Data("# Notes\n\n- The grid had a **fixed width**.\n- It wraps now.".utf8) }
        #endif
        guard let client = CrewStore.shared.client else { throw CrewError(message: "Not paired with your Mac.") }
        return try await client.file(project: project, path: path)
    }
}

/// An older gateway has no such route and says so with this sentence.
let noFilesRoute = "There is nothing here."

struct CleanFilesSheet: View {
    var project: String
    var name: String
    /// What the chats shared, reachable from the top folder.
    var shared: [Artifact]
    @Environment(\.dismiss) private var dismiss
    @State private var path: [ProjectFile] = []
    @State private var showShared = false

    var body: some View {
        NavigationStack(path: $path) {
            CleanFolder(project: project, folder: "", title: name, shared: shared.isEmpty ? nil : (shared.count, { showShared = true }))
                .navigationDestination(for: ProjectFile.self) { item in
                    if item.isFolder { CleanFolder(project: project, folder: item.path, title: item.name) }
                    else { CleanFileView(project: project, item: item) }
                }
        }
        .environment(\.closeFiles) { dismiss() }
        .sheet(isPresented: $showShared) { ArtifactsSheet(artifacts: shared) }
        .presentationDetents([.large])
        .presentationBackground(Dial.page)
    }
}

private struct CleanFolder: View {
    var project: String
    var folder: String
    var title: String
    var shared: (count: Int, open: () -> Void)? = nil
    var model = AppModel.shared
    @Environment(\.closeFiles) private var close
    @Environment(\.dynamicTypeSize) private var type
    @State private var files: ProjectFiles?
    @State private var error: String?
    @State private var attempt = 0
    @State private var hidden = false

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                CleanError(text: error).padding(.bottom, 8)
                if error != nil { Button("Try again") { error = nil; attempt += 1 }.buttonStyle(CleanButtonStyle()).padding(.bottom, 8) }
                if let shared {
                    Button(action: shared.open) { row("Shared by your chats", icon: "square.stack", note: "\(shared.count)") }
                        .buttonStyle(PressStyle()).hairline()
                }
                if let files {
                    ForEach(files.entries) { item in
                        NavigationLink(value: item) {
                            row(item.name, icon: item.isFolder ? "folder" : "doc.text",
                                note: item.changed == true ? "changed" : item.isFolder ? "" : Clean.bytes(Double(item.size)))
                        }
                        .buttonStyle(PressStyle())
                        .hairline()
                    }
                    if files.entries.isEmpty { Text("This folder is empty.").foregroundStyle(Clean.dim).padding(.top, 16) }
                    if files.truncated == true {
                        Text("Only the first 500 are shown.").font(Dial.text(.footnote)).foregroundStyle(Clean.dim).padding(.top, 12)
                    }
                } else if error == nil {
                    ProgressView().frame(maxWidth: .infinity)
                }
                Toggle("Show hidden files", isOn: $hidden).font(Dial.text(.subheadline)).tint(Dial.raised).frame(minHeight: 44).padding(.top, 16)
            }
            .padding(24)
        }
        .lightSheet()
        .padding(.horizontal, 8).padding(.vertical, 8)
        .background(Dial.page.ignoresSafeArea())
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Close", systemImage: "xmark") { close?() } } }
        .task(id: "\(hidden) \(attempt)") {
            do {
                files = try await model.files(project: project, path: folder, hidden: hidden)
                error = nil
            } catch is CancellationError {
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func row(_ name: String, icon: String, note: String) -> some View {
        HStack(spacing: 12) {
            Image(systemName: icon).frame(width: 20)
            Text(name).font(Dial.text(.callout)).lineLimit(type.isAccessibilitySize ? nil : 1).truncationMode(.middle)
                .multilineTextAlignment(.leading)
            Spacer(minLength: 8)
            Text(note).font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
        }
        .frame(minHeight: 48)
        .contentShape(Rectangle())
    }
}

extension EnvironmentValues {
    /// Closes the whole files sheet from any depth.
    @Entry var closeFiles: (() -> Void)?
}

/// Text, a picture or a PDF. Nothing can be changed, and a refusal is shown in the Mac's own words.
private struct CleanFileView: View {
    var project: String
    var item: ProjectFile
    var model = AppModel.shared
    @State private var data: Data?
    @State private var error: String?

    var body: some View {
        Group {
            if let data {
                if data.starts(with: Data("%PDF-".utf8)) {
                    PDFPages(data: data).ignoresSafeArea(edges: .bottom)
                } else if let image = UIImage(data: data) {
                    ScrollView { Image(uiImage: image).resizable().scaledToFit().accessibilityLabel(item.name) }
                } else {
                    ScrollView {
                        let text = String(decoding: data.prefix(100_000), as: UTF8.self)
                        VStack(alignment: .leading, spacing: 12) {
                            if item.name.lowercased().hasSuffix(".md") { Markdown(text: text) }
                            else { Text(text).font(.system(.footnote, design: .monospaced)).frame(maxWidth: .infinity, alignment: .leading) }
                            if data.count > 100_000 { Text("The rest is on your Mac.").font(Dial.text(.footnote)).foregroundStyle(Clean.dim) }
                        }
                        .textSelection(.enabled)
                        .padding(24)
                    }
                    .lightSheet()
                    .padding(8)
                }
            } else if let error {
                // "That file is 3.1 MB" means it is over what the Mac sends.
                Text(error.contains(" MB.") ? "Too large to open here. \(error)" : error)
                    .multilineTextAlignment(.center).padding(32)
            } else {
                ProgressView()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Dial.page.ignoresSafeArea())
        .navigationTitle(item.name)
        .navigationBarTitleDisplayMode(.inline)
        .task {
            do { data = try await model.projectFile(project: project, path: item.path) }
            catch is CancellationError {}
            catch { self.error = error.localizedDescription }
        }
    }
}

private struct PDFPages: UIViewRepresentable {
    var data: Data
    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.autoScales = true
        view.backgroundColor = .clear
        view.document = PDFDocument(data: data)
        return view
    }
    func updateUIView(_ view: PDFView, context: Context) {}
}
