import AVFoundation
import SwiftUI
import WatchKit

struct MenuView: View {
    private var store = CrewStore.shared
    private var router = Router.shared
    @State private var wanted: Bool?
    @State private var failure: String?
    @AppStorage("style") private var style = "clean"

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                if store.link != .live { StaleLine() }
                Button("talk") { router.path.append(.talk(nil)) }.buttonStyle(.blockProminent)
                if store.state.agents.contains(where: \.isChief) {
                    Button(style == "cli" ? "Chief" : "Alfred") { router.path.append(.chat("chief")) }.buttonStyle(.block)
                }
                // The agent you were looking at, or the first one.
                if let agent = store.state.agents.first(where: { $0.id == router.agent[router.project] })
                    ?? store.state.projects.first?.agents.first, agent.canSend {
                    Button { router.path.append(.picker(agent.id)) } label: {
                        VStack(spacing: 0) {
                            Text("model & effort")
                            Text(agent.isChief ? (style == "cli" ? "Chief" : "Alfred") : "\(agent.tool) · \(agent.project)")
                                .font(Face.font(.caption2)).foregroundStyle(Face.dim).lineLimit(1)
                        }
                    }
                    .buttonStyle(.block)
                }
                Button("swarm") { router.path.append(.swarm) }.buttonStyle(.block)
                Button("brief me") { router.path.append(.brief) }.buttonStyle(.block)

                Toggle(isOn: Binding(get: { style != "cli" }, set: { style = $0 ? "clean" : "cli" })) {
                    Text("Clean style").font(Face.font(.body, .semibold))
                }
                .tint(Face.clean ? Clean.knob : Theme.orange)
                .box()

                VStack(alignment: .leading, spacing: 4) {
                    Toggle(isOn: Binding(get: { wanted ?? store.state.away }, set: setAway)) {
                        Text("away").font(Face.font(.body, .bold))
                    }
                    .tint(Face.clean ? Clean.knob : Theme.orange)
                    .disabled(wanted != nil || store.link != .live)
                    Text((wanted ?? store.state.away)
                         ? "On: Claude asks here instead of on your Mac."
                         : "Off: Claude asks on your Mac. Turn on to approve from your wrist.")
                        .font(Face.font(.caption2))
                        .foregroundStyle(Face.dim)
                        .fixedSize(horizontal: false, vertical: true)
                    if let failure {
                        Text(failure).font(Face.font(.caption2)).foregroundStyle(Face.red)
                    }
                }
                .box()

                Button("usage & accounts") { router.path.append(.usage) }.buttonStyle(.block)

                ForEach(store.state.machines, id: \.name) { machine in
                    VStack(alignment: .leading) {
                        Text("\(machine.connected ? "●" : "○") \(machine.name)")
                            .foregroundStyle(machine.connected ? Face.loud(Theme.green) : Face.dim)
                        if let note = machine.note, !note.isEmpty { Text(note).foregroundStyle(Face.dim) }
                    }
                    .font(Face.font(.caption2))
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("\(machine.name), \(machine.connected ? "connected" : "not connected"). \(machine.note ?? "")")
                }

                Button("pair again") { router.path.append(.pair) }.buttonStyle(.block)
            }
        }
        .navigationTitle("crew")
    }

    private func setAway(_ on: Bool) {
        guard let client = store.client else { return }
        wanted = on
        failure = nil
        Task {
            do {
                _ = try await client.setAway(on)
                await store.refresh()
                WKInterfaceDevice.current().play(.success)
            } catch {
                failure = error.localizedDescription
                WKInterfaceDevice.current().play(.failure)
            }
            wanted = nil
        }
    }
}


struct BriefView: View {
    private var store = CrewStore.shared
    @State private var text: String?
    @State private var failure: String?
    @State private var voice = AVSpeechSynthesizer()

    var body: some View {
        ScrollView {
            VStack(spacing: 8) {
                LiveCreature(kind: .claude, state: text == nil ? .working : .idle, animate: text == nil).frame(height: 48)
                if let text {
                    Text(verbatim: text).font(Face.font(.body)).box()
                    Button("say it again") { speak(text) }.buttonStyle(.block)
                } else if let failure {
                    Text(failure).font(Face.font(.footnote)).foregroundStyle(Face.red)
                    Button("retry") { Task { await load() } }.buttonStyle(.blockProminent)
                } else {
                    Text("thinking…").font(Face.font(.footnote))
                }
            }
        }
        .navigationTitle("brief")
        .task { await load() }
        .onDisappear { voice.stopSpeaking(at: .immediate) }
    }

    private func load() async {
        guard let client = store.client else { return }
        failure = nil
        do {
            let line = try await client.brief().text
            text = line
            speak(line)
        } catch {
            if !Task.isCancelled { failure = error.localizedDescription }
        }
    }

    private func speak(_ line: String) {
        voice.stopSpeaking(at: .immediate)
        // After talking, the audio session is still set up for recording.
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
        try? AVAudioSession.sharedInstance().setActive(true)
        voice.speak(AVSpeechUtterance(string: line))
    }
}

struct PairView: View {
    private var store = CrewStore.shared
    private var router = Router.shared
    @State private var failure: String?
    @State private var pairing = false

    var body: some View {
        ScrollView {
            VStack(spacing: 8) {
                LiveCreature(kind: .claude, state: .idle, stale: false).frame(height: 56)
                Text(words)
                    .font(Face.font(.footnote))
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                if phone.phase == .asking {
                    ProgressView()
                } else if store.link == .unpaired {
                    Button("try again") { PhoneLink.shared.activate() }.buttonStyle(.blockProminent)
                }
                if let failure {
                    Text(failure).font(Face.font(.footnote)).foregroundStyle(Face.red)
                }
                if pairing {
                    ProgressView()
                } else {
                    TextFieldLink(prompt: Text("crew://pair?d=…")) { Text("enter link") } onSubmit: { pair($0) }
                        .buttonStyle(.block)
                }
            }
        }
        .navigationTitle("crew")
        .navigationBarTitleDisplayMode(.inline)
        #if DEBUG
        .task { if let link = ProcessInfo.processInfo.environment["CREW_PAIR_LINK"] { pair(link) } }
        #endif
    }

    private var phone: PhoneStatus { PhoneLink.shared.status }

    private var words: String {
        // Reached from "pair again" while paired: nothing is being asked.
        if store.link != .unpaired { return "Pair again with a new link, or re-pair on your iPhone." }
        return switch phone.phase {
        case .waiting: "Looking for your iPhone…"
        case .asking: "Asking your iPhone…"
        case .unreachable: "Can't reach your iPhone. Keep it close, switched on and unlocked once."
        case .phoneNotPaired: "Your iPhone isn't paired with the Mac yet. Open Crew on it."
        case .failed(let why): why
        }
    }

    private func pair(_ link: String) {
        guard let p = Pairing(link: link) else { failure = "That isn't a Crew link."; return }
        pairing = true
        failure = nil
        Task {
            do {
                try await store.pair(p)
                router.path = []
                WKInterfaceDevice.current().play(.success)
            } catch {
                failure = error.localizedDescription
                WKInterfaceDevice.current().play(.failure)
            }
            pairing = false
        }
    }
}
