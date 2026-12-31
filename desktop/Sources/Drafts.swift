import AppKit

/// Half-written messages survive quitting: one small file in the app's own folder, readable by the owner only.
@MainActor final class DraftFile {
  let url: URL
  private var pending: [String: String]?
  private var waiting: Task<Void, Never>?
  private var quitting: NSObjectProtocol?

  init(url: URL = URL.applicationSupportDirectory.appending(path: "Crew/drafts.json")) {
    self.url = url
    quitting = NotificationCenter.default.addObserver(forName: NSApplication.willTerminateNotification, object: nil, queue: .main) { [weak self] _ in
      MainActor.assumeIsolated { self?.flush() }
    }
  }

  /// A chat that is still starting has no name to come back to.
  nonisolated static func worth(_ drafts: [String: String]) -> [String: String] {
    drafts.filter { !$0.key.hasPrefix("new:") && !$0.value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
  }

  func read() -> [String: String] {
    guard let data = try? Data(contentsOf: url) else { return [:] }
    return (try? JSONDecoder().decode([String: String].self, from: data)) ?? [:]
  }

  /// Written a moment after the typing pauses.
  func keep(_ drafts: [String: String]) {
    pending = Self.worth(drafts)
    waiting?.cancel()
    waiting = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(400))
      if !Task.isCancelled { self?.flush() }
    }
  }

  func flush() {
    guard let drafts = pending, let data = try? JSONEncoder().encode(drafts) else { return }
    pending = nil
    let files = FileManager.default
    try? files.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    // Made with 0600 from the first byte, then put in place in one move.
    let next = url.appendingPathExtension("next")
    try? files.removeItem(at: next)
    guard files.createFile(atPath: next.path, contents: data, attributes: [.posixPermissions: 0o600]) else { return }
    if rename(next.path, url.path) != 0 { try? files.removeItem(at: next) }
  }
}
