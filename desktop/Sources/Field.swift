import SwiftUI

/// The typing field everywhere: one line with plus, the words, microphone and send. It grows with the words.
struct FieldBox<Extra: View, Words: View, Plus: View, Actions: View>: View {
  @ViewBuilder let extra: () -> Extra
  @ViewBuilder let words: () -> Words
  @ViewBuilder let plus: () -> Plus
  @ViewBuilder let actions: () -> Actions
  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      extra()
      HStack(alignment: .bottom, spacing: 6) {
        plus()
        words().font(Look.chat).frame(maxWidth: .infinity, minHeight: Look.s(28), alignment: .leading)
        actions()
      }
    }.padding(.horizontal, 10).padding(.vertical, Look.s(8))
  }
}

struct PlusButton: View {
  var help = "Attach a picture or file"
  /// With it, plus is a small menu; without it, a plain button.
  var connector: (() -> Void)? = nil
  var createFile: (() -> Void)? = nil
  let action: () -> Void
  var body: some View {
    if let connector {
      Menu {
        Button("Add files…", action: action)
        if let createFile { Button("Create a file…", action: createFile) }
        Button("Add a connector…", action: connector)
      } label: { FootIcon("plus") }.menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize().help(help).accessibilityLabel("Add")
    } else {
      Button(action: action) { FootIcon("plus") }.help(help).accessibilityLabel("Attach")
    }
  }
}

struct MicButton: View {
  @Environment(Desk.self) private var d
  let voice: Voice
  let id: String
  var body: some View {
    let on = voice.active || d.snapshot == "listening"
    Button { voice.toggle(d, id: id) } label: { FootIcon(on ? "stop.circle.fill" : "mic") }
      .help(voice.active ? "Finish dictation" : "Talk").accessibilityLabel(voice.active ? "Finish dictation" : "Talk")
      .onAppear { if !d.demo { voice.warm() } }
  }
}

struct SendArrow: View {
  let ready: Bool
  var body: some View {
    Image(systemName: "arrow.up").font(.ui(size: 13, weight: .semibold)).foregroundStyle(Theme.onPaper).frame(width: Look.s(28), height: Look.s(28))
      .background(ready ? Theme.orange : Theme.supporting, in: Circle())
  }
}

extension Desk {
  /// Paths only mean something when the chats run on this Mac.
  var sameMac: Bool { demo || client?.pairing.urls.first?.host() == "127.0.0.1" }

  /// Where the tool takes no file itself, plus writes the file's path into the words.
  func addPaths(_ key: String) {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = true
    panel.canChooseDirectories = true
    panel.prompt = "Add"
    guard panel.runModal() == .OK else { return }
    drafts[key] = Self.adding(panel.urls.map(\.path), to: drafts[key] ?? "")
  }
  /// Makes only a new file chosen in the save panel; existing files are never replaced.
  func createFile(_ key: String) {
    let panel = NSSavePanel()
    panel.canCreateDirectories = true
    panel.prompt = "Create"
    panel.message = "Choose where to create your new file."
    guard panel.runModal() == .OK, let url = panel.url else { return }
    do {
      try Data().write(to: url, options: .withoutOverwriting)
      drafts[key] = Self.adding([url.path], to: drafts[key] ?? "")
    } catch {
      self.error = "Could not create the file. Choose a new name or another folder."
    }
  }
  nonisolated static func adding(_ paths: [String], to text: String) -> String {
    let added = paths.map { $0.contains(" ") ? "\"\($0)\"" : $0 }.joined(separator: " ")
    return text.isEmpty || text.last?.isWhitespace == true ? text + added + " " : text + " " + added + " "
  }
}
