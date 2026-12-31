import AVFoundation
import SwiftUI

/// The first thing a new install shows.
struct CleanPairing: View {
    var model = AppModel.shared
    @Environment(\.openURL) private var openURL
    @State private var link = ""
    @State private var scanning = false
    @State private var cameraDenied = false
    @AppStorage("crew.awayOfferPending") private var awayOfferPending = false
    @AppStorage("crew.awayOffered") private var awayOffered = false
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        ScrollView {
            VStack(spacing: 18) {
                PairingLine(busy: model.connectingTo != nil).frame(height: 110).padding(.top, 32)
                Text("Pair with your Mac").font(Clean.title(.title2)).multilineTextAlignment(.center)
                    .accessibilityAddTraits(.isHeader)
                VStack(alignment: .leading, spacing: 8) {
                    Text("1. On your Mac, open Crew.")
                    Text("2. Click … at the top right, then **Connect iPhone**.")
                    Text("3. Scan the code here.")
                    Text("Your iPhone and Mac must reach each other on the network.").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                }
                .font(Dial.text(.callout))
                if let mac = model.connectingTo {
                    Text("Connecting to \(mac)… this can take 20 seconds.").font(Dial.text(.subheadline))
                }
                if scanning {
                    QRScanner { code in
                        scanning = false
                        pair(code)
                    }
                    .frame(height: 280)
                    .clipShape(RoundedRectangle(cornerRadius: Clean.radius, style: .continuous))
                    .accessibilityLabel("Camera. Point it at the QR code.")
                    Button("Stop the camera") { scanning = false }.buttonStyle(CleanButtonStyle())
                } else {
                    Button { Task { await openCamera() } } label: {
                        Label("Scan the code", systemImage: "qrcode.viewfinder").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(CleanButtonStyle(primary: true))
                    .disabled(busy)
                }
                if cameraDenied {
                    Text("The camera is off for Crew.").foregroundStyle(Dial.ink)
                    Button("Open Settings") {
                        if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                    }
                    .buttonStyle(CleanButtonStyle())
                }
                VStack(spacing: 10) {
                    TextField("or paste the crew:// link", text: $link)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .cleanCard(padding: 14, radius: 18)
                    HStack {
                        PasteButton(payloadType: String.self) { strings in
                            Task { @MainActor in link = strings.first ?? "" }
                        }
                        .controlSize(.large)
                        .tint(Clean.raised)
                        Spacer()
                        Button("Pair") { pair(link) }.buttonStyle(CleanButtonStyle()).disabled(link.isEmpty || busy)
                    }
                }
                CleanError(text: error)
            }
            .padding(20)
        }
        .disabled(model.connectingTo != nil)
        .scrollDismissesKeyboard(.interactively)
        .background(Dial.page.ignoresSafeArea())
    }

    private func openCamera() async {
        error = nil
        guard AVCaptureDevice.default(for: .video) != nil else {
            error = "No camera here. Paste the link instead."
            return
        }
        let ok = await AVCaptureDevice.requestAccess(for: .video)
        cameraDenied = !ok
        scanning = ok
    }

    private func pair(_ text: String) {
        guard let pairing = Pairing(link: text) else {
            error = "That is not a Crew pairing code."
            return
        }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                try await model.pair(pairing)
                if !awayOffered { awayOfferPending = true }
            } catch { self.error = error.localizedDescription }
        }
    }
}

/// Continue a session on the Mac, Windows or the cloud.
struct CleanMove: View {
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
                VStack(alignment: .leading, spacing: 14) {
                    CleanBanner()
                    if let job {
                        JournalView(job: job) { new in
                            dismiss()
                            open(new)
                        }
                    } else {
                        Text("\(agent.tool), \(agent.project) is on \(agent.machine)").font(Clean.title(.body))
                        Text("Its work is saved on its own crew/ branch and picked up on the other side. This session is paused, not deleted.")
                            .font(Dial.text(.subheadline)).foregroundStyle(Clean.dim)
                        if !loaded && error == nil { ProgressView("Checking machines…") }
                        CleanPlaces(places: places, selected: place) { place = $0 }
                        if dirty > 0 {
                            VStack(alignment: .leading, spacing: 6) {
                                Toggle("Copy my unsaved changes (\(dirty))", isOn: $includeUnsaved).tint(Dial.raised)
                                Text("They are committed on a new crew/ branch. Your own files are not touched.")
                                    .font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                            }
                            .padding(.vertical, 4)
                        }
                        Button {
                            if let option = places.first(where: { $0.place == place }), option.confirm != nil { askCloud = option }
                            else { Task { await move() } }
                        } label: {
                            Text(busy ? "Starting…" : "Continue\(place.map { " on \(placeName($0))" } ?? "")")
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(CleanButtonStyle(primary: true))
                        .disabled(place == nil || busy)
                    }
                    CleanError(text: error)
                }
                .padding(18)
            }
            .navigationTitle("Continue on")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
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

/// Where a session can run; ones that can't say why.
struct CleanPlaces: View {
    var places: [PlaceOption]
    var selected: String?
    var pick: (String) -> Void

