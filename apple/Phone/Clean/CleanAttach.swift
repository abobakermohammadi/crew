import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// The "+" of a session: pictures and files that go with the next message.
struct AttachMenu<More: View>: View {
    @Binding var files: [Attachment]
    var allowed: Bool
    var failed: (String) -> Void
    @ViewBuilder var more: More
    @State private var photos = false
    @State private var importing = false
    @State private var picked: [PhotosPickerItem] = []

    var body: some View {
        Menu {
            if allowed {
                Button("Photos", systemImage: "photo") { photos = true }
                Button("Files", systemImage: "folder") { importing = true }
            }
            more
        } label: {
            Image(systemName: "plus").font(Dial.text(.body)).foregroundStyle(Clean.dim).cleanTarget()
        }
        .accessibilityLabel("Attach and more")
        .photosPicker(isPresented: $photos, selection: $picked, maxSelectionCount: max(1, Attachment.maxCount - files.count), matching: .images)
        .onChange(of: picked) {
            let items = picked
            guard !items.isEmpty else { return }
            picked = []
            Task {
                for item in items {
                    guard let data = try? await item.loadTransferable(type: Data.self),
                          // Sent as JPEG: not every tool can open an iPhone's own format.
                          let small = UIImage(data: data).flatMap(Self.jpeg) else {
                        failed("That picture can't be read.")
                        continue
                    }
                    add(Attachment(name: "photo-\(files.count + 1).jpg", data: small))
                }
            }
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            for url in (try? result.get()) ?? [] {
                let scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? Int.max
                guard size <= Attachment.maxBytes, let data = try? Data(contentsOf: url) else {
                    failed("\(url.lastPathComponent) is over 20 MB or can't be read.")
                    continue
                }
                add(Attachment(name: url.lastPathComponent, data: data))
            }
        }
    }

    private func add(_ file: Attachment) {
        if files.count >= Attachment.maxCount { failed("At most \(Attachment.maxCount) files at once.") }
        else if files.reduce(file.data.count, { $0 + $1.data.count }) > Attachment.maxBytes { failed("Attachments may be 20 MB together.") }
        else { files.append(file) }
    }

    private static func jpeg(_ image: UIImage) -> Data? {
        let longest = max(image.size.width, image.size.height) * image.scale
        guard longest > 2400 else { return image.jpegData(compressionQuality: 0.85) }
        let scale = 2400 / longest
        let size = CGSize(width: image.size.width * image.scale * scale, height: image.size.height * image.scale * scale)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.85) { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
    }
}

/// What is about to be sent, each removable.
struct AttachChips: View {
    @Binding var files: [Attachment]
    /// A tap on a picture opens it for notes.
    var open: ((Attachment) -> Void)? = nil
    var body: some View {
        if !files.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(files) { file in
                        AttachChip(file: file, open: open) { files.removeAll { $0.id == file.id } }
                    }
                }
                .padding(.horizontal, 8)
            }
        }
    }
}

/// Only the cross removes: a tap on the name never does.
private struct AttachChip: View {
    var file: Attachment
    var open: ((Attachment) -> Void)? = nil
    var remove: () -> Void
    @State private var picture: UIImage?

    var body: some View {
        HStack(spacing: 8) {
            Group {
                if let picture { Image(uiImage: picture).resizable().scaledToFill() }
                else { Image(systemName: "doc").foregroundStyle(Clean.dim) }
            }
            .frame(width: 32, height: 32)
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            .accessibilityHidden(open == nil || !file.isPicture)
            .onTapGesture { if file.isPicture { open?(file) } }
            .accessibilityLabel("Write notes on " + file.name)
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { if file.isPicture { open?(file) } }
            Text(file.name).font(Dial.text(.footnote)).lineLimit(1).truncationMode(.middle).frame(maxWidth: 140)
            Button(action: remove) {
                Image(systemName: "xmark").font(Dial.text(.caption2).weight(.bold)).foregroundStyle(Clean.dim).cleanTarget()
            }
            .buttonStyle(PressStyle())
            .accessibilityLabel("Remove \(file.name)")
        }
        .padding(.leading, 6)
        .background(Clean.raised, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .task { picture = await UIImage(data: file.data)?.byPreparingThumbnail(ofSize: CGSize(width: 96, height: 96)) }
    }
}
