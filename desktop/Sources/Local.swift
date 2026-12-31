import CoreImage.CIFilterBuiltins
import SwiftUI

/// Crew on this very Mac: finds it, starts it when it isn't running, and needs no pairing.
/// The link holds the key, so it stays in memory: never written, logged or passed as an argument.
enum LocalCrew {
  private static func info(_ key: String) -> String? { Bundle.main.object(forInfoDictionaryKey: key) as? String }
  private static var home: URL? { info("CrewHome").map { URL(fileURLWithPath: $0) } }
  /// Where release-server.sh puts its checked copies.
  private static var releases: URL { URL(fileURLWithPath: NSHomeDirectory()).appending(path: "Library/Application Support/Crew/server") }
  /// The newest checked copy, the one before it, and last the repository.
  static func folders(releases: URL, home: URL?) -> [URL] {
    ([releases.appending(path: "current"), releases.appending(path: "previous")] + [home].compactMap { $0 })
      .map { $0.resolvingSymlinksInPath() }
      .filter { FileManager.default.fileExists(atPath: $0.appending(path: "gateway/server.mjs").path) }
  }
  private static var node: String? { info("CrewNode").flatMap { FileManager.default.isExecutableFile(atPath: $0) ? $0 : nil } }
  static var available: Bool { node != nil && info("CrewHome") != nil && !folders(releases: releases, home: home).isEmpty }
  /// The separate app that shows and controls the screen, where the server looks for it too.
  static var screenApp: URL? {
    home.map { $0.appending(path: "screen/build/Crew Screen.app") }.flatMap { FileManager.default.fileExists(atPath: $0.path) ? $0 : nil }
  }
  /// The one file the Windows PC needs.
  static var windowsZip: URL? {
    home.map { $0.appending(path: "windows/Crew-Windows.zip") }.flatMap { FileManager.default.fileExists(atPath: $0.path) ? $0 : nil }
  }

