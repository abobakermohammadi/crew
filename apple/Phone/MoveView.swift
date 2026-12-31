import SwiftUI

/// "continue on Mac / Windows / Cloud" for a running session.
struct MoveView: View {
    var agent: Agent
    var open: (String) -> Void
    var model = AppModel.shared
    @Environment(\.dismiss) private var dismiss
    @State private var places: [PlaceOption] = []
    @State private var dirty = 0
    @State private var place: String?
    @State private var includeUnsaved = false
    @State private var loaded = false
    @State private var busy = false
    @State private var job: String?
    @State private var error: String?
    @State private var request: (key: String, id: UUID)?
    @State private var askCloud: PlaceOption?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    LinkBanner()
                    if let job {
                        JournalView(job: job) { new in
                            dismiss()
                            open(new)
                        }
                    } else {
                        Text("✻ \(agent.tool) · \(agent.project) is on \(agent.machine)").foregroundStyle(agent.kind.color)
                        Text("Its work is saved on its own crew/ branch and picked up on the other side. This session is paused, not deleted.")
                            .foregroundStyle(Theme.dim)
                        if !loaded && error == nil { Text("✻ checking machines…").foregroundStyle(Theme.yellow) }
                        PlaceList(places: places, selected: place) { place = $0 }
                        if dirty > 0 {
                            Toggle("copy my unsaved changes (\(dirty))", isOn: $includeUnsaved)
                                .tint(Theme.orange).frame(minHeight: 44)
                            Text("They are committed on a new crew/ branch. Your own files are not touched.")
                                .font(Theme.mono(.footnote)).foregroundStyle(Theme.dim)
                        }
                        Button {
                            if let option = places.first(where: { $0.place == place }), option.confirm != nil { askCloud = option }
                            else { Task { await move() } }
                        } label: {
                            Text(busy ? "starting…" : "continue\(place.map { " on \(placeName($0))" } ?? "")")
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(CrewButtonStyle(filled: true))
                        .disabled(place == nil || busy)
                    }
                    ErrorLine(text: error)
                }
                .font(Theme.mono(.callout))
                .padding()
            }
            .crewScreen()
            .navigationTitle("continue on…")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("close") { dismiss() } } }
            .task { await load() }
            .cloudConfirm($askCloud) { Task { await move(confirmCloud: true) } }
        }
    }

    private func load() async {
        defer { loaded = true }
        do {
            let project = try await model.projects().projects.first { project in
                project.places.contains { $0.sessions?.contains(agent.id) == true }
            }
            guard let project else {
                // Unknown project: offer all places and let the gateway say no.
                places = ["mac", "windows", "cloud"].map { PlaceOption(place: $0, ok: true, why: nil, agents: nil) }
                return
            }
            dirty = project.places.first { $0.sessions?.contains(agent.id) == true }?.dirty ?? 0
            places = try await model.projectOptions(project.id).places
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func move(confirmCloud: Bool = false) async {
        guard let place else { return }
        busy = true
        error = nil
        defer { busy = false }
        let key = "\(place) \(includeUnsaved)"
        if request?.key != key { request = (key, UUID()) }
        do {
            job = try await model.moveSession(agent: agent.id, place: place, includeUnsaved: includeUnsaved,
                                              confirmCloud: confirmCloud, requestId: request?.id ?? UUID())
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// The journal lines of a start or move, until it is done or says where it stopped.
struct JournalView: View {
    var job: String
    var open: (String) -> Void
    /// Opens the new session by itself once it is there.
    var direct = false
    var model = AppModel.shared
    @Environment(\.scenePhase) private var scenePhase
    @State private var current: Job?
    @State private var error: String?
    @State private var copied = false
    @Environment(\.openURL) private var openURL
    @AppStorage("style") private var style = "clean"

    var body: some View {
        SwiftUI.Group { if style == "cli" { terminal } else { calm } }
            .onChange(of: current?.state) {
                if direct, current?.state == "done", let agent = current?.agentId { open(agent) }
            }
            .task(id: scenePhase == .active) {
                // Only while on screen; the job itself runs on the Mac regardless.
                while !Task.isCancelled && scenePhase == .active && current?.state != "done" && current?.state != "failed" {
                    let began = Date.now
                    do {
                        current = try await model.job(job, since: current?.rev ?? String(current?.lines.count ?? 0), wait: 15)
                        error = nil
                    } catch {
                        if Task.isCancelled { return }
                        self.error = error.localizedDescription
                    }
                    if Date.now.timeIntervalSince(began) < 1 { try? await Task.sleep(for: .seconds(1.5)) }
                }
            }
    }

    private var calm: some View {
        VStack(alignment: .leading, spacing: 14) {
            ForEach(Array((current?.lines ?? []).enumerated()), id: \.offset) { _, line in
                HStack(spacing: 12) {
                    switch line.status {
                    case "running": ProgressView().controlSize(.small).frame(width: 22)
                    case "error": Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.red).frame(width: 22)
                    default: Image(systemName: "checkmark.circle.fill").foregroundStyle(Theme.green).frame(width: 22)
                    }
                    Text(line.text)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(line.text), \(line.status ?? "done")")
            }
            switch current?.state {
            case "done":
                if let agent = current?.agentId {
                    Button("Open session") { open(agent) }.buttonStyle(CleanButtonStyle(primary: true))
                } else {
                    Text("Done").foregroundStyle(Theme.green)
                }
            case "failed":
                Text("It stopped here: \(current?.error ?? "no reason given")").foregroundStyle(Theme.red)
                Text("Nothing is lost.").foregroundStyle(Clean.dim)
            default: ProgressView("Working…")
            }
            if let text = current?.copy {
                Button(copied ? "Copied" : "Copy the task") {
                    UIPasteboard.general.string = text
                    copied = true
                }
                .buttonStyle(CleanButtonStyle())
            }
            if let page = current?.open, let url = AgentLink.web(page), let host = AgentLink.host(page) {
                Button("Open \(host)") { openURL(url) }.buttonStyle(CleanButtonStyle())
            }
            CleanError(text: error)
        }
        .cleanCard()
    }

    private var terminal: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array((current?.lines ?? []).enumerated()), id: \.offset) { _, line in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    TerminalDot(status: line.status)
                    Text(line.text).foregroundStyle(.white)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(line.text), \(line.status ?? "done")")
            }
            switch current?.state {
            case "done":
                Text("✓ done").foregroundStyle(Theme.green)
                if let agent = current?.agentId {
                    Button("open session ›") { open(agent) }.buttonStyle(CrewButtonStyle(filled: true))
                }
            case "failed":
                Text("! it stopped here: \(current?.error ?? "no reason given")").foregroundStyle(Theme.red)
                Text("Nothing is lost.").foregroundStyle(Theme.dim)
            default:
                HStack(spacing: 8) {
                    TerminalSpinner()
                    Text("working…")
                }
                .foregroundStyle(Theme.orange)
            }
            if let text = current?.copy {
                Button(copied ? "copied ✓" : "copy the task") {
                    UIPasteboard.general.string = text
                    copied = true
                }
                .buttonStyle(CrewButtonStyle())
            }
            if let page = current?.open, let url = AgentLink.web(page), let host = AgentLink.host(page) {
                Button("open \(host) ↗") { openURL(url) }.buttonStyle(CrewButtonStyle(color: Theme.blue))
            }
            ErrorLine(text: error)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
