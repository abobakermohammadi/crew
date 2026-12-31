import SwiftUI

extension ToolLimit {
    /// Always these three, in this order. One without a reading stays unknown, never zero.
    static func three(_ limits: Limits?) -> [ToolLimit] {
        ["claude", "codex", "antigravity"].map { id in
            limits?.tools.first { $0.id == id } ?? ToolLimit(id: id, windows: [], state: "unknown", why: nil)
        }
    }
}

/// Every window of every tool.
struct LimitRows: View {
    var tool: ToolLimit
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Creature(kind: AgentKind(rawValue: tool.id) ?? .other, color: Dial.ink).frame(width: 18, height: 15)
                Text(tool.id.capitalized).font(Dial.text(.callout).weight(.medium)).accessibilityAddTraits(.isHeader)
            }
            if tool.known {
                ForEach(tool.windows, id: \.name) { window in
                    VStack(alignment: .leading, spacing: 5) {
                        HStack(alignment: .firstTextBaseline) {
                            Text(Self.title(window.name)).foregroundStyle(Clean.dim)
                            Spacer(minLength: 8)
                            Text(window.percent).monospacedDigit()
                        }
                        .font(Dial.text(.footnote))
                        TickBar(used: window.used, out: tool.state == "out")
                        if let back = window.back {
                            Text(back.prefix(1).uppercased() + back.dropFirst()).font(Dial.text(.caption)).foregroundStyle(Clean.dim)
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
            } else {
                Text(tool.why ?? "Unknown").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
            }
        }
    }
}

extension LimitRows {
    static func title(_ window: String) -> String {
        switch window {
        case "5h": "5 hours"
        case "week": "Week"
        default: window
        }
    }
}

/// Twenty ticks of five percent, the last one partly filled.
private struct TickBar: View {
    var used: Double
    var out: Bool
    var body: some View {
        let color: Color = out || used >= 100 ? Dial.red : Dial.ink.opacity(used >= 85 ? 1 : 0.8)
        Canvas { ctx, size in
            let gap = 2.0, width = (size.width - gap * 19) / 20
            for i in 0..<20 {
                let at = Double(i) * (width + gap), part = min(1, max(0, used / 5 - Double(i)))
                ctx.fill(Path(CGRect(x: at, y: 0, width: width, height: size.height)), with: .color(Dial.ink.opacity(0.1)))
                if part > 0 { ctx.fill(Path(CGRect(x: at, y: 0, width: width * part, height: size.height)), with: .color(color)) }
            }
        }
        .frame(height: 5)
        .accessibilityHidden(true)
    }
}

/// Pictures, ideas and links the agents shared.
struct CleanFeed: View {
    var reply: (String) -> Void
    var model = AppModel.shared
    @Environment(\.openURL) private var openURL
    @State private var items: [FeedItem] = []
    @State private var next: String?
    @State private var loaded = false
    @State private var error: String?
    @State private var linking: FeedItem?

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                Text("Shared").font(Clean.title(.title3)).accessibilityAddTraits(.isHeader)
                CleanError(text: error)
                if error != nil && items.isEmpty {
                    Button("Try again") { error = nil; loaded = false; Task { await load(more: false) } }.buttonStyle(CleanButtonStyle())
                }
                if !loaded { ProgressView().frame(maxWidth: .infinity) }
                if loaded && items.isEmpty && error == nil {
                    Sleeping(kind: .other, text: "Nothing here yet. When an agent shares something, it shows up.")
                }
                ForEach(items) { item in
                    card(item)
                    if item.id != items.last?.id { Divider() }
                }
                if next != nil { Button("Older") { Task { await load(more: true) } }.buttonStyle(CleanButtonStyle()) }
            }
            .padding(18)
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .task { await load(more: false) }
        .confirmationDialog(linking.flatMap(\.url).flatMap(AgentLink.host) ?? "Link",
                            isPresented: Binding { linking != nil } set: { if !$0 { linking = nil } },
                            titleVisibility: .visible, presenting: linking) { item in
            if let url = item.url.flatMap(AgentLink.web) {
                Button("Open \(AgentLink.host(url.absoluteString) ?? "link")") { openURL(url) }
            }
        } message: { item in
            Text(item.url ?? "")
        }
    }

    private func card(_ item: FeedItem) -> some View {
        let agent = model.agent(item.agentId)
        let target = agent.flatMap { Teams.boss(of: $0, in: model.state) } ?? agent
        return VStack(alignment: .leading, spacing: 10) {
            if item.hasImage { CleanPicture(item: item) }
            Text(item.title).font(Dial.text(.body).weight(.semibold))
            if let text = item.text { Text(text).font(Dial.text(.subheadline)).foregroundStyle(Dial.ink.opacity(0.85)).lineLimit(8) }
            Text("\(item.worker ?? item.by), \(item.project)").font(Dial.text(.caption)).foregroundStyle(Clean.dim)
            ButtonRow {
                if let url = item.url, AgentLink.web(url) != nil, let host = AgentLink.host(url) {
                    Button(host) { linking = item }.font(Dial.text(.subheadline)).buttonStyle(CleanTextAction())
                }
                Spacer(minLength: 0)
                Button {
                    Task { await toggleSaved(item) }
                } label: {
                    Image(systemName: item.saved == true ? "bookmark.fill" : "bookmark")
                }
                .buttonStyle(CleanTextAction())
                .accessibilityLabel(item.saved == true ? "Saved" : "Save")
                if let target, target.canSend {
                    Button("Reply") {
                        if (model.outgoing[target.id]?.text ?? "").isEmpty {
                            model.outgoing[target.id, default: .init()].text = "About \"\(item.title)\": "
                        }
                        reply(target.id)
                    }
                    .buttonStyle(CleanButtonStyle())
                }
            }
        }
        .padding(.vertical, 4)
    }

    private func load(more: Bool) async {
        defer { loaded = true }
        do {
            let page = try await model.feedPage(before: more ? next : nil, saved: false)
            let known = Set(items.map(\.id))
            items = more ? items + page.items.filter { !known.contains($0.id) } : page.items
            next = page.next
            error = nil
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func toggleSaved(_ item: FeedItem) async {
        let on = item.saved != true
        do {
            try await model.saveFeed(item.id, on: on)
            if let i = items.firstIndex(where: { $0.id == item.id }) { items[i].saved = on }
        } catch {
            self.error = error.localizedDescription
        }
    }
}

struct CleanStylePicker: View {
    @AppStorage("style") private var style = "clean"

    var body: some View {
        HStack(spacing: 4) {
            Text("Style").font(Dial.text(.subheadline)).foregroundStyle(Clean.dim)
            Spacer(minLength: 4)
            option("Clean", value: "clean")
            option("CLI", value: "cli")
        }
        .accessibilityElement(children: .contain)
    }

    private func option(_ name: String, value: String) -> some View {
        Button { style = value } label: {
            Text(name).font(Dial.text(.subheadline).weight(.medium))
                .foregroundStyle(style == value ? Dial.ink : Clean.dim)
                .padding(.horizontal, 12).padding(.vertical, 6)
                .background(Dial.ink.opacity(style == value ? 0.1 : 0), in: Capsule())
                .cleanTarget()
        }
        .buttonStyle(PressStyle())
        .accessibilityAddTraits(style == value ? .isSelected : [])
    }
}
