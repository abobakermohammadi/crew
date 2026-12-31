import PhotosUI
import SwiftUI

/// Chief's card on top of home. Its creature is awake when it has something to say.
struct ChiefCard: View {
    var chief: Agent
    var open: () -> Void
    /// Set when Chief's terminal is read.
    @AppStorage("chiefSeen") private var seen = 0

    private var news: Bool { chief.at > seen }
    private var line: String {
        chief.state == .working ? (chief.doing.isEmpty ? "thinking…" : chief.doing)
            : news ? "has something to say" : "here when you need it"
    }

    var body: some View {
        Button(action: open) {
            HStack(spacing: 12) {
                Creature(kind: chief.kind, color: Theme.orange, asleep: !news && chief.state != .working)
                    .frame(width: 48, height: 40)
                VStack(alignment: .leading, spacing: 4) {
                    Text("✻ Chief").bold().foregroundStyle(Theme.orange)
                    Text(line).foregroundStyle(news ? .white : Theme.dim).lineLimit(2)
                }
                Spacer(minLength: 0)
                if news { Circle().fill(Theme.orange).frame(width: 8, height: 8).accessibilityHidden(true) }
            }
            .font(Theme.mono(.callout))
            .multilineTextAlignment(.leading)
            .crewBox()
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityElement(children: .combine)
    }
}

/// Numbered buttons under one of Chief's messages. Each works once; the gateway removes them.
struct ChiefButtons: View {
    var actions: [ChatAction]
    var model = AppModel.shared
    @State private var busy: String?
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(Array(actions.enumerated()), id: \.element.id) { index, action in
                Button {
                    busy = action.id
                    error = nil
                    Task {
                        defer { busy = nil }
                        do { try await model.chiefAction(action.id) } catch { self.error = error.localizedDescription }
                    }
                } label: {
                    Text(busy == action.id ? "✻ \(action.label)" : "\(index + 1). \(action.label)")
                        .foregroundStyle(Theme.blue)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
                .disabled(busy != nil)
            }
            ErrorLine(text: error)
        }
        .padding(.leading, 20)
    }
}

/// "+" at Chief's prompt: photo or video, file, link. (Voice is the mic next to it.)
struct ChiefAttachButton: View {
    var clean = false
    var upload = ChiefUpload.shared
    @State private var choosing = false
    @State private var photos = false
    @State private var files = false
    @State private var linking = false
    @State private var picked: PhotosPickerItem?
    @State private var link = ""

    var body: some View {
        SwiftUI.Group {
            if clean {
                Button { choosing = true } label: { Image(systemName: "plus").font(.title3).frame(width: 44, height: 44) }
                    .buttonStyle(PressStyle())
            } else {
                Button { choosing = true } label: { Text("+").font(Theme.mono(.title3, .bold)) }
                    .buttonStyle(CrewButtonStyle())
            }
        }
        .accessibilityLabel("Send Chief a photo, video, file or link")
        .confirmationDialog("Videos up to 3 minutes, anything up to \(ChiefUpload.size(ChiefUpload.maxBytes)).",
                            isPresented: $choosing, titleVisibility: .visible) {
            Button("Photo or video") { photos = true }
            Button("File") { files = true }
            Button("Link") { link = ""; linking = true }
        }
        .photosPicker(isPresented: $photos, selection: $picked, matching: .any(of: [.images, .videos]))
        .onChange(of: picked) {
            guard let item = picked else { return }
            picked = nil
            upload.prepare {
                guard let media = try await item.loadTransferable(type: PickedMedia.self) else {
                    throw CrewError(message: "That can't be read.")
                }
                return media.url
            }
        }
        .fileImporter(isPresented: $files, allowedContentTypes: [.image, .movie, .audio]) { result in
            guard let file = try? result.get() else { return }
            upload.prepare {
                let scoped = file.startAccessingSecurityScopedResource()
                defer { if scoped { file.stopAccessingSecurityScopedResource() } }
                return try PickedMedia(copying: file).url
            }
        }
        .alert("Send Chief a link", isPresented: $linking) {
            TextField("https://…", text: $link).textInputAutocapitalization(.never).keyboardType(.URL)
            Button("Cancel", role: .cancel) {}
            Button("Add") { upload.link(link) }
        }
    }
}

/// What is about to go to Chief: size, send, progress, cancel, retry.
struct ChiefAttachment: View {
    /// The prompt text, sent along as the note.
    @Binding var note: String
    var upload = ChiefUpload.shared

    private var failed: Bool { if case .failed = upload.phase { true } else { false } }
    private var canRetry: Bool { upload.item.map { $0.bytes <= ChiefUpload.maxBytes } ?? false }

    var body: some View {
        if upload.phase != .empty {
            VStack(alignment: .leading, spacing: 8) {
                if let item = upload.item {
                    Text(item.bytes > 0 ? "\(item.label) · \(ChiefUpload.size(item.bytes)) of \(ChiefUpload.size(ChiefUpload.maxBytes)) max" : item.label)
                }
                status
                ButtonRow {
                    if upload.phase == .ready || (failed && canRetry) {
                        Button(failed ? "retry" : "send") {
                            upload.send(note: note.trimmingCharacters(in: .whitespacesAndNewlines))
                        }
                        .buttonStyle(CrewButtonStyle(filled: true))
                    }
                    Button(upload.phase == .sent ? "ok" : "cancel") { upload.clear() }
                        .buttonStyle(CrewButtonStyle(color: Theme.dim))
                }
            }
            .crewBox()
            // The note is only dropped once it really arrived.
            .onChange(of: upload.phase) { if upload.phase == .sent { note = "" } }
        }
    }

    @ViewBuilder private var status: some View {
        switch upload.phase {
        case .empty: EmptyView()
        case .preparing: Text("✻ getting it ready…").foregroundStyle(Theme.yellow)
        case .ready: Text("Type a note if you like, then send.").foregroundStyle(Theme.dim)
        case .sending(let done):
            let filled = max(0, min(16, Int((done * 16).rounded())))
            Text(String(repeating: "▪", count: filled) + String(repeating: "▫", count: 16 - filled) + " \(Int(done * 100))%")
                .foregroundStyle(Theme.orange)
                .accessibilityLabel("Sending, \(Int(done * 100)) percent")
        case .failed(let why): Text("! \(why)").foregroundStyle(Theme.red)
        case .sent: Text("sent ✓").foregroundStyle(Theme.green)
        }
    }
}
