import SwiftUI

/// The Settings window supplies Desk and the available space. This target can
/// build independently of the shared client extension used on other devices.
struct PluginsPage: View {
  @Environment(Desk.self) private var desk
  @State private var page: Page?
  @State private var query = ""
  @State private var filter = "All"
  @State private var entering: Item?
  @State private var removing: Item?
  @State private var preview = false
  @State private var busy = false
  @State private var error = ""
  @State private var adding = false
  @State private var found = [Found]()

  private struct GuideStep: Decodable, Identifiable {
    var id: String { text + (url ?? "") }
    var text: String
    var button, url, copy, copyLabel: String?
  }
  private struct Guide: Decodable {
    var kind, time, placeholder: String?
    var codexOAuth: Bool?
    var steps: [GuideStep]
  }

  /// What another agent already has: its name and address, nothing else.
  private struct Found: Decodable, Identifiable {
    var id, name, from: String
    var url, state, keyUrl, keyHint, source: String?
    var oneClick: Bool?
    var guide: Guide?
  }
  private struct Founds: Decodable {
    let found: [Found]
    let refreshing: Bool?
  }

  private struct Item: Decodable, Identifiable {
    var id, name: String
    var summary, url, source, error, keyUrl, keyHint: String?
    var agents, projects, rooms, chats: [String]?
    var linked, failed, waiting, needsKey, oneClick, cancelled, timedOut: Bool?
    var guide: Guide?
    var skill: Bool { url == nil }
    var needsAttention: Bool {
      !skill && (failed == true || waiting == true || cancelled == true || timedOut == true || error != nil || suggested)
    }
    var available: Bool { !skill && linked != true && !needsAttention }
    var suggested: Bool { !skill && source == nil && linked != true }
  }
  private struct Request: Decodable, Identifiable {
    let id, title, detail: String
    let always: Bool
  }
  private struct Grant: Decodable { let id, tool: String }
  private struct Page: Decodable {
    let plugins, skills: [Item]
    let agents: [String]
    let approvals: [Request]
    let grants: [Grant]
    let agy, agyOccupied: Bool
    let agyFile, agyChange: String
  }
  private struct Change: Encodable {
    var action: String
    var id = ""
    var agent, project, room, chat, key, confirm: String?
    var on: Bool?
  }
  private var project: CrewProject? {
    desk.projects.first { $0.id == desk.newProject } ?? desk.projects.max { ($0.at ?? 0) < ($1.at ?? 0) }
  }
  private func pinned(_ item: Item) -> Bool {
    guard let project else { return false }
    return item.projects?.contains(project.id) == true
  }
  private func matches(_ item: Item) -> Bool {
    query.isEmpty || [item.name, item.summary ?? "", item.url ?? ""].joined(separator: " ").localizedCaseInsensitiveContains(query)
  }

