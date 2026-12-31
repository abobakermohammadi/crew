import SwiftUI

extension LimitWindow {
  var label: String {
    switch name {
    case "week": "Weekly"
    case "5h": "Last 5 hours"
    default: name
    }
  }
}

/// The three tools, always in this order. A tool without a reading stays empty, never zero.
struct ToolUse: Identifiable {
  let id: String, name: String, color: Color
  var limit: ToolLimit?
  var worst: Double? { limit?.windows.map(\.used).max() }
  static func all(_ limits: [ToolLimit]) -> [ToolUse] {
    [("claude", "Claude", Theme.orange), ("codex", "Codex", Theme.paper), ("antigravity", "Antigravity", Theme.blue)].map { id, name, color in
      ToolUse(id: id, name: name, color: color, limit: limits.first { $0.id.lowercased() == id })
    }
  }
}

struct UseLine: View {
  let used: Double?, color: Color
  var height: CGFloat = 3
  var body: some View {
    GeometryReader { g in
      Capsule().fill(Theme.paper.opacity(0.12)).overlay(alignment: .leading) {
        if let used { Capsule().fill(used >= 90 ? Theme.red : color).frame(width: g.size.width * min(1, max(0, used / 100))) }
      }
    }.frame(height: height)
  }
}

struct ConnectWindows: View {
  @Environment(Desk.self) private var d
  @State private var copying = false
  @State private var feedback = ""
  @State private var reached = PairStep.waiting
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("Connect your Windows PC").font(.ui(size: 16, weight: .semibold, design: .rounded))
      step(1, "Put Crew-Windows.zip on your PC and unzip it. The PC needs Node 20 or newer from nodejs.org, on the same Wi-Fi or Tailscale.")
      if d.demo || LocalCrew.windowsZip != nil {
        Button("Show the file") {
          if !d.demo, d.snapshot.isEmpty, let zip = LocalCrew.windowsZip { NSWorkspace.shared.activateFileViewerSelecting([zip]) }
        }.chip().padding(.leading, 18).help("Show Crew-Windows.zip in Finder")
      }
      step(2, "Double-click Install Crew.cmd.")
      step(3, "Copy the line here and paste it when the PC asks. That is all it needs.")
      Button(copying ? "Copying…" : "Copy connection line") {
        guard !d.demo, d.snapshot.isEmpty, LocalCrew.available, !copying else { return }
        copying = true
        Task {
          defer { copying = false }
          do {
            try await LocalCrew.copyWindowsLine()
            feedback = "Copied"
          } catch { feedback = "Couldn’t copy. Check Wi-Fi or Tailscale." }
        }
      }.chip().disabled(copying || d.demo || !LocalCrew.available || !d.snapshot.isEmpty)
      Text("The line is like a password. Paste it only into the installer on your own PC.").foregroundStyle(Theme.orange)
        .fixedSize(horizontal: false, vertical: true)
      if !d.demo && !LocalCrew.available { Text("Copy it on the Mac running Crew.").foregroundStyle(Theme.supporting) }
      if !feedback.isEmpty { Text(feedback) }
      state
    }.frame(maxWidth: .infinity, alignment: .leading)
      .task { await follow() }
  }
  @ViewBuilder private var state: some View {
    HStack(spacing: 8) {
      switch reached {
      case .waiting, .help, .found:
        ProgressView().controlSize(.small)
        Text(reached == .found ? "PC found, connecting…" : "Waiting for your PC…").fontWeight(.semibold)
      case .done:
        Image(systemName: "checkmark.circle.fill").foregroundStyle(Theme.green).accessibilityHidden(true)
        Text("PC connected").fontWeight(.semibold)
      }
    }
    if reached == .help {
      Text("Nothing yet. Check the Wi-Fi name on both, or switch Tailscale on on the Mac and the PC.")
        .foregroundStyle(Theme.dim).fixedSize(horizontal: false, vertical: true)
    }
  }
  /// Watches for the PC while this is open.
  private func follow() async {
    if d.demo { return }
    let start = Date.now
    var opened: Double?, already = Set<String>(), found: Date?
    while !Task.isCancelled {
      if let seen = try? await d.client?.seenDevices() {
        if let opened {
          if found == nil && PairStep.arrivedPC(seen, since: opened, already: already) { found = .now }
        } else {
          opened = seen.now
          already = Set(seen.devices.filter { seen.now - $0.last < 30_000 }.map(\.kind))
        }
      }
      reached = PairStep.of(waited: Date.now.timeIntervalSince(start), foundFor: found.map { Date.now.timeIntervalSince($0) })
      try? await Task.sleep(for: .seconds(1))
    }
  }
  private func step(_ n: Int, _ text: String) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 10) {
      Text(String(n)).foregroundStyle(Theme.supporting).monospacedDigit()
      Text(text).fixedSize(horizontal: false, vertical: true)
    }
  }
}

