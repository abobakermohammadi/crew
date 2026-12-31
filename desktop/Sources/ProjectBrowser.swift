import PDFKit
import SwiftUI

/// Every file of a project on the cream sheet, read only, through the Mac's own server.
struct ProjectBrowser: View {
  @Environment(Desk.self) private var d
  let project: CrewProject
  @State private var path = ""
  @State private var list: ProjectFiles?
  @State private var open: ProjectFile?
  @State private var data: Data?
  @State private var error = ""

  static let sample = ProjectFiles(path: "", entries: [
    .init(name: "Reader", path: "Reader", kind: "folder", size: 0, at: 0, changed: true),
    .init(name: "Tests", path: "Tests", kind: "folder", size: 0, at: 0),
    .init(name: "Cover.png", path: "Cover.png", kind: "file", size: 48_000, at: 0, changed: true),
    .init(name: "Package.swift", path: "Package.swift", kind: "file", size: 1_200, at: 0),
    .init(name: "README.md", path: "README.md", kind: "file", size: 3_400, at: 0),
  ])

  var body: some View {
    SidePane {
      HStack(alignment: .top) {
        VStack(alignment: .leading, spacing: 2) {
          Text(open?.name ?? (path.isEmpty ? project.name : (path as NSString).lastPathComponent)).font(Dial.font(20, .bold)).lineLimit(2)
          if open != nil || !path.isEmpty {
            Button { back() } label: { Label(open != nil ? "Back to the files" : "Up", systemImage: "chevron.left").font(Dial.font(13.5)).foregroundStyle(Dial.ink) }
          } else {
            Text("Read only").font(Dial.font(14.5)).foregroundStyle(Dial.ink)
          }
        }
        Spacer()
        Button { d.browsing = nil } label: { Image(systemName: "xmark").font(.system(size: Look.s(12))).padding(6).contentShape(Rectangle()) }
          .help("Close the files").accessibilityLabel("Close the files")
      }.padding(.bottom, 18)
      if !error.isEmpty { Text(error).foregroundStyle(Dial.ink).fixedSize(horizontal: false, vertical: true) }
      if let open { content(open) } else if let list { rows(list) } else if error.isEmpty { ProgressView().controlSize(.small) }
    } foot: { EmptyView() }
      .task(id: path) { await load() }
      .task(id: open?.path) { await read() }
  }

  private func back() {
    error = ""
    if open != nil { open = nil; data = nil } else { list = nil; path = (path as NSString).deletingLastPathComponent }
  }

  @ViewBuilder private func rows(_ list: ProjectFiles) -> some View {
    if list.entries.isEmpty { Text("Nothing in this folder.").foregroundStyle(Dial.ink) }
    ForEach(list.entries) { entry in
      Button {
        error = ""
        if entry.isFolder { self.list = nil; path = entry.path } else { data = nil; open = entry }
      } label: {
        SheetRow(height: 40) {
          Image(systemName: entry.isFolder ? "folder" : "doc").font(.system(size: Look.s(12))).frame(width: 16)
          Text(entry.name).lineLimit(1).truncationMode(.middle)
          Spacer(minLength: 6)
          if entry.changed == true { Text("changed").font(Dial.font(13)).foregroundStyle(Dial.ink) }
          if !entry.isFolder { Text(ByteCountFormatter.string(fromByteCount: Int64(entry.size), countStyle: .file)).font(Dial.font(13)).foregroundStyle(Dial.ink) }
        }.contentShape(Rectangle())
      }.accessibilityLabel((entry.isFolder ? "Folder " : "File ") + entry.name + (entry.changed == true ? ", changed" : ""))
    }
    if list.truncated == true { Text("Only some files are shown.").foregroundStyle(Dial.ink).padding(.top, 8) }
  }

  @ViewBuilder private func content(_ file: ProjectFile) -> some View {
    if let data {
      if let image = NSImage(data: data), !file.name.lowercased().hasSuffix(".pdf") {
        Image(nsImage: image).resizable().scaledToFit()
      } else if file.name.lowercased().hasSuffix(".pdf"), let doc = PDFDocument(data: data) {
        LazyVStack { ForEach(0..<doc.pageCount, id: \.self) { i in
          if let page = doc.page(at: i) { Image(nsImage: page.thumbnail(of: NSSize(width: 700, height: 950), for: .mediaBox)).resizable().scaledToFit() }
        } }
      } else {
        Text(verbatim: String(decoding: data.prefix(100_000), as: UTF8.self)).font(.system(size: Look.s(12), design: .monospaced))
          .textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
        if data.count > 100_000 { Text("Preview shortened").foregroundStyle(Dial.ink) }
      }
    } else if error.isEmpty { ProgressView().controlSize(.small) }
  }

  private func load() async {
    if d.demo { list = Self.sample; return }
    guard let client = d.client else { return }
    do { list = try await client.files(project: project.id, path: path) } catch {
      guard !Task.isCancelled else { return }
      // An older server has no such page: the row goes away.
      if error.localizedDescription == "There is nothing here." { d.filesMissing = true; d.browsing = nil }
      else { self.error = error.localizedDescription }
    }
  }
  private func read() async {
    guard let open else { return }
    if d.demo { data = Data("Sample file\n\nThe Mac sends the real one.".utf8); return }
    guard let client = d.client else { return }
    // Refusals for secrets and size come as a plain sentence.
    do { data = try await client.file(project: project.id, path: open.path) } catch {
      if !Task.isCancelled { self.error = error.localizedDescription }
    }
  }
}

/// Quiet time lines between days and after long pauses.
enum ChatTime {
  static func line(after previous: Int?, at: Int?, now: Date = .now, calendar: Calendar = .current) -> String? {
    guard let at else { return nil }
    let date = Date(timeIntervalSince1970: Double(at) / 1000)
    if let previous {
      let before = Date(timeIntervalSince1970: Double(previous) / 1000)
      guard !calendar.isDate(before, inSameDayAs: date) || date.timeIntervalSince(before) >= 3600 else { return nil }
    } else if calendar.isDate(date, inSameDayAs: now) { return nil }
    let formatter = DateFormatter()
    formatter.calendar = calendar
    formatter.timeZone = calendar.timeZone
    formatter.locale = Locale(identifier: "en_GB")
    formatter.dateFormat = "HH:mm"
    let time = formatter.string(from: date)
    if calendar.isDate(date, inSameDayAs: now) { return "Today " + time }
    if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(date, inSameDayAs: yesterday) { return "Yesterday " + time }
    formatter.dateFormat = "d MMM"
    return formatter.string(from: date) + " " + time
  }
}
