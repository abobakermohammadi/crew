// "Control this Mac from your iPhone": three steps and one button that opens Crew Screen, where the owner
// does them. Nothing is granted, clicked or changed from here.
import AppKit
import SwiftUI

/// What Crew Screen wrote down about itself the last time it was open. No key and no code is in it.
struct ScreenSetup: Decodable, Equatable {
  var capture: Bool, accessibility: Bool, added: Bool

  static func read(dir: URL = URL(fileURLWithPath: NSHomeDirectory()).appending(path: ".config/crew")) -> ScreenSetup? {
    (try? Data(contentsOf: dir.appending(path: "screen-setup.json"))).flatMap { try? JSONDecoder().decode(ScreenSetup.self, from: $0) }
  }
}

struct ControlMac: View {
  @Environment(Desk.self) private var d
  @State private var setup: ScreenSetup?
  @State private var missing = false

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text("Control this Mac from your iPhone").fontWeight(.semibold)
      step(1, setup?.capture, "Allow it to see the screen: System Settings, Screen Recording, Crew Screen.", pane: "Privacy_ScreenCapture")
      step(2, setup?.accessibility, "Allow it to click and type: Accessibility, Crew Screen.", pane: "Privacy_Accessibility")
      step(3, setup?.added, "In Crew Screen, press Add my iPhone and compare the two codes.", pane: nil)
      Button("Set up", action: openScreenApp).buttonStyle(.plain).chip()
      if missing { Text("Crew Screen isn’t built on this Mac yet.").foregroundStyle(Theme.orange) }
      else if setup == nil { Text("The check marks show once Crew Screen has been opened.").font(.ui(size: 12)).foregroundStyle(Theme.dim) }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .task {
      if d.demo { setup = ScreenSetup(capture: true, accessibility: false, added: false); return }
      while !Task.isCancelled {
        setup = ScreenSetup.read()
        try? await Task.sleep(for: .seconds(2))
      }
    }
  }

  private func step(_ number: Int, _ done: Bool?, _ words: String, pane: String?) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 9) {
      Image(systemName: done == true ? "checkmark.circle.fill" : "\(number).circle")
        .foregroundStyle(done == true ? Theme.green : Theme.dim)
      Text(words).fixedSize(horizontal: false, vertical: true)
      Spacer(minLength: 8)
      if let pane, done != true, let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?" + pane) {
        Button("Open Settings") { NSWorkspace.shared.open(url) }.buttonStyle(.plain).chip().fixedSize()
          .accessibilityLabel("Open Settings for step \(number)")
      }
    }.accessibilityElement(children: .contain).accessibilityValue(done == true ? "Done" : done == false ? "Not done" : "")
  }

  private func openScreenApp() {
    guard !d.demo else { return }
    guard let app = LocalCrew.screenApp else { missing = true; return }
    missing = false
    NSWorkspace.shared.openApplication(at: app, configuration: .init())
  }
}
