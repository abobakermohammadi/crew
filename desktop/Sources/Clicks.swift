// Two clicks: "Make the Android app" (an agent builds it from the kit) and "Share to my GitHub" (private,
// the owner's own `gh` sign-in). The server does both; nothing is pushed without the Share button.
import AppKit
import SwiftUI

struct AndroidStatus: Decodable, Equatable, Sendable {
  var state: String
  var step: Int? = nil, of: Int? = nil
  var name: String? = nil, agent: String? = nil
  var started: Bool? = nil
  var progress: Double { of.map { $0 > 0 ? min(1, Double(step ?? 0) / Double($0)) : 0 } ?? 0 }
  var line: String {
    state == "done" ? "Done" : (of ?? 0) > 0 ? "Building, step \(min((step ?? 0) + 1, of ?? 1)) of \(of ?? 1)" : "Building…"
  }
}

struct ShareLook: Decodable, Sendable {
  var account: String, name: String, branch: String
  var exists: Bool
  var files: Int, uncommitted: Int
  var url: String? = nil
}
struct ShareDone: Decodable, Sendable { var url: String }
struct ApkState: Decodable, Sendable { var state: String; var folder: String? = nil }

struct ShareTarget: Identifiable, Equatable {
  var project: String? = nil
  var android = false
  var id: String { android ? "android" : project ?? "" }
}

struct SendCrewLook: Decodable, Sendable {
  var account: String, kind: String, name: String, branch: String, fork: String, target: String
  var files: Int, replaced: Int, uncommitted: Int
  var title: String, note: String, plain: String
}
struct SendCrewDone: Decodable, Sendable {
  var url: String, branch: String, fork: String, target: String
}
struct FromOthersPull: Decodable, Identifiable, Sendable {
  var number: Int, title: String, author: String
  var files: [String], fileCount: Int, url: String
  var id: Int { number }
}
struct FromOthersResponse: Decodable, Sendable {
  var owner: Bool
  var repo: String? = nil
  var pulls: [FromOthersPull]
  var message: String? = nil
}

struct SendCrewTarget: Identifiable, Equatable {
  var project: String? = nil
  var android = false
  var id: String { android ? "android" : project ?? "" }
}

private struct ShareAsk: Encodable { var what: String; var project: String?; var android: Bool?; var name: String?
  var title: String? = nil; var note: String? = nil
  enum CodingKeys: String, CodingKey { case what = "do", project, android, name, title, note } }
private struct AndroidAsk: Encodable { var what = "start"; var harness: String; var model, effort: String?
  enum CodingKeys: String, CodingKey { case what = "do", harness, model, effort } }

extension GatewayClient {
  func android() async throws -> AndroidStatus { try await get("v1/android") }
  func startAndroid(_ pick: Pick) async throws -> AndroidStatus {
    try await post("v1/android", json: AndroidAsk(harness: pick.harness, model: pick.model, effort: pick.effort), timeout: 180)
  }
  func share<T: Decodable>(_ what: String, _ target: ShareTarget, name: String? = nil, timeout: Double = 60) async throws -> T {
    try await post("v1/share", json: ShareAsk(what: what, project: target.project, android: target.android ? true : nil, name: name), timeout: timeout)
  }
  func sendCrew<T: Decodable>(_ what: String, _ target: SendCrewTarget, name: String? = nil, title: String? = nil, note: String? = nil, timeout: Double = 180) async throws -> T {
    try await post("v1/share", json: ShareAsk(what: what, project: target.project, android: target.android ? true : nil, name: name, title: title, note: note), timeout: timeout)
  }
  func fromOthers(timeout: Double = 30) async throws -> FromOthersResponse {
    try await post("v1/share", json: ShareAsk(what: "fromOthers", project: nil, android: nil, name: nil), timeout: timeout)
  }
}

