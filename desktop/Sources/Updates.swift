// Updates from published GitHub Releases of github.com/abobakermohammadi/crew.
// On Mac (built from source), "Update" shows a prompt for the person's agent; no silent building.
import AppKit
import SwiftUI

struct AvailableUpdate: Decodable, Equatable, Sendable {
  var version: String
  var tag: String
  var changes: [String]
  var line: String
  var dismissed: Bool
  var prompt: String? = nil
}

struct UpdateStatus: Decodable, Equatable, Sendable {
  var currentVersion: String
  var platform: String
  var status: String
  var checkedAt: Double
  var available: AvailableUpdate? = nil
  var showLine: Bool
  var line: String
  var error: String
  var message: String
  var mode: String
}

struct UpdateApplyResponse: Decodable, Sendable {
  var ok: Bool
  var mode: String? = nil
  var status: String? = nil
  var version: String? = nil
  var tag: String? = nil
  var prompt: String? = nil
  var message: String? = nil
  var running: Int? = nil
}

private struct UpdateAsk: Encodable {
  var what: String
  var wait: Bool? = nil
  enum CodingKeys: String, CodingKey {
    case what = "do", wait
  }
}

extension GatewayClient {
  func updateStatus() async throws -> UpdateStatus {
    try await get("v1/update")
  }
  func checkUpdate() async throws -> UpdateStatus {
    try await post("v1/update", json: UpdateAsk(what: "check"), timeout: 35)
  }
  func laterUpdate() async throws -> UpdateStatus {
    try await post("v1/update", json: UpdateAsk(what: "later"))
  }
  func applyUpdate(wait: Bool = false) async throws -> UpdateApplyResponse {
    try await post("v1/update", json: UpdateAsk(what: "apply", wait: wait ? true : nil), timeout: 180)
  }
}

/// One quiet line shown when a newer signed GitHub release is available.
struct UpdateLine: View {
  @Environment(Desk.self) private var d
  let status: UpdateStatus

  var body: some View {
    HStack(spacing: 10) {
      Text(summaryText)
        .font(.ui(size: 12))
        .foregroundStyle(Theme.dim)
        .lineLimit(1)
        .truncationMode(.tail)
      Spacer(minLength: 8)
      Button("Update") { Task { await d.openUpdate() } }
        .font(.ui(size: 12, weight: .semibold))
        .foregroundStyle(Theme.paper)
      Button("Later") { Task { await d.dismissUpdate() } }
        .font(.ui(size: 12))
        .foregroundStyle(Theme.dim)
    }
    .padding(.horizontal, 16)
    .frame(height: 30)
    .background(Theme.raised.opacity(0.6))
    .overlay(alignment: .bottom) {
      Rectangle().fill(Theme.paper.opacity(0.08)).frame(height: 1)
    }
  }

  private var summaryText: String {
    let changes = status.available?.changes.filter { !$0.isEmpty }.prefix(3).joined(separator: ", ") ?? ""
    if changes.isEmpty { return "New version: A newer version of Crew is ready." }
    return "New version: \(changes)."
  }
}

/// Mac flow: shows the prompt for the person's agent. Never builds or swaps silently.
struct UpdatePromptSheet: View {
  @Environment(Desk.self) private var d
  let prompt: String
  @State private var copied = false

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      Text("Update Crew").font(.ui(size: 18, weight: .semibold))
      Text("Give this prompt to your agent. It gets the release source, verifies it, builds with desktop/build.sh, and swaps in place with desktop/swap.sh. Your chats, accounts and settings are not touched.")
        .foregroundStyle(Theme.dim)
        .fixedSize(horizontal: false, vertical: true)
      Text(prompt)
        .font(.ui(size: 12, design: .monospaced))
        .textSelection(.enabled)
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.paper.opacity(0.06), in: RoundedRectangle(cornerRadius: 8))
      HStack {
        Spacer()
        Button("Close") { d.updatePrompt = nil }.keyboardShortcut(.cancelAction)
        Button(copied ? "Copied" : "Copy prompt") {
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(prompt, forType: .string)
          copied = true
        }
      }
    }
    .font(.ui(size: 13))
    .padding(22)
    .frame(width: 500)
    .background(Theme.raised)
  }
}

extension Desk {
  func loadUpdate() async {
    guard !demo, LocalCrew.available, let client else { return }
    if let next = try? await client.updateStatus() { updateStatus = next }
  }

  func checkUpdateNow() async -> String {
    guard !demo, LocalCrew.available, let client else { return "" }
    do {
      let next = try await client.checkUpdate()
      updateStatus = next
      if let avail = next.available { return avail.line }
      return next.message.isEmpty ? "You have the latest version." : next.message
    } catch {
      return error.localizedDescription
    }
  }

  func dismissUpdate() async {
    guard !demo, LocalCrew.available, let client else { return }
    if let next = try? await client.laterUpdate() { updateStatus = next }
  }

  func openUpdate() async {
    guard !demo, LocalCrew.available, let client else { return }
    do {
      let answer = try await client.applyUpdate()
      if let prompt = answer.prompt, !prompt.isEmpty {
        updatePrompt = prompt
      } else if let msg = answer.message, !msg.isEmpty {
        error = msg
      }
    } catch {
      self.error = error.localizedDescription
    }
  }
}
