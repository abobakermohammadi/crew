import SwiftUI
import SwiftTerm

/// The terminal's screen; it says when its shell ended.
final class ShellScreen: LocalProcessTerminalView {
  var ended: (() -> Void)?
  /// The folder it was started in: file names in its output are read against it.
  var folder: URL?
  override func requestOpenLink(source: TerminalView, request: TerminalLinkRequest) {
    TerminalLinks.open(request.link, folder: folder)
  }
  override func processTerminated(_ source: LocalProcess, exitCode: Int32?) {
    super.processTerminated(source, exitCode: exitCode)
    ended?()
  }
}

/// A real terminal with your own shell. One per chat; it keeps running until you end it or quit Crew.
@MainActor @Observable final class Shell {
  private(set) var running = false
  @ObservationIgnored private(set) var screen = Shell.blank()

  private static func blank() -> ShellScreen {
    let v = ShellScreen(frame: .init(x: 0, y: 0, width: 640, height: 480))
    v.font = .monospacedSystemFont(ofSize: 12.5, weight: .regular)
    v.nativeBackgroundColor = NSColor(white: 0.105, alpha: 1)
    v.nativeForegroundColor = NSColor(white: 0.9, alpha: 1)
    v.caretColor = NSColor(red: 0.85, green: 0.47, blue: 0.34, alpha: 1)
    return v
  }

  func start(in folder: URL) {
    close()
    screen = Shell.blank()
    screen.folder = folder
    screen.ended = { [weak self] in Task { @MainActor in self?.running = false } }
    let shell = ProcessInfo.processInfo.environment["SHELL"] ?? "/bin/zsh"
    let env = Terminal.getEnvironmentVariables() + ["SHELL=" + shell, "PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"]
    running = true
    // A dash in front of the name makes it a login shell, so your own setup is loaded.
    screen.startProcess(executable: shell, environment: env, execName: "-" + (shell as NSString).lastPathComponent, currentDirectory: folder.path)
  }
  func write(_ text: String) { screen.send(txt: text) }
  /// Everything on it, for tests.
  var text: String { screen.selectAll(); return screen.getSelection() ?? "" }
  func close() {
    screen.ended = nil
    if running { screen.terminate() }
    running = false
  }
}

private struct ShellView: NSViewRepresentable {
  let screen: ShellScreen
  func makeNSView(context: Context) -> ShellScreen {
    DispatchQueue.main.async { screen.window?.makeFirstResponder(screen) }
    return screen
  }
  func updateNSView(_ view: ShellScreen, context: Context) {}
}

struct ShellPanel: View {
  @Environment(Desk.self) var d
  let a: Agent
  private var shell: Shell { d.shell(a.id) }
  private var key: String { "shell.folder." + a.project }
  private var folder: URL? { d.directories[a.id] ?? UserDefaults.standard.string(forKey: key).map { URL(fileURLWithPath: $0) } }
  var body: some View {
    content.task(id: a.id) { await openOwn() }
  }
  /// In the chat's own folder, without asking.
  private func openOwn() async {
    guard !shell.running, !d.demo else { return }
    if let cwd = try? await d.client?.ways(agent: a.id).terminal?.cwd, !Task.isCancelled, !shell.running {
      d.directories[a.id] = URL(fileURLWithPath: cwd)
      shell.start(in: URL(fileURLWithPath: cwd))
    }
  }
  @ViewBuilder private var content: some View {
    if shell.running {
      VStack(alignment: .leading, spacing: 10) {
        HStack {
          Text(folder?.lastPathComponent ?? a.project).foregroundStyle(Theme.dim)
          Spacer()
          Button("Ask about the selection") { ask() }.foregroundStyle(Theme.dim)
          Button("End") { shell.close() }.foregroundStyle(Theme.dim)
        }
        ShellView(screen: shell.screen).id(ObjectIdentifier(shell.screen)).frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    } else {
      VStack(alignment: .leading, spacing: 12) {
        Text("Your own terminal on this Mac. It stays open until you end it or quit Crew.").foregroundStyle(Theme.dim)
        if let folder { Button("Open in " + folder.lastPathComponent) { shell.start(in: folder) }.chip() }
        Button(folder == nil ? "Choose the " + a.project + " folder" : "Other folder…") { choose() }.chip()
        Spacer(minLength: 0)
      }.frame(maxWidth: .infinity, alignment: .leading)
    }
  }
  private func ask() {
    let text = (shell.screen.getSelection() ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else { d.chatError = "Select some text in the terminal first."; return }
    d.drafts[a.id] = [d.drafts[a.id] ?? "", "From the terminal:\n```\n\(text.prefix(4000))\n```\n"].filter { !$0.isEmpty }.joined(separator: "\n")
    d.focusField += 1
    d.inspector = nil
  }
  private func choose() {
    let panel = NSOpenPanel()
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    panel.prompt = "Open here"
    guard panel.runModal() == .OK, let url = panel.url else { return }
    d.directories[a.id] = url
    UserDefaults.standard.set(url.path, forKey: key)
    shell.start(in: url)
  }
}
