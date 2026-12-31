// Friendly "Use it away from home" page for the Mac.
// Reads GET /v1/away (read-only status + own address only). Never signs in, installs, or changes settings.
import AppKit
import SwiftUI

struct AwayStatus: Decodable, Equatable, Sendable {
  struct PhoneSeen: Decodable, Equatable, Sendable {
    var homeSeen: Bool
    var anyAway: Bool
    var recentAway: Bool
    var homeLast: Double?
    var awayLast: Double?
  }
  struct PhoneLinks: Decodable, Equatable, Sendable {
    var ios: String
    var android: String
  }

  var state: String
  var installed: Bool
  var signedIn: Bool
  var running: Bool
  var computer: String
  var address: String?
  var awayUrl: String?
  var dnsName: String?
  var fp: String?
  var port: Int?
  var urls: [String]
  var canLearn: Bool
  var reason: String?
  var works: Bool
  var phoneSeen: PhoneSeen
  var message: String
  var disclaimer: String
  var computerLink: String
  var phoneLinks: PhoneLinks

  static let sample = AwayStatus(
    state: "on",
    installed: true,
    signedIn: true,
    running: true,
    computer: "on",
    address: nil,
    awayUrl: nil,
    dnsName: nil,
    fp: nil,
    port: 3300,
    urls: [],
    canLearn: true,
    reason: nil,
    works: false,
    phoneSeen: .init(homeSeen: true, anyAway: false, recentAway: false, homeLast: nil, awayLast: nil),
    message: "Tailscale is on here. On your phone, turn on Tailscale and sign in with the same account as on your computer.",
    disclaimer: AwayCopy.disclaimer,
    computerLink: AwayCopy.downloadURL.absoluteString,
    phoneLinks: .init(ios: AwayCopy.appStoreURL.absoluteString, android: AwayCopy.playStoreURL.absoluteString)
  )
}

extension GatewayClient {
  func awayStatus() async throws -> AwayStatus { try await get("v1/away") }
}

/// Plain-words copy shared by the Mac view and its tests. No "VPN", "tailnet", or "IP".
enum AwayCopy {
  static let title = "Use it away from home"
  static let offer = "Not at home? Set this up once, 2 minutes"
  static let disclaimer = "Free for personal use. Tailscale is another company; it connects your own devices, it does not see your chats."
  static let phoneInstruction = "Sign in with the same account as on your computer"
  static let works = "Works away from home"
  static let downloadURL = URL(string: "https://tailscale.com/download")!
  static let appStoreURL = URL(string: "https://apps.apple.com/app/tailscale/id1470499037")!
  static let playStoreURL = URL(string: "https://play.google.com/store/apps/details?id=com.tailscale.ipn")!

  static func computerButtonTitle(installed: Bool) -> String {
    installed ? "Open Tailscale" : "Get Tailscale"
  }

  static func computerDone(_ status: AwayStatus) -> Bool {
    status.state == "on" && status.canLearn
  }

  static func needsNewCode(_ status: AwayStatus) -> Bool {
    status.state == "on" && !status.canLearn
  }

  static func computerDetail(_ status: AwayStatus) -> String {
    switch status.state {
    case "missing": return "Not installed on this Mac yet."
    case "signed_out": return "Installed. Sign in to Tailscale on this Mac."
    case "off": return "Installed, but switched off. Open it and switch it on."
    case "starting": return "Turning on now…"
    case "on":
      return status.canLearn ? "Installed, signed in, and on." : "Could not verify this Mac’s address. Show a new code instead."
    default: return "Could not check Tailscale on this Mac."
    }
  }

  static func summary(_ status: AwayStatus) -> String {
    if status.works { return works }
    return status.message
  }
}

/// Entry row placed in Settings > Devices.
struct AwayFromHomeRow: View {
  @Environment(Desk.self) private var d
  @State private var open = false
  @State private var status: AwayStatus?

  var body: some View {
    Button { open = true } label: {
      HStack(spacing: 12) {
        Image(systemName: status?.works == true ? "checkmark.circle.fill" : "globe")
          .foregroundStyle(status?.works == true ? Theme.green : Theme.paper)
          .frame(width: Look.s(20))
        VStack(alignment: .leading, spacing: 2) {
          Text(AwayCopy.title).fontWeight(.medium)
          Text(subtitle).font(.ui(size: 12)).foregroundStyle(Theme.dim).lineLimit(2)
        }
        Spacer()
        Image(systemName: "chevron.right").font(.ui(size: 12)).foregroundStyle(Theme.dim)
      }
      .padding(12)
      .card(10)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityElement(children: .combine)
    .accessibilityLabel(AwayCopy.title)
    .accessibilityValue(subtitle)
    .task {
      if d.demo { status = .sample; return }
      status = try? await d.client?.awayStatus()
    }
    .sheet(isPresented: $open) {
      AwayFromHomePage(onClose: { open = false }, onShowNewCode: {
        open = false
        d.settings = .devices
      })
      .environment(d)
    }
  }

  private var subtitle: String {
    guard let status else { return "At home Crew works on the same Wi-Fi without it." }
    if status.works { return AwayCopy.works }
    return status.installed && status.state == "on" ? "Almost ready — finish on your phone" : AwayCopy.offer
  }
}

/// One friendly page in three steps, opened from Settings > Devices or right after the first pairing.
struct AwayFromHomePage: View {
  @Environment(Desk.self) private var d
  var onClose: () -> Void
  var onShowNewCode: (() -> Void)? = nil

