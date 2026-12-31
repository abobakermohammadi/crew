import Foundation
import SwiftUI

struct SkillEntry: Decodable, Identifiable, Equatable {
  let id, name, summary: String
  let addedByCrew, removable: Bool
  let path: String?
}

struct SkillToolGroup: Decodable, Identifiable, Equatable {
  let id, name, folder: String
  let exists: Bool
  var skills: [SkillEntry]
}

struct CatalogSkill: Decodable, Identifiable, Equatable {
  let id, name, title, summary, author, license, repository, commit: String
  let fileCount: Int
  var installedTools, crewTools: [String]
}

struct SkillLinkItem: Decodable, Identifiable, Equatable {
  let id, name, summary, author, repository, url: String
}

struct SkillsPageData: Decodable, Equatable {
  var tools: [SkillToolGroup]
  var catalog: [CatalogSkill]
  let links: [SkillLinkItem]
}

struct SkillFilePreview: Decodable, Identifiable, Equatable {
  var id: String { path }
  let path, sha256, text: String
  let size: Int
  let script: Bool
}

struct SkillDestination: Decodable, Identifiable, Equatable {
  let id, name, folder, target: String
  let exists: Bool
}

struct SkillPreview: Decodable, Identifiable, Equatable {
  let id, name, title, summary, author, license, repository, commit: String
  let files: [SkillFilePreview]
  let destinations: [SkillDestination]
}

enum SkillsLogic {
  static func matches(_ query: String, _ parts: String?...) -> Bool {
    let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
    if q.isEmpty { return true }
    return parts.compactMap { $0 }.joined(separator: " ").localizedCaseInsensitiveContains(q)
  }

  static func defaultSelection(for destinations: [SkillDestination]) -> Set<String> {
    Set(destinations.filter { !$0.exists }.map(\.id))
  }

  static func shownFiles(for preview: SkillPreview) -> [[String: String]] {
    preview.files.map { ["path": $0.path, "sha256": $0.sha256] }
  }
}