/// Settings, Devices: the Android card.
struct AndroidCard: View {
  @Environment(Desk.self) private var d
  @State private var status: AndroidStatus?
  @State private var making = false

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text("Android phone?").fontWeight(.semibold)
      if let status, status.state != "none", status.started != false {
        HStack {
          Text(status.line)
          Spacer()
          if let name = status.name { Text(name).foregroundStyle(Theme.dim).lineLimit(1) }
        }
        ProgressView(value: status.state == "done" ? 1 : status.progress).progressViewStyle(.linear).tint(Theme.orange).scaleEffect(y: 0.5)
        HStack(spacing: 8) {
          if let agent = status.agent {
            Button("Open the chat") { d.settings = nil; d.panel = nil; d.open(agent) }.buttonStyle(.plain).chip()
          }
          if status.state == "done" {
            Button("Share to my GitHub") { d.sharing = ShareTarget(android: true) }.buttonStyle(.plain).chip()
            Button("Send it to Crew") { d.sending = SendCrewTarget(android: true) }.buttonStyle(.plain).chip()
          }
        }
      } else {
        Text("An agent builds the same app for Android, in a folder of its own.").foregroundStyle(Theme.dim).fixedSize(horizontal: false, vertical: true)
        Button("Make the Android app") { making = true }.buttonStyle(.plain).chip()
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .sheet(isPresented: $making) { AndroidSheet { status = $0; making = false } close: { making = false }.environment(d) }
    .task {
      if d.demo {
        status = d.snapshot == "android-building" ? AndroidStatus(state: "building", step: 3, of: 9, name: "crew-android", agent: "0") : AndroidStatus(state: "none")
        return
      }
      while !Task.isCancelled {
        if let next = try? await d.client?.android() { status = next }
        try? await Task.sleep(for: .seconds(5))
      }
    }
  }
}

struct AndroidSheet: View {
  @Environment(Desk.self) private var d
  let made: (AndroidStatus) -> Void
  let close: () -> Void
  @State private var picker = PickerModel(project: "crew-android")
  @State private var trouble = ""
  @State private var working = false

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      Text("Make the Android app").font(.ui(size: 18, weight: .semibold))
      Text("Which agent and model builds it:").foregroundStyle(Theme.dim)
      if picker.loaded { ModelPopup(picker: picker) } else { ProgressView().controlSize(.small) }
      Text("A new folder, ~/Work/Active/crew-android (another name if that one is taken).")
      Text("It copies the kit there and starts one chat that builds the app.").foregroundStyle(Theme.dim)
      if !trouble.isEmpty { Text(trouble).foregroundStyle(Theme.orange).fixedSize(horizontal: false, vertical: true) }
      HStack {
        Spacer()
        Button("Cancel", action: close).keyboardShortcut(.cancelAction)
        Button(working ? "Starting…" : "Start") { Task { await start() } }.disabled(working || !picker.loaded || picker.harness == nil)
      }
    }.font(.ui(size: 13)).padding(22).frame(width: 420).background(Theme.raised)
      .task {
        if d.demo { picker.use(Desk.tools); return }
        do { if let c = d.client { picker.use(try await c.harnesses(place: "mac")) } } catch { trouble = error.localizedDescription }
      }
  }

  private func start() async {
    guard !d.demo, let client = d.client else { return }
    working = true
    defer { working = false }
    trouble = ""
    do { made(try await client.startAndroid(picker.pick)) } catch { trouble = error.localizedDescription }
  }
}