  @State private var status: AwayStatus?
  @State private var checking = false
  @State private var error = ""

  var body: some View {
    VStack(alignment: .leading, spacing: 18) {
      HStack {
        Text(AwayCopy.title).font(.ui(size: 22, weight: .bold, design: .rounded))
          .accessibilityAddTraits(.isHeader)
        Spacer()
        Button { onClose() } label: { Image(systemName: "xmark").frame(width: 28, height: 28).contentShape(Rectangle()) }
          .buttonStyle(.plain)
          .accessibilityLabel("Close")
      }

      Text("At home Crew works on the same Wi-Fi without extra setup. Away from home your phone needs Tailscale.")
        .foregroundStyle(Theme.dim)
        .fixedSize(horizontal: false, vertical: true)

      Text(AwayCopy.disclaimer)
        .font(.ui(size: 12))
        .foregroundStyle(Theme.dim)
        .fixedSize(horizontal: false, vertical: true)

      if !error.isEmpty {
        Text(error).font(.ui(size: 12.5)).foregroundStyle(Theme.orange)
      }

      stepRow(
        number: 1,
        done: status.map(AwayCopy.computerDone) ?? false,
        title: "On this Mac",
        detail: status.map(AwayCopy.computerDetail) ?? "Checking Tailscale…"
      ) {
        let installed = status?.installed ?? false
        Button(AwayCopy.computerButtonTitle(installed: installed)) {
          if installed { Self.openTailscaleApp() }
          else { NSWorkspace.shared.open(AwayCopy.downloadURL) }
        }
        .buttonStyle(.plain).chip()
      }

      stepRow(
        number: 2,
        done: status?.works == true,
        title: "On your phone",
        detail: AwayCopy.phoneInstruction
      ) {
        HStack(spacing: 8) {
          Button("App Store") { NSWorkspace.shared.open(AwayCopy.appStoreURL) }
            .buttonStyle(.plain).chip()
          Button("Play Store") { NSWorkspace.shared.open(AwayCopy.playStoreURL) }
            .buttonStyle(.plain).chip()
        }
      }

      stepRow(
        number: 3,
        done: status?.works == true,
        title: "Check both sides",
        detail: status.map(AwayCopy.summary) ?? "Checking…"
      ) {
        HStack(spacing: 8) {
          Button(checking ? "Checking…" : "Check again") { Task { await check() } }
            .buttonStyle(.plain).chip().disabled(checking)
          if let status, AwayCopy.needsNewCode(status), let onShowNewCode {
            Button("Show new code") { onShowNewCode() }
              .buttonStyle(.plain).chip()
          }
        }
      }

      Text("A phone that is already paired learns the new address automatically over the home connection with the same certificate — no need to scan again. If that is not possible, Crew asks you to show a new code.")
        .font(.ui(size: 12))
        .foregroundStyle(Theme.dim)
        .fixedSize(horizontal: false, vertical: true)

      HStack {
        Spacer()
        Button("Done") { onClose() }.buttonStyle(.plain).chip().keyboardShortcut(.defaultAction)
      }
    }
    .padding(24)
    .frame(width: 500)
    .background(Theme.raised)
    .task {
      await check()
      while !Task.isCancelled {
        try? await Task.sleep(for: .seconds(4))
        if !Task.isCancelled && !checking { await check(silent: true) }
      }
    }
  }

  private func stepRow<Action: View>(number: Int, done: Bool, title: String, detail: String, @ViewBuilder action: () -> Action) -> some View {
    HStack(alignment: .top, spacing: 12) {
      ZStack {
        Circle().fill(done ? Theme.green.opacity(0.2) : Theme.paper.opacity(0.08)).frame(width: 28, height: 28)
        if done {
          Image(systemName: "checkmark").font(.ui(size: 12, weight: .bold)).foregroundStyle(Theme.green)
        } else {
          Text("\(number)").font(.ui(size: 12, weight: .semibold)).foregroundStyle(Theme.dim)
        }
      }
      .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 6) {
        Text(title).fontWeight(.semibold)
        Text(detail).font(.ui(size: 12.5)).foregroundStyle(done ? Theme.green : Theme.dim).fixedSize(horizontal: false, vertical: true)
        action()
      }
      Spacer(minLength: 0)
    }
    .padding(12)
    .card(10)
    .accessibilityElement(children: .contain)
  }

  private func check(silent: Bool = false) async {
    if d.demo { status = .sample; return }
    guard let client = d.client else {
      if !silent { error = "Connect to Crew on this Mac first." }
      return
    }
    if !silent { checking = true }
    defer { if !silent { checking = false } }
    do {
      status = try await client.awayStatus()
      error = ""
    } catch {
      if !silent { self.error = error.localizedDescription }
    }
  }

  private static func openTailscaleApp() {
    let appURL = URL(fileURLWithPath: "/Applications/Tailscale.app")
    if FileManager.default.fileExists(atPath: appURL.path) {
      NSWorkspace.shared.openApplication(at: appURL, configuration: .init())
    } else {
      NSWorkspace.shared.open(AwayCopy.downloadURL)
    }
  }
}
