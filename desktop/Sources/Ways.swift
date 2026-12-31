import AppKit

/// Carrying a chat on somewhere else, from what the server gives: a command as a list, or a link.
enum Ways {
  /// One word for the shell, whatever is in it.
  static func quoted(_ word: String) -> String { "'" + word.replacingOccurrences(of: "'", with: "'\\''") + "'" }

  /// Every argument goes in alone and quoted. Nothing of a chat's title or words is ever part of it.
  static func script(_ way: ChatWay) -> String? {
    guard let command = way.command, !command.isEmpty else { return nil }
    var lines = ["#!/bin/zsh -il", "rm -f -- \"$0\""]
    for (key, value) in (way.env ?? [:]).sorted(by: { $0.key < $1.key }) {
      guard key.range(of: "^[A-Za-z_][A-Za-z0-9_]*$", options: .regularExpression) != nil else { return nil }
      lines.append("export \(key)=\(quoted(value))")
    }
    if let cwd = way.cwd {
      guard cwd.hasPrefix("/") else { return nil }
      lines.append("cd -- \(quoted(cwd)) || exit 1")
    }
    lines.append("exec " + ([command] + (way.args ?? [])).map(quoted).joined(separator: " "))
    return lines.joined(separator: "\n") + "\n"
  }

  /// The same as one line to paste: every word quoted on its own.
  static func line(_ way: ChatWay) -> String? {
    guard script(way) != nil, let command = way.command else { return nil }
    let env = (way.env ?? [:]).sorted { $0.key < $1.key }.map { "\($0.key)=\(quoted($0.value))" }
    let call = (env + ([command] + (way.args ?? [])).map(quoted)).joined(separator: " ")
    return way.cwd.map { "cd -- \(quoted($0)) && " + call } ?? call
  }

  /// Web and the tools' own links only: never a file or a script behind a link.
  static func link(_ way: ChatWay) -> URL? {
    guard let text = way.url, let url = URL(string: text), ["https", "codex", "claude"].contains(url.scheme?.lowercased() ?? "") else { return nil }
    return url
  }

  /// Something that can really be opened from here; commands only run on this Mac.
  static func usable(_ way: ChatWay?, here: Bool) -> Bool {
    guard let way else { return false }
    return link(way) != nil || (here && script(way) != nil)
  }

  @MainActor static func open(_ way: ChatWay) throws {
    if let url = link(way) {
      NSWorkspace.shared.open(url)
      return
    }
    guard let script = script(way) else { throw CrewError(message: "This chat can’t be opened from here.") }
    let file = FileManager.default.temporaryDirectory.appendingPathComponent("crew-\(UUID().uuidString).command")
    try Data(script.utf8).write(to: file, options: .atomic)
    try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: file.path)
    NSWorkspace.shared.open(file)
  }
}
