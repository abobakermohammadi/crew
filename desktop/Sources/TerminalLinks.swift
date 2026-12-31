// What a click on a link in the terminal opens. A file is only ever opened in a text editor or shown in the
// Finder, never run. The idea of clickable file:line follows T3 Code's links.ts.
import AppKit
import UniformTypeIdentifiers

enum TerminalLinks {
  enum Target: Equatable { case web(URL), file(URL, line: Int?) }

  /// `a/b.swift:12:3` against the terminal's folder, or a web address. Anything else is nothing.
  static func target(_ link: String, folder: URL?) -> Target? {
    var text = link.trimmingCharacters(in: CharacterSet(charactersIn: " \"'`()[]<>.,;"))
    if let url = URL(string: text), let scheme = url.scheme?.lowercased() {
      if ["http", "https"].contains(scheme) { return .web(url) }
      if scheme == "file" { text = url.path }
    }
    var line: Int?
    let parts = text.components(separatedBy: ":")
    if parts.count > 1, let n = Int(parts[1]) { text = parts[0]; line = n }
    guard !text.isEmpty, !text.contains("://") else { return nil }
    let full = (text as NSString).expandingTildeInPath
    if full.hasPrefix("/") { return .file(URL(fileURLWithPath: full), line: line) }
    guard let folder else { return nil }
    return .file(folder.appending(path: full).standardizedFileURL, line: line)
  }

  @MainActor static func open(_ link: String, folder: URL?) {
    switch target(link, folder: folder) {
    case .web(let url): NSWorkspace.shared.open(url)
    case .file(let url, _):
      guard FileManager.default.fileExists(atPath: url.path) else { NSSound.beep(); return }
      let type = UTType(filenameExtension: url.pathExtension)
      if type?.conforms(to: .text) != false, let editor = NSWorkspace.shared.urlForApplication(toOpen: UTType.plainText) {
        var folder: ObjCBool = false
        FileManager.default.fileExists(atPath: url.path, isDirectory: &folder)
        if !folder.boolValue {
          NSWorkspace.shared.open([url], withApplicationAt: editor, configuration: NSWorkspace.OpenConfiguration())
          return
        }
      }
      NSWorkspace.shared.activateFileViewerSelecting([url])
    case nil: NSSound.beep()
    }
  }
}
