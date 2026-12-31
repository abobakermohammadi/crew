import SwiftUI

/// The server owns the payload. Repeating this request never creates another turn.
struct QueueSend: Encodable {
  let agent, id: String
  let interrupt: Bool
  let now = true
}

extension QueuedMessage {
  func originals(read: (Int) async throws -> Data) async throws -> [Attachment] {
    guard let files, files > 0 else { return [] }
    if localFiles.count == files { return localFiles }
    guard let names, names.count == files, files <= Attachment.maxCount else {
      throw CrewError(message: "Crew couldn’t retrieve the attachments. The message is still waiting.")
    }
    var result = [Attachment]()
    for (index, name) in names.enumerated() {
      let data = try await read(index)
      result.append(Attachment(name: name, data: data))
    }
    return result
  }
}

struct WaitingRow: View {
  @Environment(Desk.self) private var d
  let a: Agent
  let q: QueuedMessage
  @State private var progress: String?

  var body: some View {
    VStack(alignment: .trailing, spacing: 5) {
      if !q.localFiles.isEmpty {
        MacLocalPictures(files: q.localFiles, chat: a.id, height: 90)
      } else if let images = q.images, !images.isEmpty {
        PictureStrip(files: images, chat: a.id, client: d.client, height: 90, trailing: true) { d.pictures = $0 }
      }
      if !q.text.isEmpty {
        Text(q.text).font(Look.chat).lineSpacing(Look.leading).padding(.horizontal, 15).padding(.vertical, 11)
          .background(Theme.paper.opacity(0.05), in: RoundedRectangle(cornerRadius: 18))
      }
      if let count = q.files, count > 0 {
        let names = q.names ?? q.localFiles.map(\.name)
        Text(names.isEmpty ? "\(count) attached" : names.joined(separator: " · "))
          .font(.ui(size: 12)).lineLimit(2).truncationMode(.middle).help(names.joined(separator: "\n"))
      }
      Group {
        if let progress { Text(progress) }
        else if q.sending == true { Text("Sending…") }
        else if let why = q.failed { Text(why).foregroundStyle(Theme.orange).fixedSize(horizontal: false, vertical: true) }
        else { Text("Goes out after this answer") }
      }.font(.ui(size: 12)).foregroundStyle(Theme.dim)
      if progress == nil && q.sending != true {
        HStack(spacing: 10) {
          if q.uncertain != true {
            if a.canSteer == true || d.canStop(a) {
              Button("Send now") { perform("Sending…") { try await d.sendNow(q, in: a) } }
                .help(a.canSteer == true ? "Put into the running answer" : "Stop the answer and send this")
            }
            Button("Change") { perform("Preparing draft…") { try await d.unqueue(q, in: a, change: true) } }
          }
          Button("Remove") { perform("Removing…") { try await d.unqueue(q, in: a, change: false) } }
        }.font(.ui(size: 12))
      }
    }.padding(.leading, 36).frame(maxWidth: .infinity, alignment: .trailing)
      .accessibilityElement(children: .contain)
  }

  private func perform(_ words: String, operation: @escaping @MainActor () async throws -> Void) {
    guard progress == nil else { return }
    progress = words
    Task { @MainActor in
      defer { progress = nil }
      do { try await operation() } catch { d.error = error.localizedDescription }
    }
  }
}