  /// `copy` 0 is the newest; higher goes back a step, as far as there are any.
  private static func process(_ script: String, copy: Int = 0) throws -> Process {
    let all = folders(releases: releases, home: home)
    guard !all.isEmpty, let node else { throw CrewError(message: "Crew’s server isn’t on this Mac.") }
    let folder = all[min(copy, all.count - 1)]
    let p = Process()
    p.executableURL = URL(fileURLWithPath: node)
    // Node keeps about three times the memory without this.
    p.arguments = ["--max-semi-space-size=1", "--max-old-space-size=160", "--optimize-for-size", "--single-threaded-gc", "--v8-pool-size=1", folder.appending(path: "gateway/\(script)").path]
    // Where it always ran, so the tools it starts see the same folder.
    p.currentDirectoryURL = home.flatMap { FileManager.default.fileExists(atPath: $0.path) ? $0 : nil } ?? folder
    var env = ProcessInfo.processInfo.environment
    let home = NSHomeDirectory()
    // Opened from Finder an app gets a short PATH, and the server has to find the CLIs.
    env["PATH"] = [URL(fileURLWithPath: node).deletingLastPathComponent().path, home + "/.local/bin", "/opt/homebrew/bin", "/usr/local/bin", env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin"].joined(separator: ":")
    p.environment = env
    p.standardError = FileHandle.nullDevice
    p.standardInput = FileHandle.nullDevice
    return p
  }

  /// The link a phone scans: this Mac's Wi-Fi and Tailscale addresses.
  static func link(local: Bool = false) async throws -> String {
    try await Task.detached {
      let p = try process("pair.mjs"), out = Pipe()
      if local { p.arguments?.append("--local") }
      p.standardOutput = out
      try p.run()
      let data = out.fileHandleForReading.readDataToEndOfFile()
      p.waitUntilExit()
      guard let text = String(data: data, encoding: .utf8), let r = text.range(of: "crew://pair[^\\s]+", options: .regularExpression)
      else { throw CrewError(message: local ? "Couldn’t connect to Crew on this Mac." : "This Mac has no Wi-Fi or Tailscale address right now.") }
      return String(text[r])
    }.value
  }

  /// Called only by the Windows copy button: one line with all the PC needs. It enters no view state and no error.
  @MainActor static func copyWindowsLine() async throws {
    let line = try await Task.detached {
      let p = try process("pair.mjs"), out = Pipe()
      p.arguments?.append("--windows")
      p.standardOutput = out
      try p.run()
      let data = out.fileHandleForReading.readDataToEndOfFile()
      p.waitUntilExit()
      guard p.terminationStatus == 0,
            let line = String(decoding: data, as: UTF8.self).split(whereSeparator: \.isNewline)
              .first(where: { $0.hasPrefix("crew-windows://pair?d=") })
      else { throw CrewError(message: "Couldn’t create a connection line.") }
      return String(line)
    }.value
    try Task.checkCancellation()
    let item = NSPasteboardItem()
    guard item.setData(Data(), forType: .init("org.nspasteboard.ConcealedType")),
          item.setString(line, forType: .string) else { throw CrewError(message: "Couldn’t prepare the clipboard.") }
    NSPasteboard.general.clearContents()
    guard NSPasteboard.general.writeObjects([item]) else { throw CrewError(message: "Couldn’t copy the connection line.") }
  }

  /// Same key, but straight to this Mac, so it also works without Wi-Fi.
  static func pairing() async throws -> Pairing {
    guard var p = Pairing(link: try await link(local: true)) else { throw CrewError(message: "Crew’s server gave an odd answer.") }
    let port = p.urls.first?.port ?? 3300
    p.urls = [URL(string: "https://127.0.0.1:\(port)")!]
    return p
  }

  private static let starting = NSLock()
  private nonisolated(unsafe) static var startedAt = Date.distantPast
  private nonisolated(unsafe) static var last: Process?
  /// Keeps running when the app quits, so the phone and watch stay connected.
  /// Nil when one that was just started is still coming up.
  @discardableResult
  static func start(copy: Int = 0) throws -> Process? {
    starting.lock()
    defer { starting.unlock() }
    // The window and the keeper both ask: one that is still coming up is not started again.
    if last?.isRunning == true && Date.now.timeIntervalSince(startedAt) < 20 { return nil }
    let p = try process("server.mjs", copy: copy)
    p.standardOutput = FileHandle.nullDevice
    try p.run()
    startedAt = .now
    last = p
    return p
  }

  static func connect() async throws -> GatewayClient {
    let client = GatewayClient(pairing: try await pairing())
    if (try? await client.state(since: nil, wait: 0)) != nil { return client }
    try start()
    for _ in 0..<20 {
      try await Task.sleep(for: .milliseconds(500))
      if (try? await client.state(since: nil, wait: 0)) != nil { return client }
    }
    throw CrewError(message: "Crew’s server didn’t start.")
  }
}

/// "Connect iPhone": the code to scan. Only made when this page is open, and hidden again by itself.
struct PhoneCode: View {
  @Environment(Desk.self) var d
  @Environment(\.accessibilityReduceMotion) private var still
  @State private var image: NSImage?
  @State private var why = ""
  @State private var round = 0
  @State private var step = PairStep.waiting
  @State private var watch = false
  @State private var showAway = false
  @AppStorage("crew.awayOffered") private var awayOffered = false
  var body: some View {
    VStack(spacing: 22) {
      switch step {
      case .waiting, .help: code
      case .found:
        ProgressView()
        Text("iPhone found, connecting…").font(.ui(size: 20, weight: .semibold))
      case .done:
        Image(systemName: "checkmark.circle.fill").font(.ui(size: 46)).foregroundStyle(Theme.green).accessibilityHidden(true)
        Text("iPhone connected").font(.ui(size: 26, weight: .bold, design: .rounded))
        Text(watch ? "Watch connected" : "Your watch follows by itself").foregroundStyle(Theme.dim)
        if !awayOffered || showAway {
          Button(AwayCopy.offer) { awayOffered = true; showAway = true }
            .buttonStyle(.plain).chip()
        }
        Button("Done") { awayOffered = true; d.settings = nil; d.panel = nil }.buttonStyle(.plain).chip().keyboardShortcut(.defaultAction)
      }
    }.frame(maxWidth: 420).frame(maxWidth: .infinity).frame(minHeight: 420, alignment: .top)
      .animation(still ? nil : .easeOut(duration: 0.3), value: step)
      .task(id: round) {
        image = nil
        why = ""
        do { image = Self.qr(d.demo ? "crew://pair?d=example" : try await LocalCrew.link()) } catch { why = error.localizedDescription }
        try? await Task.sleep(for: .seconds(180))
        if !Task.isCancelled { image = nil; why = "Hidden for safety. Click to show it again." }
      }
      .task { await follow() }
      .sheet(isPresented: $showAway) {
        AwayFromHomePage(onClose: { showAway = false }, onShowNewCode: {
          showAway = false
          step = .waiting
          round += 1
        }).environment(d)
      }
  }