/// The one place a push comes from: a sheet that says what goes where, and a button.
struct ShareSheet: View {
  @Environment(Desk.self) private var d
  let target: ShareTarget
  @State private var look: ShareLook?
  @State private var name = ""
  @State private var done: ShareDone?
  @State private var apk: ApkState?
  @State private var trouble = ""
  @State private var working = false

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("Share to my GitHub").font(.ui(size: 18, weight: .semibold))
      if let done {
        Label("Shared", systemImage: "checkmark.circle.fill").foregroundStyle(Theme.green)
        if let url = URL(string: done.url) { Link(done.url, destination: url).lineLimit(1).truncationMode(.middle) }
        if target.android { build }
      } else if let look {
        LabeledContent("Account", value: look.account)
        if look.exists { LabeledContent("Repository", value: look.name) }
        else { LabeledContent("Repository") { TextField("Name", text: $name).textFieldStyle(.roundedBorder) } }
        LabeledContent("Who sees it", value: "Private")
        Text("\(look.files) \(look.files == 1 ? "file" : "files") from \(look.branch).")
        if look.uncommitted > 0 { Text("\(look.uncommitted) not committed yet, so not included.").foregroundStyle(Theme.orange) }
      } else if trouble.isEmpty {
        ProgressView().controlSize(.small)
      }
      if !trouble.isEmpty { Text(trouble).foregroundStyle(Theme.orange).fixedSize(horizontal: false, vertical: true).textSelection(.enabled) }
      HStack {
        Spacer()
        Button(done == nil ? "Cancel" : "Close") { d.sharing = nil }.keyboardShortcut(.cancelAction)
        if done == nil { Button(working ? "Sharing…" : "Share") { Task { await share() } }.disabled(working || look == nil || name.isEmpty) }
      }
    }.font(.ui(size: 13)).padding(22).frame(width: 440).background(Theme.raised)
      .task { await load() }
  }

  @ViewBuilder private var build: some View {
    switch apk?.state {
    case "green": Button(working ? "Downloading…" : "Download the app") { Task { await download() } }.disabled(working)
    case "building": HStack { ProgressView().controlSize(.small); Text("GitHub is building the app…") }
    case "failed": Text("The app build failed on GitHub. Ask the chat to fix it.").foregroundStyle(Theme.orange)
    default: Text("No app build yet.").foregroundStyle(Theme.dim)
    }
  }

  private func load() async {
    if d.demo {
      look = ShareLook(account: "octo-owner", name: "crew-android", branch: "main", exists: false, files: 42, uncommitted: 0)
      name = "crew-android"
      if d.snapshot == "share-done" { done = ShareDone(url: "https://github.com/octo-owner/crew-android"); apk = ApkState(state: "green") }
      return
    }
    guard let client = d.client else { trouble = "Not connected to Crew."; return }
    do {
      let found: ShareLook = try await client.share("look", target)
      look = found
      name = found.name
    } catch { trouble = error.localizedDescription }
  }

  private func share() async {
    guard !d.demo, let client = d.client else { return }
    working = true
    trouble = ""
    do { done = try await client.share("share", target, name: name, timeout: 400) } catch { trouble = error.localizedDescription }
    working = false
    // The APK is built on GitHub: look until it has an answer or the sheet closes.
    while done != nil && target.android && !Task.isCancelled && d.sharing == target {
      if let next: ApkState = try? await client.share("apk", target) { apk = next }
      if apk?.state == "green" || apk?.state == "failed" { return }
      try? await Task.sleep(for: .seconds(15))
    }
  }

  private func download() async {
    guard let client = d.client else { return }
    working = true
    defer { working = false }
    do {
      let got: ApkState = try await client.share("download", target, timeout: 700)
      if let folder = got.folder { NSWorkspace.shared.open(URL(fileURLWithPath: folder)) }
    } catch { trouble = error.localizedDescription }
  }
}

/// Public contribution flow: look shows plain words and runs secret/privacy checks before forking and opening a PR.
struct SendCrewSheet: View {
  @Environment(Desk.self) private var d
  let target: SendCrewTarget
  @State private var look: SendCrewLook?
  @State private var name = ""
  @State private var title = ""
  @State private var note = ""
  @State private var done: SendCrewDone?
  @State private var trouble = ""
  @State private var working = false

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("Send it to Crew").font(.ui(size: 18, weight: .semibold))
      if let done {
        Label("Sent", systemImage: "checkmark.circle.fill").foregroundStyle(Theme.green)
        if let url = URL(string: done.url), url.scheme == "https" {
          Link(done.url, destination: url).lineLimit(1).truncationMode(.middle)
        } else {
          Text(done.url).textSelection(.enabled)
        }
        Text("Branch \(done.branch) on \(done.fork)").foregroundStyle(Theme.dim)
      } else if let look {
        Text(look.plain).fixedSize(horizontal: false, vertical: true)
        LabeledContent("GitHub account", value: look.account)
        LabeledContent("Who sees it", value: "Public — everybody can see it")
        LabeledContent("Branch") {
          HStack(spacing: 4) {
            Text("\(look.kind)/").foregroundStyle(Theme.dim)
            TextField("name", text: $name).textFieldStyle(.roundedBorder)
          }
        }
        LabeledContent("Title") { TextField("Short title", text: $title).textFieldStyle(.roundedBorder) }
        Text("Note (what changed, which phone or computer, what does not work yet):").foregroundStyle(Theme.dim)
        TextEditor(text: $note).font(.ui(size: 12.5)).frame(height: 110).overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Theme.cardLine))
        if look.uncommitted > 0 { Text("\(look.uncommitted) not committed yet, so not included.").foregroundStyle(Theme.orange) }
      } else if trouble.isEmpty {
        ProgressView().controlSize(.small)
      }
      if !trouble.isEmpty { Text(trouble).foregroundStyle(Theme.orange).fixedSize(horizontal: false, vertical: true).textSelection(.enabled) }
      HStack {
        Spacer()
        Button(done == nil ? "Cancel" : "Close") { d.sending = nil }.keyboardShortcut(.cancelAction)
        if done == nil {
          if look == nil && !trouble.isEmpty {
            Button("Try again") { Task { await load() } }.disabled(working)
          } else {
            Button(working ? "Sending…" : "Send it to Crew") { Task { await send() } }
              .disabled(working || look == nil || name.trimmingCharacters(in: .whitespaces).isEmpty || title.trimmingCharacters(in: .whitespaces).isEmpty)
          }
        }
      }
    }.font(.ui(size: 13)).padding(22).frame(width: 480).background(Theme.raised)
      .task { await load() }
  }

  private func load() async {
    if d.demo {
      let sample = SendCrewLook(
        account: "octo-friend", kind: target.android ? "android" : "idea",
        name: target.android ? "my-android" : "my-idea",
        branch: target.android ? "android/my-android" : "idea/my-idea",
        fork: "octo-friend/crew", target: "https://github.com/abobakermohammadi/crew",
        files: 18, replaced: 0, uncommitted: 0,
        title: target.android ? "Android app: my-android" : "Idea: my-idea",
        note: "What changed:\n\nTried on (phone or computer):\n\nWhat does not work yet:\n",
        plain: "This will be public. Everybody can see it on GitHub in your fork (octo-friend/crew, branch android/my-android, 18 files) and in a pull request to https://github.com/abobakermohammadi/crew."
      )
      look = sample
      name = sample.name
      title = sample.title
      note = sample.note
      return
    }
    guard let client = d.client else { trouble = "Not connected to Crew."; return }
    working = true
    defer { working = false }
    trouble = ""
    do {
      let found: SendCrewLook = try await client.sendCrew("sendLook", target, name: name.isEmpty ? nil : name)
      look = found
      name = found.name
      title = found.title
      note = found.note
    } catch { trouble = error.localizedDescription }
  }

  private func send() async {
    guard !d.demo, let client = d.client else { return }
    working = true
    defer { working = false }
    trouble = ""
    do {
      done = try await client.sendCrew("send", target, name: name, title: title, note: note, timeout: 400)
    } catch {
      trouble = error.localizedDescription
    }
  }
}

