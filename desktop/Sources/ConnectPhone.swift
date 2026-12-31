// Pairing as it happens: waiting, found, connected, or a little help. The server says which paired devices
// talked to it (GET /v1/devices); no address and no key is in that answer.
import SwiftUI

struct SeenDevices: Decodable, Sendable {
  struct Device: Decodable, Identifiable, Hashable, Sendable {
    var kind: String
    var first, last: Double
    var id: String { kind }
    var name: String { ["iphone": "iPhone", "watch": "Apple Watch", "ipad": "iPad", "android": "Android phone", "windows": "Windows PC"][kind] ?? "A device" }
    /// Old apps do not say what they are; they count as a phone.
    var isPhone: Bool { kind != "watch" && kind != "windows" }
    func line(now: Double) -> String {
      now - last < 60_000 ? "connected now"
        : Date(timeIntervalSince1970: last / 1000).formatted(.relative(presentation: .numeric))
    }
  }
  var now: Double
  var devices: [Device]
}

extension GatewayClient {
  func seenDevices() async throws -> SeenDevices { try await get("v1/devices") }
}

enum PairStep: Equatable {
  case waiting, help, found, done

  /// A phone that was not already talking when the page opened, and has talked since.
  static func arrived(_ seen: SeenDevices, since opened: Double, already: Set<String>) -> Bool {
    seen.devices.contains { $0.isPhone && $0.last > opened && !already.contains($0.kind) }
  }
  /// The same for the PC, which says so itself.
  static func arrivedPC(_ seen: SeenDevices, since opened: Double, already: Set<String>) -> Bool {
    seen.devices.contains { $0.kind == "windows" && $0.last > opened && !already.contains($0.kind) }
  }
  static func of(waited: TimeInterval, foundFor: TimeInterval?) -> PairStep {
    if let foundFor { return foundFor < 2 ? .found : .done }
    return waited < 60 ? .waiting : .help
  }
}

/// A soft ring around the code while it waits. Still with Reduce Motion.
struct ScanRing: View {
  @Environment(\.accessibilityReduceMotion) private var still
  @State private var out = false
  var body: some View {
    RoundedRectangle(cornerRadius: 30).strokeBorder(Theme.orange, lineWidth: 2)
      .padding(-10).scaleEffect(out ? 1.04 : 1).opacity(still ? 0.35 : out ? 0.12 : 0.6)
      .onAppear { if !still { withAnimation(.easeInOut(duration: 1.6).repeatForever(autoreverses: true)) { out = true } } }
      .accessibilityHidden(true).allowsHitTesting(false)
  }
}

/// Settings, Devices: who has talked to this Mac lately.
struct SeenDevicesList: View {
  @Environment(Desk.self) private var d
  @State private var seen: SeenDevices?
  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      ForEach(seen?.devices ?? []) { device in
        HStack {
          Image(systemName: device.kind == "watch" ? "applewatch" : device.kind == "windows" ? "pc" : "iphone")
          Text(device.name)
          Spacer()
          Text(device.line(now: seen?.now ?? 0)).foregroundStyle(Theme.dim)
        }.accessibilityElement(children: .combine)
      }
    }
    .task {
      if d.demo {
        let now = Date().timeIntervalSince1970 * 1000
        seen = SeenDevices(now: now, devices: [.init(kind: "iphone", first: now - 9e6, last: now), .init(kind: "watch", first: now - 9e6, last: now - 7.2e6)])
        return
      }
      while !Task.isCancelled {
        if let next = try? await d.client?.seenDevices() { seen = next }
        try? await Task.sleep(for: .seconds(5))
      }
    }
  }
}
