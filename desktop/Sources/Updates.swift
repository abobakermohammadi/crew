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

struct ToolUpdateItem: Decodable, Equatable, Sendable, Identifiable {
  var id: String
  var name: String
  var version: String?
  var newest: String?
  var available: Bool
  var status: String
}
struct ToolUpdateStatus: Decodable, Equatable, Sendable { var tools: [ToolUpdateItem]; var updates: [ToolUpdateItem] }
struct ToolUpdateResponse: Decodable, Sendable { var ok: Bool; var status: String?; var running: Int?; var message: String?; var version: String?; var command: String? }
private struct ToolUpdateCancelResponse: Decodable { var ok: Bool }
private struct ToolUpdateAsk: Encodable {
  var what: String
  var tool: String? = nil
  var wait: Bool? = nil
  enum CodingKeys: String, CodingKey { case what = "do", tool, wait }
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
  func toolUpdates() async throws -> ToolUpdateStatus { try await get("v1/tool-updates", timeout: 20) }
  func checkToolUpdates() async throws -> ToolUpdateStatus { try await post("v1/tool-updates", json: ToolUpdateAsk(what: "check"), timeout: 45) }
  func applyToolUpdate(_ id: String, wait: Bool = false) async throws -> ToolUpdateResponse {
    try await post("v1/tool-updates", json: ToolUpdateAsk(what: "apply", tool: id, wait: wait ? true : nil), timeout: 180)
  }
  func cancelToolUpdate(_ id: String) async throws {
    let _: ToolUpdateCancelResponse = try await post("v1/tool-updates", json: ToolUpdateAsk(what: "cancel", tool: id))
  }
  func laterToolUpdate(_ id: String) async throws {
    let _: ToolUpdateCancelResponse = try await post("v1/tool-updates", json: ToolUpdateAsk(what: "later", tool: id))
  }
}

/// A small owner-only popup shown when a newer signed GitHub release is available.
struct UpdateLine: View {
  @Environment(Desk.self) private var d
  let status: UpdateStatus?
  var tools: [ToolUpdateItem] = []

  var body: some View {
    VStack(alignment: .leading, spacing: 9) {
      if let status {
        Text("Crew \(status.available?.version ?? "") is here").font(.ui(size: 13, weight: .semibold))
        let changes = Array((status.available?.changes ?? []).filter { !$0.isEmpty }.prefix(3))
        if !changes.isEmpty { Text(changes.joined(separator: " · ")).font(.ui(size: 12)).foregroundStyle(Theme.dim).fixedSize(horizontal: false, vertical: true) }
        HStack { Spacer(); Button("Update") { Task { await d.openUpdate() } }.font(.ui(size: 12, weight: .semibold)); Button("Later") { Task { await d.dismissUpdate() } }.font(.ui(size: 12)).foregroundStyle(Theme.dim) }
      }
      ForEach(tools) { tool in
        HStack(alignment: .top) {
          Text("\(tool.name) \(tool.newest ?? "") is here. You have \(tool.version ?? "a version not known").")
            .font(.ui(size: 12)).foregroundStyle(Theme.dim).fixedSize(horizontal: false, vertical: true)
          Spacer(minLength: 4)
          Button("Update") {
            Task {
              let message = await d.updateTool(tool.id)
              if !message.isEmpty { d.error = message }
            }
          }.font(.ui(size: 12, weight: .semibold))
          Button("Later") { Task { try? await d.client?.laterToolUpdate(tool.id); await d.loadToolUpdates() } }.font(.ui(size: 12)).foregroundStyle(Theme.dim)
        }
      }
    }
    .padding(14).frame(width: 330, alignment: .leading).background(Theme.raised, in: RoundedRectangle(cornerRadius: 14))
    .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Theme.paper.opacity(0.12)))
    .shadow(color: .black.opacity(0.35), radius: 18, y: 7)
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
  func loadToolUpdates() async {
    guard !demo, LocalCrew.available, let client else { return }
    if let next = try? await client.toolUpdates() { toolUpdateStatus = next }
  }

  func checkAllUpdates() async -> String {
    let crew = await checkUpdateNow()
    guard !demo, LocalCrew.available, let client else { return crew }
    do { toolUpdateStatus = try await client.checkToolUpdates(); return crew }
    catch { return error.localizedDescription }
  }

  func updateTool(_ id: String, wait: Bool = false) async -> String {
    guard !demo, LocalCrew.available, let client else { return "Open Crew on this Mac to update a tool." }
    do {
      let result = try await client.applyToolUpdate(id, wait: wait)
      if result.status == "busy", !wait {
        ask(result.message ?? "This tool is working. Update when it is done?") {
          self.toolUpdateWaiting = id
          Task {
            let message = await self.updateTool(id, wait: true)
            self.toolUpdateWaiting = nil
            if !message.isEmpty { self.error = message }
          }
        }
        return ""
      }
      if !result.ok { toolManualCommand = result.command }
      toolUpdateStatus = try await client.toolUpdates()
      if result.ok { toolModelRefresh += 1 }
      return result.message ?? "Update finished."
    } catch { return error.localizedDescription }
  }

  func cancelWaitingToolUpdate() async {
    guard let id = toolUpdateWaiting, let client else { return }
    try? await client.cancelToolUpdate(id)
    toolUpdateWaiting = nil
  }

  func loadUpdate() async {
    guard !demo, LocalCrew.available, let client else { return }
    if let next = try? await client.updateStatus() { updateStatus = next }
    await loadToolUpdates()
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