enum SkillsDemo {
  static func initial() -> SkillsPageData {
    let catalog: [CatalogSkill] = [
      ("test-driven-development", "Test-driven development", "Write a failing test before writing the code that makes it pass.", "Jesse Vincent", "MIT", "obra/superpowers", "522986dabe61efd8bee711a6ffe30df679cf6195"),
      ("writing-plans", "Writing plans", "Turn a goal into small, step-by-step tasks before editing files.", "Jesse Vincent", "MIT", "obra/superpowers", "522986dabe61efd8bee711a6ffe30df679cf6195"),
      ("verification-before-completion", "Verify before finishing", "Run the real checks and read their output before saying work is done.", "Jesse Vincent", "MIT", "obra/superpowers", "522986dabe61efd8bee711a6ffe30df679cf6195"),
      ("requesting-code-review", "Code review checklist", "Check your own changes for bugs and missing tests before sharing them.", "Jesse Vincent", "MIT", "obra/superpowers", "522986dabe61efd8bee711a6ffe30df679cf6195"),
      ("frontend-design", "Frontend design", "Design web pages with clear layout and type instead of generic templates.", "Anthropic", "Apache-2.0", "anthropics/skills", "719bc4d770751e89b8937629f83a2f87bcdef070"),
      ("brand-guidelines", "Brand guidelines", "Keep colours, fonts and visual style consistent across pages and documents.", "Anthropic", "Apache-2.0", "anthropics/skills", "719bc4d770751e89b8937629f83a2f87bcdef070"),
      ("internal-comms", "Team updates", "Draft short status updates, newsletters and clear team answers.", "Anthropic", "Apache-2.0", "anthropics/skills", "719bc4d770751e89b8937629f83a2f87bcdef070"),
      ("security-threat-model", "Safety check for apps", "List what could go wrong in a system and how each risk is blocked.", "OpenAI", "Apache-2.0", "openai/skills", "49f948faa9258a0c61caceaf225e179651397431"),
      ("define-goal", "Define a clear goal", "Turn a rough idea into a clear target before starting work.", "OpenAI", "Apache-2.0", "openai/skills", "49f948faa9258a0c61caceaf225e179651397431"),
      ("agent-browser", "Browser control", "Let an agent open web pages, click buttons and check how they look.", "Vercel Labs", "Apache-2.0", "vercel-labs/agent-browser", "e8d8cd2531f4b945c2d442b23cdadad7f80d3b80"),
    ].map { id, title, summary, author, license, repo, commit in
      CatalogSkill(
        id: id, name: id, title: title, summary: summary, author: author, license: license,
        repository: repo, commit: commit, fileCount: 1,
        installedTools: id == "writing-plans" ? ["claude", "codex"] : [],
        crewTools: id == "writing-plans" ? ["claude", "codex"] : [])
    }

    let tools = [
      SkillToolGroup(id: "claude", name: "Claude", folder: "~/.claude/skills", exists: true, skills: [
        SkillEntry(id: "writing-plans", name: "writing-plans", summary: "Turn a goal into small, step-by-step tasks before editing files.", addedByCrew: true, removable: true, path: "~/.claude/skills/writing-plans"),
        SkillEntry(id: "fieldnotes-style", name: "fieldnotes-style", summary: "Keep story headings short and plain.", addedByCrew: false, removable: false, path: "~/.claude/skills/fieldnotes-style"),
      ]),
      SkillToolGroup(id: "codex", name: "Codex", folder: "~/.codex/skills", exists: true, skills: [
        SkillEntry(id: "writing-plans", name: "writing-plans", summary: "Turn a goal into small, step-by-step tasks before editing files.", addedByCrew: true, removable: true, path: "~/.codex/skills/writing-plans"),
      ]),
      SkillToolGroup(id: "opencode", name: "OpenCode", folder: "~/.agents/skills", exists: true, skills: []),
      SkillToolGroup(id: "antigravity", name: "Antigravity", folder: "~/.gemini/skills", exists: false, skills: []),
    ]

    let links = [
      ("docx", "Word documents (docx)", "Create and edit Word documents — open on GitHub."),
      ("pdf", "PDF files (pdf)", "Read, fill and create PDF files — open on GitHub."),
      ("pptx", "Slide decks (pptx)", "Build and edit PowerPoint presentations — open on GitHub."),
      ("xlsx", "Spreadsheets (xlsx)", "Read, clean and build spreadsheets — open on GitHub."),
    ].map { id, name, summary in
      SkillLinkItem(
        id: id, name: name, summary: summary, author: "Anthropic", repository: "anthropics/skills",
        url: "https://github.com/anthropics/skills/tree/719bc4d770751e89b8937629f83a2f87bcdef070/skills/\(id)")
    }
    return SkillsPageData(tools: tools, catalog: catalog, links: links)
  }

  static func preview(for item: CatalogSkill, in data: SkillsPageData) -> SkillPreview {
    let text = """
    ---
    name: \(item.name)
    description: \(item.summary)
    ---

    # \(item.title)

    \(item.summary)

    1. Check the goal first.
    2. Work in small steps.
    3. Verify before finishing.
    """
    return SkillPreview(
      id: item.id, name: item.name, title: item.title, summary: item.summary,
      author: item.author, license: item.license, repository: item.repository, commit: item.commit,
      files: [SkillFilePreview(path: "SKILL.md", sha256: "demo-\(item.id)", text: text, size: text.utf8.count, script: false)],
      destinations: data.tools.map { t in
        SkillDestination(id: t.id, name: t.name, folder: t.folder, target: "\(t.folder)/\(item.name)", exists: t.skills.contains { $0.name == item.name })
      })
  }
}

struct SkillsPage: View {
  @Environment(Desk.self) private var desk
  @State private var page: SkillsPageData?
  @State private var query = ""
  @State private var previewing: SkillPreview?
  @State private var removing: (tool: SkillToolGroup, skill: SkillEntry)?
  @State private var busy = false
  @State private var loadingPreviewId: String?
  @State private var error = ""