    var body: some View {
        ForEach(places) { option in
            let on = option.place == selected
            Button { pick(option.place) } label: {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(placeName(option.place))
                        if !option.ok { Text(option.why ?? "Can't run here").font(Dial.text(.footnote)).foregroundStyle(Clean.dim) }
                    }
                    Spacer()
                    Image(systemName: "checkmark").foregroundStyle(Dial.ink).opacity(on ? 1 : 0)
                }
                .font(Dial.text(.callout)).cleanTarget()
                .opacity(option.ok ? 1 : 0.5)
            }
            .buttonStyle(PressStyle())
            .disabled(!option.ok)
            .accessibilityAddTraits(on ? .isSelected : [])
        }
    }
}

/// Pass what one agent said to another, as a draft you edit and send.
struct CleanHandoff: View {
    var from: String
    var model = AppModel.shared
    @Environment(\.dismiss) private var dismiss
    @State private var target: Agent?
    @State private var note = ""
    @State private var busy = false
    @State private var sent = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    CleanBanner()
                    if let target { editor(target) } else { list }
                    CleanError(text: error)
                }
                .padding(18)
            }
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle("Pass it on")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
                if target != nil && !sent {
                    ToolbarItem(placement: .primaryAction) { Button("Back") { target = nil; error = nil } }
                }
            }
        }
    }

    @ViewBuilder private var list: some View {
        Text("Send \(model.agent(from)?.tool ?? "this agent")'s last message to").foregroundStyle(Clean.dim)
        TextField("Note (optional)", text: $note, axis: .vertical).cleanCard(padding: 14, radius: 18)
        if busy { ProgressView("Writing the draft…") }
        let agents = model.state.agents.filter { $0.canSend && $0.id != from && $0.parentId == nil }
        if agents.isEmpty { Text("No other agent can take a message right now.").foregroundStyle(Clean.dim) }
        ForEach(agents) { agent in
            Button { Task { await draft(agent) } } label: {
                HStack(spacing: 12) {
                    Creature(kind: agent.kind, color: Dial.ink).frame(width: 26, height: 22)
                    VStack(alignment: .leading) {
                        Text(agent.isChief ? "Alfred" : agent.title).lineLimit(2)
                        Text("\(agent.tool), \(agent.project)").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                    }
                    Spacer(minLength: 0)
                }
                .font(Dial.text(.callout)).cleanTarget()
            }
            .buttonStyle(PressStyle())
            .disabled(busy)
        }
    }

    @ViewBuilder private func editor(_ target: Agent) -> some View {
        Text("To \(target.tool), \(target.project)").font(Clean.title(.body))
        TextField("Message", text: Binding { model.outgoing[target.id]?.text ?? "" }
                  set: { model.outgoing[target.id, default: .init()].text = $0 }, axis: .vertical)
            .cleanCard()
            .disabled(busy || sent)
        if sent {
            Label("Sent", systemImage: "checkmark").foregroundStyle(Dial.ink)
        } else {
            Button { Task { await send(target) } } label: { Text(busy ? "Sending…" : "Send").frame(maxWidth: .infinity) }
                .buttonStyle(CleanButtonStyle(primary: true))
                .disabled(busy || (model.outgoing[target.id]?.text ?? "").isEmpty)
        }
    }

    private func draft(_ agent: Agent) async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            let result = try await model.handoff(from: from, to: agent.id, note: note.isEmpty ? nil : note)
            model.outgoing[agent.id, default: .init()].text = result.text
            target = agent
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func send(_ target: Agent) async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            try await model.send(to: target.id)
            sent = true
            try? await Task.sleep(for: .seconds(0.8))
            dismiss()
        } catch {
            self.error = "\(error.localizedDescription) Press send to try again."
        }
    }
}

/// Your iPhone and your Mac, joined by one curve. A dot runs along it only while they are connecting.
private struct PairingLine: View {
    var busy: Bool
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        GeometryReader { geo in
            let from = CGPoint(x: 52, y: geo.size.height * 0.72), to = CGPoint(x: geo.size.width - 60, y: geo.size.height * 0.28)
            let curve = Path { p in
                p.move(to: from)
                p.addCurve(to: to, control1: CGPoint(x: geo.size.width / 2, y: from.y), control2: CGPoint(x: geo.size.width / 2, y: to.y))
            }
            ZStack {
                curve.stroke(Dial.ink.opacity(busy ? 0.9 : 0.3), style: StrokeStyle(lineWidth: 1.5, lineCap: .round))
                if busy && !still {
                    Circle().fill(Dial.ink).frame(width: 9, height: 9)
                        .keyframeAnimator(initialValue: CGFloat.zero, repeating: true) { dot, t in
                            dot.position(curve.trimmedPath(from: 0, to: max(0.001, t)).currentPoint ?? from)
                        } keyframes: { _ in CubicKeyframe(1, duration: 1.1) }
                }
                Image(systemName: "iphone").font(.system(size: 40, weight: .light)).position(x: 30, y: from.y)
                Image(systemName: "laptopcomputer").font(.system(size: 52, weight: .light)).position(x: geo.size.width - 26, y: to.y)
            }
        }
        .accessibilityHidden(true)
    }
}
