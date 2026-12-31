// Connectors and plugins, the same list and routes as the Mac's page (desktop/Sources/PluginsPage.swift).
// The sign-in always happens in the Mac's own browser; no key is typed or kept on the iPhone.
import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

private struct GuideStep: Decodable, Identifiable {
    var id: String { text + (url ?? "") }
    var text: String
    var button, url, copy, copyLabel: String?
}
private struct Guide: Decodable {
    var kind, time, placeholder: String?
    var steps: [GuideStep]
}

private struct Plugin: Decodable, Identifiable {
    var id, name: String
    var summary, url, source, error, keyUrl, keyHint: String?
    var agents: [String]?
    var linked, failed, waiting, needsKey, oneClick, cancelled, timedOut: Bool?
    var guide: Guide?
    var skill: Bool { url == nil }
    var status: String {
        if waiting == true { return "Waiting for sign-in on your Mac…" }
        if let error { return error }
        if timedOut == true { return "Timed out." }
        if cancelled == true { return "Cancelled." }
        if needsKey == true && linked != true { return keyHint ?? "Enter its key on your Mac, in Settings." }
        if oneClick == false && linked != true { return keyHint ?? summary ?? "Needs setup on your Mac." }
        if failed == true { return "Sign-in expired" }
        if linked == true { return "Connected" }
        return source == nil ? "Suggested by an agent" : (summary ?? "Not connected")
    }
}
private struct Elsewhere: Decodable, Identifiable {
    var id, name, from: String
    var url, state, keyUrl, keyHint, source: String?
    var oneClick: Bool?
    var guide: Guide?
}
private struct Plugins: Decodable {
    var plugins, skills: [Plugin]
    var agents: [String]
    var agy: Bool?
}
private struct FoundList: Decodable {
    var found: [Elsewhere]
    var refreshing: Bool?
}
private struct PluginChange: Encodable {
    var action: String
    var id = ""
    var agent: String? = nil, name: String? = nil, url: String? = nil, key: String? = nil
    var on: Bool? = nil
}

struct CleanPlugins: View {
    var model = AppModel.shared
    @Environment(\.scenePhase) private var scenePhase
    @State private var page: Plugins?
    @State private var found: [Elsewhere] = []
    @State private var foundError: String?
    @State private var error: String?
    @State private var said: String?
    @State private var busy = false
    @State private var removing: Plugin?
    @State private var entering: Plugin?
    @State private var adding = false
    @State private var newName = ""
    @State private var newAddress = ""