/// Owner-only read-only list of open pull requests on GitHub. Never merges and never runs PR code.
struct FromOthersPage: View {
  @Environment(Desk.self) private var d
  @State private var response: FromOthersResponse?
  @State private var trouble = ""
  @State private var loading = false

  var body: some View {
    VStack(alignment: .leading, spacing: 18) {
      Text("From others").font(.ui(size: 22, weight: .semibold)).accessibilityAddTraits(.isHeader)
      Text("Open pull requests on GitHub (read only). Crew never merges or runs code from a pull request.")
        .foregroundStyle(Theme.dim).fixedSize(horizontal: false, vertical: true)
      if loading && response == nil {
        ProgressView().controlSize(.small)
      } else if !trouble.isEmpty {
        Text(trouble).foregroundStyle(Theme.orange).fixedSize(horizontal: false, vertical: true)
      } else if let response {
        if !response.owner {
          Text(response.message ?? "Sign in with the repository owner’s GitHub account to see open pull requests.")
            .foregroundStyle(Theme.dim).fixedSize(horizontal: false, vertical: true)
        } else if response.pulls.isEmpty {
          Text("No open pull requests right now.").foregroundStyle(Theme.dim)
        } else {
          ForEach(response.pulls) { pr in
            VStack(alignment: .leading, spacing: 6) {
              HStack(alignment: .firstTextBaseline) {
                Text("#\(pr.number) \(pr.title)").fontWeight(.semibold)
                Spacer(minLength: 8)
                Text(pr.author).foregroundStyle(Theme.dim)
              }
              Text("\(pr.fileCount) \(pr.fileCount == 1 ? "file" : "files")" + (pr.files.isEmpty ? "" : ": " + pr.files.prefix(5).joined(separator: ", ")))
                .font(.ui(size: 12)).foregroundStyle(Theme.dim).fixedSize(horizontal: false, vertical: true)
              if let url = URL(string: pr.url), url.scheme == "https", url.host == "github.com" {
                Button("Look at it") { NSWorkspace.shared.open(url) }.buttonStyle(.plain).chip()
              }
            }
            .padding(14).frame(maxWidth: .infinity, alignment: .leading).card(10)
          }
        }
      }
      Button("Refresh") { Task { await load() } }.buttonStyle(.plain).chip().disabled(loading)
    }
    .task { await load() }
  }

  private func load() async {
    if d.demo {
      response = FromOthersResponse(owner: true, repo: "octo-owner/crew", pulls: [])
      return
    }
    guard let client = d.client else { return }
    loading = true
    defer { loading = false }
    trouble = ""
    do {
      response = try await client.fromOthers()
    } catch { trouble = error.localizedDescription }
  }
}