struct ProcessLine: View {
  let h: MachineHealth
  let id: String, name: String, app: HealthApp?, peak: Double
  let online: Bool, force: Bool, closing: String?, close: (String) -> Void
  @State private var armedForce: Bool?
  private var armed: Bool { armedForce == force }
  var body: some View {
    HStack(spacing: 9) {
      if let app { AppMark(name: app.name, mac: h.device == .mac) }
      VStack(alignment: .leading, spacing: 5) {
        HStack(spacing: 8) {
          Text(name).lineLimit(app == nil ? nil : 1).foregroundStyle(app == nil ? Color(red: 0.88, green: 0.66, blue: 0.29) : Theme.paper)
          if app?.agent == true { Text("agent").font(.ui(size: 11)).foregroundStyle(Theme.dim) }
        }
        if armed {
          Text(h.isAgent(id) ? "This is an AI agent. Its work stops." : "Unsaved work may be lost.")
            .font(.ui(size: 11)).foregroundStyle(Theme.orange).fixedSize(horizontal: false, vertical: true)
        } else if let bytes = app?.mem, peak > 0 {
          GeometryReader { g in
            Capsule().fill(Theme.paper.opacity(0.08)).overlay(alignment: .leading) {
              Capsule().fill(Theme.paper.opacity(0.43)).frame(width: g.size.width * min(1, max(0, bytes / peak)))
            }
          }.frame(height: 2)
        }
      }.frame(maxWidth: .infinity, alignment: .leading)
      if let app {
        Text(app.mem.map(MachineHealth.size) ?? "–").font(.ui(size: 11)).monospacedDigit().foregroundStyle(Theme.supporting)
          .help(app.cpu.map { "Processor · \(Int($0))%" } ?? "No processor reading")
      }
      if online {
        Button(closing == id ? "Closing…" : armed ? "Sure?" : force ? "Force" : "Close") {
          if armed { armedForce = nil; close(id) } else { armedForce = force }
        }.font(.ui(size: 12, weight: .medium)).frame(minWidth: 49, minHeight: 26)
          .padding(.horizontal, 4).background(Theme.paper.opacity(0.09), in: Capsule())
          .foregroundStyle(armed ? Theme.red : Theme.paper)
          .disabled(closing != nil)
          .accessibilityHint(name)
          .task(id: armed) {
            guard armed else { return }
            try? await Task.sleep(for: .seconds(5))
            if !Task.isCancelled { armedForce = nil }
          }
      }
    }.frame(minHeight: 31).contentShape(Rectangle())
  }
}

private struct AppMark: View {
  let name: String, mac: Bool
  @State private var icon: NSImage?
  var body: some View {
    Group {
      if let icon { Image(nsImage: icon).resizable().scaledToFit() }
      else {
        Text(String(name.prefix(1)).uppercased()).font(.ui(size: 12, weight: .medium, design: .rounded))
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .background(Theme.paper.opacity(0.1), in: RoundedRectangle(cornerRadius: 6))
      }
    }.frame(width: 25, height: 25).accessibilityHidden(true).onAppear {
      guard mac, !name.contains("/") else { return }
      let workspace = NSWorkspace.shared
      if let match = workspace.runningApplications.first(where: {
        $0.localizedName == name || $0.bundleIdentifier == name || $0.executableURL?.lastPathComponent == name
      }) { icon = match.icon }
      else if let url = workspace.urlForApplication(withBundleIdentifier: name) {
        icon = workspace.icon(forFile: url.path)
      } else {
        for base in ["/Applications/", "/System/Applications/", "/System/Applications/Utilities/"] {
          let path = base + name + ".app"
          if FileManager.default.fileExists(atPath: path) { icon = workspace.icon(forFile: path); break }
        }
      }
    }
  }
}