    var body: some View {
        List {
            if let error {
                Section {
                    CleanError(text: error)
                    Button("Try again") { Task { await load() } }.disabled(busy)
                }
            }
            if let said { Section { Text(said).foregroundStyle(Clean.dim) } }
            if let page {
                let topFound = matchedFound(page)
                let topNames = Set(topFound.map { $0.name.lowercased() })
                elsewhere(topFound, page: page)
                Section("Connectors") {
                    let visible = page.plugins.filter { $0.linked == true || $0.waiting == true || $0.error != nil || $0.cancelled == true || $0.timedOut == true || !topNames.contains($0.name.lowercased()) }
                    ForEach(visible) { row($0, page) }
                    if visible.isEmpty { Text("None yet.").foregroundStyle(Clean.dim) }
                    Button("Add by address", systemImage: "plus") { adding = true }.disabled(busy)
                }
                if !page.skills.isEmpty {
                    Section("Skills") {
                        ForEach(page.skills) { skill in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(skill.name)
                                if let summary = skill.summary { Text(summary).font(Dial.text(.footnote)).foregroundStyle(Clean.dim).lineLimit(3) }
                            }
                        }
                    }
                }
            } else if error == nil {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Asking your Mac…").foregroundStyle(Clean.dim)
                }
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) { CleanBanner().padding(.horizontal, 20) }
        .font(Dial.text(.callout))
        .refreshable { await load(); await loadFound() }
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await load()
            await loadFound()
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(page?.plugins.contains { $0.waiting == true } == true ? 2 : 10))
                if !Task.isCancelled && !busy { await load() }
            }
        }
        .confirmationDialog("Remove \(removing?.name ?? "it")? The saved connection is removed for every agent on your Mac.",
                            isPresented: Binding { removing != nil } set: { if !$0 { removing = nil } },
                            titleVisibility: .visible, presenting: removing) { item in
            Button("Remove", role: .destructive) { change(PluginChange(action: "disconnect", id: item.id)) }
        }
        .sheet(item: $entering) { item in
            let live = page?.plugins.first(where: { $0.id == item.id }) ?? item
            GuideSheet(item: live, busy: busy) { value in
                Task {
                    busy = true
                    error = nil
                    defer { busy = false }
                    await send(PluginChange(action: "connect", id: item.id, key: value))
                    let updated = page?.plugins.first(where: { $0.id == item.id })
                    if updated?.waiting == true {
                        said = "Finish signing in to \(item.name) on your Mac. Its browser just opened."
                        entering = nil
                    } else if updated?.linked == true {
                        entering = nil
                    }
                }
            }
        }
        .alert("Add by address", isPresented: $adding) {
            TextField("Name", text: $newName)
            TextField("https://…", text: $newAddress).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
            Button("Cancel", role: .cancel) {}
            Button("Add and sign in") {
                let address = newAddress.trimmingCharacters(in: .whitespacesAndNewlines)
                let typed = newName.trimmingCharacters(in: .whitespacesAndNewlines)
                let name = typed.isEmpty ? URL(string: address)?.host() ?? "Connector" : typed
                guard address.hasPrefix("https://") else { error = "The address has to start with https://"; return }
                said = "Finish signing in on your Mac. Its browser just opened."
                change(PluginChange(action: "add", name: name, url: address))
                newName = ""; newAddress = ""
            }
        } message: {
            Text("The address of the service's MCP server. Only add one you trust: your agents can use its tools.")
        }
    }

    private func row(_ item: Plugin, _ page: Plugins) -> some View {
        let without = page.agents.filter { !(item.agents ?? []).contains($0) && ($0 != "Antigravity" || page.agy == true) }
        let warn = item.failed == true || item.error != nil || item.cancelled == true || item.timedOut == true
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                Mark(name: item.name)
                VStack(alignment: .leading, spacing: 2) {
                    Text(item.name).font(Dial.text(.callout).weight(.semibold))
                    Text(item.status).font(Dial.text(.footnote)).foregroundStyle(warn ? Dial.red : Clean.dim).lineLimit(2)
                }
                Spacer(minLength: 4)
                if item.linked == true {
                    Menu {
                        Button("Reconnect") { connect(item) }
                        Button("Remove…", role: .destructive) { removing = item }
                    } label: { Image(systemName: "ellipsis").cleanTarget() }
                    .accessibilityLabel("Manage \(item.name)")
                }
            }
            if item.source == nil && item.linked != true, let url = item.url { Text(verbatim: url).font(Dial.text(.footnote)).foregroundStyle(Clean.dim).textSelection(.enabled) }
            if item.waiting == true {
                Button("Cancel") { said = nil; change(PluginChange(action: "cancel", id: item.id)) }.buttonStyle(CleanButtonStyle())
            } else if item.oneClick == false && item.keyUrl == nil && item.guide == nil && item.linked != true {
                if let source = item.source, let url = URL(string: source) {
                    Link("Setup guide", destination: url).buttonStyle(CleanButtonStyle())
                }
            } else if item.linked != true || item.failed == true || item.error != nil || item.cancelled == true || item.timedOut == true {
                let label = item.cancelled == true || item.timedOut == true || item.error != nil ? "Try again" : item.linked == true ? "Reconnect" : "Connect"
                Button(label) { connect(item) }.buttonStyle(CleanButtonStyle(primary: true))
            } else if !without.isEmpty {
                Button("Use with all agents") { useEverywhere(item, without) }.buttonStyle(CleanButtonStyle())
            } else {
                Text("On for all agents").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
            }
        }
        .padding(.vertical, 4)
        .buttonStyle(.borderless)
        .disabled(busy)
    }

    private func matchedFound(_ page: Plugins) -> [Elsewhere] {
        found.filter { f in !page.plugins.contains { $0.linked == true && ($0.name.caseInsensitiveCompare(f.name) == .orderedSame || $0.url == f.url) } }
    }

    @ViewBuilder private func elsewhere(_ rows: [Elsewhere], page: Plugins) -> some View {
        if !rows.isEmpty || foundError != nil {
            let claudeOnly = rows.allSatisfy { $0.from == "Claude" }
            Section(claudeOnly ? "Connected in Claude" : "Already on your Mac") {
                if let foundError {
                    CleanError(text: foundError)
                    Button("Try again") { Task { await loadFound() } }
                }
                ForEach(rows) { f in
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 12) {
                            Mark(name: f.name)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(f.name).font(Dial.text(.callout).weight(.semibold))
                                let stateText = (f.state == nil || f.state == "" || f.state == "Connected")
                                    ? (f.from == "Claude" ? "Connected in Claude · Claude agents use it" : "Connected in \(f.from)")
                                    : "\(f.from) · \(f.state!)"
                                Text(stateText).font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                            }
                        }
                        let match = page.plugins.first { $0.name.caseInsensitiveCompare(f.name) == .orderedSame || (f.url != nil && $0.url == f.url) }
                        if f.oneClick == false && f.keyUrl == nil && f.guide == nil && match?.guide == nil {
                            if let source = f.source, let url = URL(string: source) {
                                Link("Setup guide", destination: url).buttonStyle(CleanButtonStyle())
                            }
                        } else if f.url?.hasPrefix("https://") == true {
                            Button("Use with all agents") {
                                if f.oneClick == false && (f.keyUrl != nil || f.guide != nil || match?.guide != nil), let match {
                                    connect(match)
                                } else {
                                    said = "Finish signing in to \(f.name) on your Mac. Its browser just opened."
                                    change(PluginChange(action: "everywhere", id: f.id))
                                }
                            }
                            .buttonStyle(CleanButtonStyle(primary: true))
                            .disabled(busy)
                        }
                    }
                    .padding(.vertical, 4)
                }
            }
        }
    }

    private func hasGoogleSibling(_ item: Plugin) -> Bool {
        guard item.guide?.kind == "googleOAuth" else { return false }
        let ids = ["gmail", "drive", "calendar"]
        return page?.plugins.contains { $0.id != item.id && ids.contains($0.id) && $0.linked == true && $0.failed != true } == true
    }

    private func connect(_ item: Plugin) {
        if (item.needsKey == true || item.guide != nil) && !hasGoogleSibling(item) {
            entering = item
            return
        }
        said = "Finish signing in to \(item.name) on your Mac. Its browser just opened."
        change(PluginChange(action: "connect", id: item.id))
    }

    private func useEverywhere(_ item: Plugin, _ agents: [String]) {
        busy = true
        error = nil
        Task {
            defer { busy = false }
            for agent in agents {
                await send(PluginChange(action: "agent", id: item.id, agent: agent, on: true))
                if error != nil { return }
            }
        }
    }

    private func change(_ change: PluginChange) {
        busy = true
        error = nil
        Task {
            defer { busy = false }
            await send(change)
        }
    }

    private func send(_ change: PluginChange) async {
        #if DEBUG
        if model.demo { return }
        #endif
        do {
            guard let client = CrewStore.shared.client else { throw CrewError(message: "Not paired with your Mac.") }
            page = try await client.post("v1/plugins", json: change, timeout: 45)
        } catch {
            said = nil
            self.error = error.localizedDescription
        }
    }

    private func load() async {
        #if DEBUG
        if model.demo { page = Self.example; return }
        #endif
        do {
            guard let client = CrewStore.shared.client else { throw CrewError(message: "Not paired with your Mac.") }
            page = try await client.get("v1/plugins")
            if page?.plugins.contains(where: { $0.waiting == true }) != true { said = nil }
            error = nil
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func loadFound() async {
        #if DEBUG
        if model.demo { found = [Elsewhere(id: "f1", name: "Figma", from: "Claude", url: "https://mcp.figma.com/mcp", state: "Connected", oneClick: true)]; return }
        #endif
        do {
            guard let client = CrewStore.shared.client else { return }
            let list: FoundList = try await client.get("v1/plugins/found")
            found = list.found
            foundError = nil
            if list.refreshing == true {
                try? await Task.sleep(for: .seconds(2))
                if !Task.isCancelled, let fresh: FoundList = try? await client.get("v1/plugins/found") {
                    found = fresh.found
                }
            }
        } catch is CancellationError {
        } catch {
            foundError = error.localizedDescription
        }
    }

    #if DEBUG
    private static let example = Plugins(plugins: [
        Plugin(id: "github", name: "GitHub", url: "https://api.githubcopilot.com/mcp/", source: "catalog", agents: ["Claude", "Codex"], linked: true),
        Plugin(id: "notion", name: "Notion", url: "https://mcp.notion.com/mcp", source: "catalog", agents: ["Claude", "Codex"], linked: true, failed: true),
        Plugin(id: "linear", name: "Linear", url: "https://mcp.linear.app/mcp", source: "catalog"),
    ], skills: [Plugin(id: "s1", name: "Release notes", summary: "Writes them from the commits.")], agents: ["Claude", "Codex"])
    #endif
}

private struct GuideSheet: View {
    let item: Plugin
    let busy: Bool
    let save: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var key = ""
    @State private var copiedStep = -1

    var body: some View {
        NavigationStack {
            List {
                if let guide = item.guide {
                    if let time = guide.time {
                        Section { Text(time).font(Dial.text(.footnote)).foregroundStyle(Clean.dim) }
                    }
                    Section("Steps") {
                        ForEach(Array(guide.steps.prefix(3).enumerated()), id: \.offset) { index, step in
                            VStack(alignment: .leading, spacing: 8) {
                                Text("\(index + 1). \(step.text)").font(Dial.text(.callout))
                                HStack(spacing: 10) {
                                    if let copy = step.copy {
                                        Button(copiedStep == index ? "Copied" : (step.copyLabel ?? "Copy")) {
                                            #if canImport(UIKit)
                                            UIPasteboard.general.string = copy
                                            #endif
                                            copiedStep = index
                                        }.buttonStyle(CleanButtonStyle())
                                    }
                                    if let rawUrl = step.url, let url = URL(string: rawUrl) {
                                        Link(step.button ?? "Open page", destination: url).buttonStyle(CleanButtonStyle())
                                    }
                                }
                            }.padding(.vertical, 4)
                        }
                    }
                } else {
                    Section {
                        Text(item.keyHint ?? "Make a key on \(item.name), then paste it below.").foregroundStyle(Clean.dim)
                        if let keyUrl = item.keyUrl, let url = URL(string: keyUrl) {
                            Link("Get key on \(item.name)", destination: url).buttonStyle(CleanButtonStyle())
                        }
                    }
                }
                Section {
                    SecureField(item.guide?.placeholder ?? "Paste key", text: $key)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    if let problem = item.error {
                        CleanError(text: problem)
                    }
                    Button(busy ? "Checking…" : "Connect") {
                        let value = key
                        key = ""
                        save(value)
                    }
                    .buttonStyle(CleanButtonStyle(primary: true))
                    .disabled(busy || key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                } footer: {
                    Text("Checked by your Mac and kept in your Mac’s Keychain, never stored on iPhone.")
                }
            }
            .navigationTitle("Connect \(item.name)")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { key = ""; dismiss() }
                }
            }
        }
    }
}

/// The service's mark in its official colours on a light or dark tile, or its first letter.
private struct Mark: View {
    var name: String
    var body: some View {
        let style = ServiceMarks.style(name)
        let letter = String(name.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "claude.ai ", with: "", options: .caseInsensitive)
            .prefix(1)).uppercased()
        Group {
            if let data = style?.path {
                ServiceMark(data: data)
                    .fill(style?.color ?? .primary)
                    .frame(width: 18, height: 18)
            } else {
                Text(letter.isEmpty ? "?" : letter)
                    .fontWeight(.semibold)
                    .foregroundStyle(style?.color ?? Color.white.opacity(0.9))
            }
        }
        .frame(width: 34, height: 34)
        .background(style?.tile ?? Color(red: 0.16, green: 0.16, blue: 0.18), in: RoundedRectangle(cornerRadius: 9))
        .overlay(RoundedRectangle(cornerRadius: 9).stroke(style?.border ?? Color.white.opacity(0.10), lineWidth: 1))
        .accessibilityHidden(true)
    }
}