  var body: some View {
    VStack(spacing: 14) {
      HStack(spacing: 6) {
        HStack(spacing: 8) {
          Image(systemName: "magnifyingglass").foregroundStyle(Theme.dim)
          TextField("Filter your plugins", text: $query).textFieldStyle(.plain)
        }.padding(.horizontal, 10).frame(height: Look.s(33)).background(Theme.paper.opacity(0.06), in: RoundedRectangle(cornerRadius: 8))
        Button("Add a connector") { adding = true }
          .padding(.horizontal, 10).frame(height: Look.s(31)).background(Theme.paper.opacity(0.13), in: RoundedRectangle(cornerRadius: 8))
          .popover(isPresented: $adding, arrowEdge: .bottom) {
            AddConnector(known: (page?.plugins ?? []).filter { $0.source != nil && $0.linked != true && ($0.oneClick != false || $0.keyUrl != nil || $0.guide != nil) }.map { AddConnector.Known(id: $0.id, name: $0.name) },
              connect: { id in
                adding = false
                if let item = page?.plugins.first(where: { $0.id == id }) { startConnect(item) }
                else { change(Change(action: "connect", id: id)) }
              },
              ask: { app in adding = false; desk.askForConnector(app) })
          }
        ForEach(["All", "Connectors", "Skills"], id: \.self) { choice in
          Button(choice) { filter = choice }
            .padding(.horizontal, 10).frame(height: Look.s(31))
            .background(Theme.paper.opacity(filter == choice ? 0.11 : 0), in: RoundedRectangle(cornerRadius: 8))
            .accessibilityAddTraits(filter == choice ? .isSelected : [])
        }
      }
      if !error.isEmpty {
        HStack { Text(error); Spacer(); Button("Retry") { Task { await load() } } }.foregroundStyle(Theme.dim)
      }
      if let page {
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 0) {
            let connectors = filter == "Skills" ? [] : page.plugins.filter(matches)
            let skills = filter == "Connectors" ? [] : page.skills.filter(matches)
            let topFound = filter == "Skills" ? [] : matchedFound(page.plugins)
            let topIds = Set(topFound.map { $0.name.lowercased() })
            ForEach(page.approvals) { request in approval(request) }
            elsewhere(topFound)
            section("Needs attention", connectors.filter(\.needsAttention))
            section("In this project", connectors.filter { $0.linked == true && !$0.needsAttention && pinned($0) })
            section("Connected", connectors.filter { $0.linked == true && !$0.needsAttention && !pinned($0) } + skills)
            section("Available", connectors.filter { $0.available && !topIds.contains($0.name.lowercased()) })
            if connectors.isEmpty && skills.isEmpty && topFound.isEmpty {
              Text(query.isEmpty ? "No skills found on this Mac." : "No matches").foregroundStyle(Theme.dim).padding(.vertical)
            }
            if filter != "Skills" {
              Button(page.agy ? "Review Antigravity settings" : "Use with Antigravity…") { preview = true }.padding(.vertical, 16)
            }
          }.frame(maxWidth: .infinity, alignment: .leading).disabled(busy || desk.demo)
        }
      } else if error.isEmpty { ProgressView().controlSize(.small) }
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 24).padding(.top, 18).font(.ui(size: 13)).buttonStyle(.plain)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .task {
      if Connectors.asking { Connectors.asking = false; adding = true }
      await load()
      await loadFound()
      while !Task.isCancelled && !desk.demo {
        try? await Task.sleep(for: .seconds(page?.plugins.contains { $0.waiting == true } == true ? 2 : 8))
        if !Task.isCancelled && !busy && entering == nil && !preview { await load() }
      }
    }
    .sheet(item: $entering) { item in
      let live = page?.plugins.first(where: { $0.id == item.id }) ?? item
      KeyEntry(item: live, checking: busy, codexRender: live.guide?.codexOAuth == true ? {
        Task {
          await load(Change(action: "codexRender"))
          if error.isEmpty {
            entering = nil
            await loadFound()
          }
        }
      } : nil) { value in
        Task {
          await load(Change(action: "connect", id: item.id, key: value))
          let updated = page?.plugins.first(where: { $0.id == item.id })
          if updated?.linked == true || updated?.waiting == true { entering = nil }
        }
      }
    }
    .sheet(isPresented: $preview) { if let page { settings(page) } }
    .confirmationDialog("Disconnect \(removing?.name ?? "plugin")?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), presenting: removing) { item in
      Button("Disconnect", role: .destructive) { change(Change(action: "disconnect", id: item.id)) }
    } message: { _ in Text("Remove the saved connection for every agent on this Mac.") }
  }

  @ViewBuilder private func section(_ title: String, _ items: [Item]) -> some View {
    if !items.isEmpty {
      HStack {
        Text(title).font(.ui(size: 14, weight: .semibold)).accessibilityAddTraits(.isHeader)
        Spacer()
        if title == "In this project" { Text(project?.name ?? "").foregroundStyle(Theme.dim) }
      }.padding(.top, 14).padding(.bottom, 6)
      ForEach(items) { item in
        HStack(spacing: 13) {
          Group {
            if item.skill { Image(systemName: "book.closed").frame(width: Look.s(34), height: Look.s(34)).background(Theme.paper.opacity(0.08), in: RoundedRectangle(cornerRadius: 9)) }
            else { ServiceIcon(name: item.name) }
          }
          VStack(alignment: .leading, spacing: 3) {
            Text(verbatim: item.name).fontWeight(.medium)
            Text(verbatim: subtitle(item))
              .foregroundStyle(isWarning(item) ? .orange : Theme.dim)
              .lineLimit(2)
            if item.source == nil, let url = item.url {
              Text(verbatim: url).foregroundStyle(Theme.dim).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            }
          }.font(.ui(size: 13))
          Spacer(minLength: 4)
          actionButton(item)
          if item.suggested { Button("Dismiss") { change(Change(action: "dismiss", id: item.id)) } }
          if item.linked == true { menu(item) }
        }.padding(.vertical, 12).help(item.summary ?? item.name)
        Divider()
      }
    }
  }

  private func isWarning(_ item: Item) -> Bool {
    item.failed == true || item.error != nil || item.timedOut == true || item.cancelled == true
  }

  private func subtitle(_ item: Item) -> String {
    if item.waiting == true { return "Waiting for sign-in in browser…" }
    if let problem = item.error { return problem }
    if item.timedOut == true { return "Timed out. Try again." }
    if item.cancelled == true { return "Cancelled." }
    if item.failed == true { return "Sign-in expired." }
    if item.linked == true {
      let names = (item.agents ?? []).filter { item.skill || $0 != "Antigravity" || page?.agy == true }
      return "Connected · " + (names.isEmpty ? "No agents selected" : names.joined(separator: ", "))
    }
    if item.skill {
      let names = item.agents ?? []
      return names.isEmpty ? (item.summary ?? "") : "For " + names.joined(separator: ", ")
    }
    if item.oneClick == false, let hint = item.keyHint { return hint }
    return item.summary ?? (item.suggested ? "Suggested by an agent" : "")
  }

  @ViewBuilder private func actionButton(_ item: Item) -> some View {
    if item.waiting == true {
      Button("Cancel") { change(Change(action: "cancel", id: item.id)) }
        .padding(.horizontal, 12).frame(height: Look.s(29)).background(Theme.paper.opacity(0.13), in: RoundedRectangle(cornerRadius: 8))
    } else if item.linked != true || item.failed == true || item.error != nil || item.cancelled == true || item.timedOut == true {
      if item.oneClick == false && item.keyUrl == nil && item.guide == nil, let source = item.source, let url = URL(string: source) {
        Button("Setup guide") { NSWorkspace.shared.open(url) }
          .padding(.horizontal, 12).frame(height: Look.s(29)).background(Theme.paper.opacity(0.13), in: RoundedRectangle(cornerRadius: 8))
      } else {
        let label = item.cancelled == true || item.timedOut == true || item.error != nil ? "Try again" : item.linked == true ? "Reconnect" : "Connect"
        Button(label) { startConnect(item) }
          .padding(.horizontal, 12).frame(height: Look.s(29)).background(Theme.paper.opacity(0.13), in: RoundedRectangle(cornerRadius: 8))
      }
    }
  }

  private func matchedFound(_ mine: [Item]) -> [Found] {
    found.filter { f in
      (query.isEmpty || (f.name + " " + f.from).localizedCaseInsensitiveContains(query)) &&
        !mine.contains { $0.linked == true && ($0.name.caseInsensitiveCompare(f.name) == .orderedSame || $0.url == f.url) }
    }
  }

  private func hasGoogleSibling(_ item: Item) -> Bool {
    guard item.guide?.kind == "googleOAuth" else { return false }
    let ids = ["gmail", "drive", "calendar"]
    return page?.plugins.contains { $0.id != item.id && ids.contains($0.id) && $0.linked == true && $0.failed != true } == true
  }

  private func startConnect(_ item: Item) {
    if (item.needsKey == true || item.guide != nil) && !hasGoogleSibling(item) {
      entering = item
    } else {
      change(Change(action: "connect", id: item.id))
    }
  }

  @ViewBuilder private func elsewhere(_ rows: [Found]) -> some View {
    if !rows.isEmpty {
      let claudeOnly = rows.allSatisfy { $0.from == "Claude" }
      Text(claudeOnly ? "Connected in Claude" : "Already on this Mac")
        .font(.ui(size: 14, weight: .semibold)).padding(.top, 14).padding(.bottom, 6).accessibilityAddTraits(.isHeader)
      ForEach(rows) { f in
        HStack(spacing: 13) {
          ServiceIcon(name: f.name)
          VStack(alignment: .leading, spacing: 3) {
            Text(verbatim: f.name).fontWeight(.medium)
            let stateText = (f.state == nil || f.state == "" || f.state == "Connected")
              ? (f.from == "Claude" ? "Connected in Claude · Claude agents use it" : "Connected in \(f.from)")
              : "\(f.from) · \(f.state!)"
            Text(verbatim: stateText).foregroundStyle(Theme.dim)
          }
          Spacer(minLength: 4)
          let match = page?.plugins.first { $0.name.caseInsensitiveCompare(f.name) == .orderedSame || (f.url != nil && $0.url == f.url) }
          if f.oneClick == false && f.keyUrl == nil && f.guide == nil && match?.guide == nil {
            if let source = f.source, let url = URL(string: source) {
              Button("Setup guide") { NSWorkspace.shared.open(url) }
                .padding(.horizontal, 12).frame(height: Look.s(29)).background(Theme.paper.opacity(0.13), in: RoundedRectangle(cornerRadius: 8))
            }
          } else if f.url?.hasPrefix("https://") == true {
            Button("Use with all agents") {
              if f.oneClick == false && (f.keyUrl != nil || f.guide != nil || match?.guide != nil), let match {
                startConnect(match)
              } else {
                change(Change(action: "everywhere", id: f.id))
              }
            }
            .padding(.horizontal, 12).frame(height: Look.s(29)).background(Theme.paper.opacity(0.13), in: RoundedRectangle(cornerRadius: 8))
          }
        }.padding(.vertical, 12)
        Divider()
      }
    }
  }

  private func loadFound() async {
    guard !desk.demo, desk.sameMac, let client = desk.client else { return }
    let answer: Founds? = try? await client.get("v1/plugins/found")
    if let answer {
      found = answer.found
      if answer.refreshing == true {
        try? await Task.sleep(for: .seconds(2))
        if !Task.isCancelled, let fresh: Founds = try? await client.get("v1/plugins/found") { found = fresh.found }
      }
    }
  }

  private func menu(_ item: Item) -> some View {
    Menu {
      if let project {
        Button(pinned(item) ? "Remove from \(project.name)" : "Use in \(project.name)") {
          change(Change(action: "project", id: item.id, project: project.id, on: !pinned(item)))
        }
      }
      if let chat = desk.selected?.id {
        let enabled = item.chats?.contains(chat) == true
        Button(enabled ? "Remove from this chat" : "Use in this chat") {
          change(Change(action: "chat", id: item.id, chat: chat, on: !enabled))
        }
      }
      Section("Agents") {
        ForEach(page?.agents ?? [], id: \.self) { agent in
          Toggle(agent, isOn: Binding(get: { item.agents?.contains(agent) == true }, set: {
            change(Change(action: "agent", id: item.id, agent: agent, on: $0))
          })).disabled(agent == "Antigravity" && page?.agy != true)
        }
      }
      if !RoomsModel.shared.live.isEmpty {
        Section("Allow write requests in") {
          ForEach(RoomsModel.shared.live) { room in
            Toggle(room.title, isOn: Binding(get: { item.rooms?.contains(room.id) == true }, set: {
              change(Change(action: "room", id: item.id, room: room.id, on: $0))
            }))
          }
        }
      }
      if page?.grants.contains(where: { $0.id == item.id }) == true {
        Button("Ask every time again") { change(Change(action: "forget", id: item.id)) }
      }
      Button("Reconnect") { startConnect(item) }
      Button("Disconnect…", role: .destructive) { removing = item }
    } label: { Image(systemName: "ellipsis").frame(width: 26, height: 26) }
      .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().accessibilityLabel("Manage \(item.name)")
  }

  private func approval(_ request: Request) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      Text(verbatim: request.title).fontWeight(.semibold)
      Text(verbatim: request.detail).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
      HStack(spacing: 20) {
        Button("Deny") { answer(request.id, false) }
        Button("Allow once") { answer(request.id, true) }
        if request.always { Button("Always allow this tool") { change(Change(action: "always", id: request.id)) } }
      }
    }.padding(14).card(12)
  }

  private func settings(_ p: Page) -> some View {
    VStack(alignment: .leading, spacing: 14) {
      Text(p.agy ? "Remove this file?" : "Create this file?").font(.headline)
      Text(verbatim: p.agyFile)
      ScrollView { Text(verbatim: p.agyChange).font(.system(.body, design: .monospaced)).textSelection(.enabled) }
      Text(p.agyOccupied ? "There’s already a settings file here. Crew leaves it unchanged." : "This applies to all Antigravity sessions on this Mac.")
      HStack {
        Button("Cancel") { preview = false }.keyboardShortcut(.cancelAction)
        Spacer()
        Button(p.agy ? "Remove" : "Create") {
          preview = false
          change(Change(action: "antigravity", confirm: p.agyChange, on: !p.agy))
        }.disabled(p.agyOccupied)
      }
    }.padding(24).frame(width: 490, height: 400)
  }

  private struct KeyEntry: View {
    let item: Item
    let checking: Bool
    let codexRender: (() -> Void)?
    let save: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var key = ""
    @State private var copiedStep = -1

    var body: some View {
      VStack(alignment: .leading, spacing: 14) {
        HStack(spacing: 10) {
          ServiceIcon(name: item.name)
          Text("Connect \(item.name)").font(.headline)
        }
        if let guide = item.guide {
          if let time = guide.time {
            Text(verbatim: time).foregroundStyle(Theme.dim)
          }
          ForEach(Array(guide.steps.prefix(3).enumerated()), id: \.offset) { index, step in
            VStack(alignment: .leading, spacing: 6) {
              Text(verbatim: "\(index + 1). \(step.text)").fixedSize(horizontal: false, vertical: true)
              HStack(spacing: 8) {
                if let copy = step.copy {
                  Button(copiedStep == index ? "Copied" : (step.copyLabel ?? "Copy")) {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(copy, forType: .string)
                    copiedStep = index
                  }.padding(.horizontal, 12).frame(height: Look.s(29)).background(Theme.paper.opacity(0.13), in: RoundedRectangle(cornerRadius: 8))
                }
                if let rawUrl = step.url, let url = URL(string: rawUrl) {
                  Button(step.button ?? "Open page") { NSWorkspace.shared.open(url) }
                    .padding(.horizontal, 12).frame(height: Look.s(29)).background(Theme.paper.opacity(0.13), in: RoundedRectangle(cornerRadius: 8))
                }
              }
            }
          }
          if guide.codexOAuth == true, let codexRender {
            HStack(spacing: 8) {
              Text("Or for Codex only:").foregroundStyle(Theme.dim)
              Button("Sign in with Codex") { codexRender() }
                .padding(.horizontal, 10).frame(height: Look.s(27)).background(Theme.paper.opacity(0.10), in: RoundedRectangle(cornerRadius: 8))
                .disabled(checking)
            }
          }
        } else {
          Text(item.keyHint ?? "Make a key on \(item.name), then paste it here. Crew keeps it in Keychain.")
            .foregroundStyle(Theme.dim)
          if let keyUrl = item.keyUrl, let url = URL(string: keyUrl) {
            Button("Get key on \(item.name)") { NSWorkspace.shared.open(url) }
              .padding(.horizontal, 12).frame(height: Look.s(29)).background(Theme.paper.opacity(0.13), in: RoundedRectangle(cornerRadius: 8))
          }
        }
        SecureField(item.guide?.placeholder ?? "Paste key", text: $key)
        if let problem = item.error {
          Text(verbatim: problem).foregroundStyle(.orange).fixedSize(horizontal: false, vertical: true)
        }
        HStack {
          Button("Cancel") { key = ""; dismiss() }.keyboardShortcut(.cancelAction)
          Spacer()
          Button(checking ? "Checking…" : "Connect") { save(key) }
            .disabled(checking || key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
      }.padding(24).frame(width: 460)
    }
  }

  private func change(_ change: Change) { Task { await load(change) } }
  private func answer(_ id: String, _ allow: Bool) {
    Task {
      do { try await desk.client?.answer(approval: id, allow: allow, answers: nil); await load() }
      catch { self.error = error.localizedDescription }
    }
  }
  private func load(_ change: Change? = nil) async {
    guard !busy else { return }
    guard !desk.demo, let client = desk.client, client.pairing.urls.count == 1,
          client.pairing.urls.first?.host == "127.0.0.1" else {
      error = "Connect to Crew on this Mac to manage plugins."
      return
    }
    busy = true
    defer { busy = false }
    do {
      if let change { page = try await client.post("v1/plugins", json: change) }
      else { page = try await client.get("v1/plugins") }
      error = ""
    } catch { self.error = error.localizedDescription }
  }
}