  private struct ShownFile: Encodable { let path, sha256: String }
  private struct ActionBody: Encodable {
    let action: String
    let id: String
    var tool: String?
    var tools: [String]?
    var shown: [ShownFile]?
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      HStack(spacing: 8) {
        Image(systemName: "magnifyingglass").foregroundStyle(Theme.dim)
        TextField("Filter skills", text: $query).textFieldStyle(.plain)
      }
      .padding(.horizontal, 10)
      .frame(height: Look.s(33))
      .background(Theme.paper.opacity(0.06), in: RoundedRectangle(cornerRadius: 8))

      if !error.isEmpty {
        HStack {
          Text(verbatim: error).foregroundStyle(.orange)
          Spacer()
          Button("Retry") { Task { await load() } }.chip()
        }
      }

      if let page {
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 0) {
            sectionHeader("On this computer")
            ForEach(page.tools) { tool in
              let skills = tool.skills.filter { SkillsLogic.matches(query, $0.name, $0.summary, tool.name) }
              if query.trimmingCharacters(in: .whitespaces).isEmpty || !skills.isEmpty {
                toolSection(tool, skills: skills)
              }
            }

            let catalog = page.catalog.filter { SkillsLogic.matches(query, $0.name, $0.title, $0.summary, $0.author, $0.repository) }
            sectionHeader("Good skills to add")
            if catalog.isEmpty {
              Text("No catalog skills match your filter.").foregroundStyle(Theme.dim).padding(.vertical, 8)
            } else {
              ForEach(catalog) { item in catalogRow(item, tools: page.tools) }
            }

            let links = page.links.filter { SkillsLogic.matches(query, $0.name, $0.summary, $0.author) }
            if !links.isEmpty {
              sectionHeader("More from Anthropic (links only)")
              Text("Crew opens these on GitHub and does not download them.")
                .font(.ui(size: 12)).foregroundStyle(Theme.dim).padding(.bottom, 6)
              ForEach(links) { link in
                HStack(spacing: 12) {
                  VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: link.name).fontWeight(.medium).lineLimit(1)
                    Text(verbatim: link.summary).foregroundStyle(Theme.dim).lineLimit(2)
                  }
                  Spacer(minLength: 8)
                  if let url = URL(string: link.url) {
                    Button("Open on GitHub") { NSWorkspace.shared.open(url) }.chip()
                  }
                }
                .padding(.vertical, 10)
                Divider()
              }
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .disabled(busy)
        }
        .scrollIndicators(.never)
      } else if error.isEmpty {
        ProgressView().controlSize(.small)
      }
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 24).padding(.top, 18).font(.ui(size: 13)).buttonStyle(.plain)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .task { await load() }
    .sheet(item: $previewing) { preview in
      SkillPreviewSheet(preview: preview, busy: busy) { chosenTools in
        Task { await addSkill(preview, tools: chosenTools) }
      }
    }
    .confirmationDialog(
      "Remove \(removing?.skill.name ?? "skill") from \(removing?.tool.name ?? "tool")?",
      isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } })
    ) {
      if let target = removing {
        Button("Remove", role: .destructive) { Task { await removeSkill(target.skill, from: target.tool) } }
      }
    } message: {
      Text("Only removes this skill if nothing inside it was changed after Crew added it.")
    }
  }

  private func sectionHeader(_ title: String) -> some View {
    Text(title).font(.ui(size: 14, weight: .semibold)).padding(.top, 16).padding(.bottom, 6).accessibilityAddTraits(.isHeader)
  }

  private func toolSection(_ tool: SkillToolGroup, skills: [SkillEntry]) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack {
        Text(verbatim: tool.name).fontWeight(.semibold)
        Spacer()
        Text(verbatim: tool.folder).font(.ui(size: 12)).foregroundStyle(Theme.dim).lineLimit(1)
      }
      .padding(.top, 10)

      if skills.isEmpty {
        Text("No skills in this tool yet.").font(.ui(size: 12)).foregroundStyle(Theme.dim).padding(.bottom, 6)
      } else {
        ForEach(skills) { skill in
          HStack(spacing: 12) {
            Image(systemName: "book.closed")
              .frame(width: Look.s(30), height: Look.s(30))
              .background(Theme.paper.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
              .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
              Text(verbatim: skill.name).fontWeight(.medium).lineLimit(1)
              if !skill.summary.isEmpty {
                Text(verbatim: skill.summary).foregroundStyle(Theme.dim).lineLimit(2)
              }
              if skill.addedByCrew {
                Text("Added by Crew").font(.ui(size: 11)).foregroundStyle(Theme.dim)
              }
            }
            Spacer(minLength: 8)
            if skill.removable {
              Button("Remove") { removing = (tool, skill) }.chip()
            }
          }
          .padding(.vertical, 8)
          Divider()
        }
      }
    }
  }

  private func catalogRow(_ item: CatalogSkill, tools: [SkillToolGroup]) -> some View {
    let allInstalled = !tools.isEmpty && item.installedTools.count >= tools.count
    let installedNames = tools.filter { item.installedTools.contains($0.id) }.map(\.name)
    return VStack(spacing: 0) {
      HStack(spacing: 12) {
        VStack(alignment: .leading, spacing: 3) {
          Text(verbatim: item.title).fontWeight(.medium).lineLimit(1)
          Text(verbatim: item.summary).foregroundStyle(Theme.dim).lineLimit(2)
          Text(verbatim: "\(item.author) · \(item.license) · \(item.repository)")
            .font(.ui(size: 12)).foregroundStyle(Theme.dim).lineLimit(1)
          if !installedNames.isEmpty {
            Text(verbatim: "In \(installedNames.joined(separator: ", "))")
              .font(.ui(size: 11)).foregroundStyle(Theme.dim)
          }
        }
        Spacer(minLength: 8)
        if allInstalled {
          Text("Added everywhere").font(.ui(size: 12)).foregroundStyle(Theme.dim)
        } else {
          Button(loadingPreviewId == item.id ? "Loading…" : "Add") { Task { await openPreview(item) } }
            .chip()
            .disabled(loadingPreviewId != nil || busy)
        }
      }
      .padding(.vertical, 10)
      Divider()
    }
  }

  private var localClient: GatewayClient? {
    guard !desk.demo, let client = desk.client,
          client.pairing.urls.count == 1, client.pairing.urls.first?.host() == "127.0.0.1"
    else { return nil }
    return client
  }

  private func load() async {
    if desk.demo {
      if page == nil { page = SkillsDemo.initial() }
      error = ""
      return
    }
    guard let client = localClient else {
      error = "Manage skills in Crew on this Mac."
      return
    }
    do {
      page = try await client.get("v1/skills")
      error = ""
    } catch {
      self.error = error.localizedDescription
    }
  }

  private func openPreview(_ item: CatalogSkill) async {
    loadingPreviewId = item.id
    defer { loadingPreviewId = nil }
    if desk.demo, let data = page {
      previewing = SkillsDemo.preview(for: item, in: data)
      return
    }
    guard let client = localClient else { return }
    do {
      previewing = try await client.get("v1/skills/preview", query: [URLQueryItem(name: "id", value: item.id)])
      error = ""
    } catch {
      self.error = error.localizedDescription
    }
  }

  private func addSkill(_ preview: SkillPreview, tools: [String]) async {
    guard !tools.isEmpty else { return }
    busy = true
    defer { busy = false }
    if desk.demo, var current = page {
      for tid in tools {
        if let idx = current.tools.firstIndex(where: { $0.id == tid }),
           !current.tools[idx].skills.contains(where: { $0.name == preview.name }) {
          current.tools[idx].skills.append(
            SkillEntry(id: preview.id, name: preview.name, summary: preview.summary, addedByCrew: true, removable: true, path: "\(current.tools[idx].folder)/\(preview.name)"))
        }
      }
      if let cidx = current.catalog.firstIndex(where: { $0.id == preview.id }) {
        current.catalog[cidx].installedTools = current.tools.filter { $0.skills.contains { $0.name == preview.name } }.map(\.id)
      }
      page = current
      previewing = nil
      return
    }
    guard let client = localClient else { return }
    do {
      let body = ActionBody(
        action: "add",
        id: preview.id,
        tools: tools,
        shown: preview.files.map { ShownFile(path: $0.path, sha256: $0.sha256) })
      page = try await client.post("v1/skills", json: body)
      previewing = nil
      error = ""
    } catch {
      self.error = error.localizedDescription
      previewing = nil
    }
  }

  private func removeSkill(_ skill: SkillEntry, from tool: SkillToolGroup) async {
    busy = true
    defer { busy = false }
    if desk.demo, var current = page {
      if let idx = current.tools.firstIndex(where: { $0.id == tool.id }) {
        current.tools[idx].skills.removeAll { $0.name == skill.name }
      }
      if let cidx = current.catalog.firstIndex(where: { $0.name == skill.name }) {
        current.catalog[cidx].installedTools = current.tools.filter { $0.skills.contains { $0.name == skill.name } }.map(\.id)
      }
      page = current
      return
    }
    guard let client = localClient else { return }
    do {
      page = try await client.post("v1/skills", json: ActionBody(action: "remove", id: skill.id, tool: tool.id))
      error = ""
    } catch {
      self.error = error.localizedDescription
    }
  }
}

