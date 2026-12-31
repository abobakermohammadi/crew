import SwiftUI
import UniformTypeIdentifiers

struct MacPictures: View {
  @Environment(Desk.self) private var d
  var files: [StepImage]
  var height: CGFloat
  var mine = false
  var body: some View {
    let chat = d.selected?.id ?? d.route.last ?? ""
    let all = d.chats[chat]?.messages.flatMap { $0.images ?? [] } ?? []
    PictureStrip(files: files, chat: chat, client: d.client, height: height, trailing: mine, gallery: all) { d.pictures = $0 }
  }
}

struct MacLocalPictures: View {
  @Environment(Desk.self) private var d
  var files: [Attachment]
  var chat: String
  var height: CGFloat
  var body: some View {
    let pictures = files.filter { $0.isPicture }
    PictureStrip(files: PictureShow.local(pictures, index: 0, chat: chat).files, chat: chat,
                 client: nil, local: pictures, height: height, trailing: height > 34) { d.pictures = $0 }
  }
}

struct PictureViewer: View {
  @Environment(Desk.self) private var d
  let shown: PictureShow

  nonisolated static func size(_ picture: CGSize, in window: CGSize) -> CGSize {
    guard window.width > 0, window.height > 0 else { return .zero }
    return PictureEditor.size(picture, in: CGSize(width: window.width * 2 / 3, height: window.height * 2 / 3))
  }

  /// Leave room for the name, navigation and note controls even on a very tall or wide picture.
  nonisolated static func panel(_ picture: CGSize, in window: CGSize) -> CGSize {
    let controls: CGFloat = 150
    let fit = size(picture, in: CGSize(width: window.width, height: window.height - controls * 1.5))
    return CGSize(width: min(window.width * 2 / 3, max(406, fit.width)),
                  height: min(window.height * 2 / 3, max(280, fit.height + controls)))
  }

  var body: some View {
    let chats = NoteDestination.choices(d.state.agents, locked: d.locked)
    let rooms = RoomsModel.shared.live.map { NoteDestination(id: Desk.roomRoutePrefix + $0.id, title: $0.title, room: true) }
    PictureEditor(show: shown, client: d.client, choices: chats + rooms, close: { d.pictures = nil }) { id, text, file, original in
      if let original { d.files[shown.chat]?.removeAll { $0.id == original } }
      if id == Fresh.key {
        let project = d.state.agents.first { $0.id == shown.chat }.flatMap { d.project($0) }
        d.drafts[id] = [d.drafts[id] ?? "", text].filter { !$0.isEmpty }.joined(separator: "\n")
        d.files[id,default: []].append(file)
        d.fresh(project)
      } else {
        d.outgoing.send(text, files: [file], to: id, seen: d.userTexts(id))
        if id.hasPrefix(Desk.roomRoutePrefix) { d.openRoom(String(id.dropFirst(Desk.roomRoutePrefix.count))) }
        else if id != shown.chat { d.open(id) }
      }
    }.id(shown.id).task { d.roomsReady(); await RoomsModel.shared.refresh() }
  }
}

struct PictureInput: ViewModifier {
  @Environment(Desk.self) private var d
  let chat: String
  @State private var drafts: [URL] = []
  func body(content: Content) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      if !drafts.isEmpty {
        Menu("Picture drafts (\(drafts.count))") {
          ForEach(Array(drafts.enumerated()),id: \.offset) { n, url in
            Button("Picture \(n+1)") {
              if let data = try? Data(contentsOf: url) {
                d.pictures = .local([Attachment(name: "Picture draft",data: data)], index: 0, chat: chat)
              }
            }
          }
        }.fixedSize().menuStyle(.borderlessButton).foregroundStyle(Theme.dim)
      }
      content
        .onPasteCommand(of: [.image]) { take($0) }
        .onDrop(of: [.image,.fileURL], isTargeted: nil) { take($0); return true }
    }.task(id: d.pictures?.id) { if d.pictures == nil { drafts = PictureDraft.recent(chat) } }
  }
  private func take(_ items: [NSItemProvider]) {
    for item in items.prefix(Attachment.maxCount) {
      let url = item.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)
      item.loadDataRepresentation(forTypeIdentifier: (url ? UTType.fileURL : .image).identifier) { bytes, _ in
        let path = url ? bytes.flatMap { URL(dataRepresentation: $0, relativeTo: nil) } : nil
        let source: Data?
        if url {
          guard let path, path.isFileURL, (try? path.resourceValues(forKeys: [.isRegularFileKey]))?.isRegularFile == true else { return }
          source = try? FileHandle(forReadingFrom: path).read(upToCount: Attachment.maxBytes + 1)
        } else { source = bytes }
        Task { @MainActor in
          guard let source, !source.isEmpty, source.count <= Attachment.maxBytes else {
            d.error = "Choose a nonempty file up to 20 MB."; return
          }
          let file: Attachment
          if let cg = PictureNotes.image(source), let picture = PictureNotes().flatten(cg) { file = picture }
          else if chat == Fresh.key, let path { file = Attachment(name: path.lastPathComponent, data: source) }
          else { d.error = "Can’t read this picture."; return }
          guard (d.files[chat]?.count ?? 0) < Attachment.maxCount,
                (d.files[chat] ?? []).reduce(file.data.count, { $0 + $1.data.count }) <= Attachment.maxBytes
          else { d.error = "Choose up to four files, 20 MB total."; return }
          d.files[chat,default: []].append(file)
        }
      }
    }
  }
}