  @ViewBuilder private var code: some View {
    Text("Connect your iPhone").font(.ui(size: 26, weight: .bold, design: .rounded))
    ZStack {
      RoundedRectangle(cornerRadius: 24).fill(image == nil ? Theme.paper.opacity(0.07) : .white)
      if let image { Image(nsImage: image).interpolation(.none).resizable().padding(18).accessibilityLabel("Pairing code") }
      else if !why.isEmpty { Button(why) { round += 1 }.multilineTextAlignment(.center).padding() }
      else { ProgressView() }
    }.frame(width: 300, height: 300).overlay { if image != nil { ScanRing() } }.transition(.opacity)
    Text("Waiting for your iPhone…").fontWeight(.semibold)
    Text("Open Crew on it and scan this. It must be on the same Wi-Fi as this Mac, or both on Tailscale.").multilineTextAlignment(.center)
    if step == .help {
      Text("Nothing yet. Check the Wi-Fi name on both. Away from home, switch Tailscale on on the Mac and the iPhone, then show a new code.")
        .foregroundStyle(Theme.orange).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
    }
    Text("The code works like a password, so don’t share a picture of it.")
      .font(.ui(size: 12.5)).foregroundStyle(Theme.dim).multilineTextAlignment(.center)
  }

  /// Watches for the phone while the page is open.
  private func follow() async {
    if d.demo {
      step = d.snapshot == "pair-found" ? .found : d.snapshot == "pair-done" ? .done : .waiting
      return
    }
    let start = Date.now
    var opened: Double?, already = Set<String>(), found: Date?
    while !Task.isCancelled {
      if let seen = try? await d.client?.seenDevices() {
        if let opened {
          if found == nil && PairStep.arrived(seen, since: opened, already: already) { found = .now }
          watch = seen.devices.contains { $0.kind == "watch" }
        } else {
          // What already talks now is not the news this page waits for.
          opened = seen.now
          already = Set(seen.devices.filter { seen.now - $0.last < 30_000 }.map(\.kind))
        }
      }
      step = PairStep.of(waited: Date.now.timeIntervalSince(start), foundFor: found.map { Date.now.timeIntervalSince($0) })
      try? await Task.sleep(for: .seconds(1))
    }
  }
  static func qr(_ text: String) -> NSImage? {
    let f = CIFilter.qrCodeGenerator()
    f.message = Data(text.utf8)
    f.correctionLevel = "L"
    guard let out = f.outputImage?.transformed(by: .init(scaleX: 8, y: 8)), let cg = CIContext().createCGImage(out, from: out.extent) else { return nil }
    return NSImage(cgImage: cg, size: .zero)
  }
}
