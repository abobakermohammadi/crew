import SwiftUI

private struct Tail: Equatable {
  let message: ChatMessage?
  let distance: CGFloat
  let clipped: Bool

  // Only notify SwiftUI when the message or follow decision changes.
  static func == (lhs: Self, rhs: Self) -> Bool {
    ReadingPosition.near(lhs.distance) == ReadingPosition.near(rhs.distance) && lhs.message == rhs.message && lhs.clipped == rhs.clipped
  }
}

private struct TailKey: PreferenceKey {
  static var defaultValue: Tail? { nil }
  static func reduce(value: inout Tail?, nextValue: () -> Tail?) { value = nextValue() ?? value }
}

struct Transcript<Content: View>: View {
  let last: ChatMessage?
  /// A row to bring into view (Command-F).
  var show: String? = nil
  @Binding var clipped: Bool
  @ViewBuilder let content: () -> Content
  init(last: ChatMessage?, show: String? = nil, clipped: Binding<Bool> = .constant(false), @ViewBuilder content: @escaping () -> Content) {
    self.show = show
    self.last = last
    _clipped = clipped
    self.content = content
  }
  @State private var reading = ReadingPosition()
  @Namespace private var viewport

  var body: some View {
    ScrollViewReader { proxy in
      GeometryReader { bounds in
        ScrollView {
          content().background {
            GeometryReader { frame in
              Color.clear.preference(key: TailKey.self, value: Tail(message: last,
                distance: frame.frame(in: .named(viewport)).maxY - bounds.size.height,
                clipped: frame.frame(in: .named(viewport)).minY < -1))
            }
          }
        }.coordinateSpace(name: viewport).scrollIndicators(.never)
          .onPreferenceChange(TailKey.self) { tail in
            guard let tail else { return }
            if clipped != tail.clipped { clipped = tail.clipped }
            if reading.update(last: tail.message, distance: tail.distance) {
              instantly { proxy.scrollTo("bottom", anchor: .bottom) }
            }
          }
          .onChange(of: show, initial: true) { _, row in if let row { instantly { proxy.scrollTo(row, anchor: .center) } } }
          .overlay(alignment: .bottom) {
            if reading.unread {
              Button {
                reading.resume()
                instantly { proxy.scrollTo("bottom", anchor: .bottom) }
              } label: {
                Image(systemName: "arrow.down").font(.ui(size: 15, weight: .medium))
                  .frame(width: 36, height: 36).background(.regularMaterial, in: Circle())
                  .overlay(Circle().strokeBorder(Theme.paper.opacity(0.15)))
              }.accessibilityLabel("New messages").help("New messages").padding(.bottom, 8)
            }
          }
      }
    }
  }
}

struct DraftItems: View {
  @Environment(Desk.self) var d
  let chat: String

  var body: some View {
    let files = d.files[chat] ?? []
    let line = d.draftLines[chat]
    if line != nil || !files.isEmpty {
      ScrollView {
        VStack(spacing: 6) {
          if let line {
            HStack {
              Image(systemName: "plusminus")
              VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: line.path).lineLimit(1).truncationMode(.middle)
                Text(verbatim: line.excerpt).font(.ui(size: 12, design: .monospaced)).lineLimit(2)
              }.help(line.reference)
              Spacer()
              remove("Remove line from " + line.path) { d.draftLines[chat] = nil }
            }.padding(8).card(12)
          }
          ForEach(files) { file in
            HStack {
              if file.isPicture {
                MacLocalPictures(files: [file], chat: chat, height: 32).frame(width: 36)
                Button(file.name) {
                  let pictures = files.filter(\.isPicture)
                  d.pictures = .local(pictures, index: pictures.firstIndex(of: file) ?? 0, chat: chat)
                }.lineLimit(1)
              } else {
                Image(systemName: "doc").font(.ui(size: 18)).frame(width: 32, height: 32)
                Text(verbatim: file.name).lineLimit(1).truncationMode(.middle).help(file.name)
              }
              Spacer()
              remove("Remove attachment " + file.name) { d.files[chat]?.removeAll { $0.id == file.id } }
            }.padding(4).card(12)
          }
        }.font(.ui(size: 12.5))
      }.frame(height: min(130, CGFloat(files.count * 46 + (line == nil ? 0 : 70))))
    }
  }

  private func remove(_ label: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Image(systemName: "xmark.circle.fill").frame(width: 32, height: 32).contentShape(Rectangle())
    }.disabled(d.busy).help(label).accessibilityLabel(label)
  }
}