private struct SkillPreviewSheet: View {
  let preview: SkillPreview
  let busy: Bool
  let confirm: ([String]) -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var chosen: Set<String>

  init(preview: SkillPreview, busy: Bool, confirm: @escaping ([String]) -> Void) {
    self.preview = preview
    self.busy = busy
    self.confirm = confirm
    _chosen = State(initialValue: SkillsLogic.defaultSelection(for: preview.destinations))
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      Text(verbatim: "Add \(preview.title)").font(.headline)
      Text(verbatim: preview.summary).foregroundStyle(Theme.dim).fixedSize(horizontal: false, vertical: true)
      Text(verbatim: "\(preview.author) · \(preview.license) · \(preview.repository) (\(preview.commit.prefix(7)))")
        .font(.ui(size: 12)).foregroundStyle(Theme.dim)

      ScrollView {
        VStack(alignment: .leading, spacing: 12) {
          Text("Where it goes").font(.ui(size: 13, weight: .semibold))
          ForEach(preview.destinations) { dest in
            HStack(spacing: 10) {
              Toggle(dest.name, isOn: Binding(
                get: { chosen.contains(dest.id) },
                set: { on in if on { chosen.insert(dest.id) } else { chosen.remove(dest.id) } }
              ))
              .disabled(dest.exists)
              Spacer()
              Text(verbatim: dest.target).font(.ui(size: 12)).foregroundStyle(Theme.dim).lineLimit(1)
              if dest.exists {
                Text("Already there").font(.ui(size: 11)).foregroundStyle(Theme.dim)
              }
            }
          }

          Text("Full text of this skill").font(.ui(size: 13, weight: .semibold)).padding(.top, 4)
          ForEach(preview.files) { file in
            VStack(alignment: .leading, spacing: 6) {
              HStack {
                Text(verbatim: file.path).fontWeight(.medium)
                if file.script { Text("Script").font(.ui(size: 11)).foregroundStyle(.orange) }
                Spacer()
                Text("\(file.size) B").font(.ui(size: 11)).foregroundStyle(Theme.dim)
              }
              Text(verbatim: file.text)
                .font(.system(size: 12, design: .monospaced))
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(10)
                .card(10)
            }
          }
        }
      }

      HStack {
        Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
        Spacer()
        Button(busy ? "Adding…" : "Add skill") {
          let ordered = preview.destinations.map(\.id).filter { chosen.contains($0) }
          confirm(ordered)
        }
        .disabled(busy || chosen.isEmpty)
        .chip()
      }
    }
    .padding(24)
    .frame(width: 620, height: 560)
    .buttonStyle(.plain)
  }
}
