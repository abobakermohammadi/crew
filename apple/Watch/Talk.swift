import SwiftUI
import WatchKit

/// A message that has not been sent.
struct WatchDraft: Equatable {
    var agentId: String?
    var text: String
}

/// Nothing leaves the watch from here until "send" is tapped. The chat then shows it going out.
struct DraftView: View {
    @Binding var draft: WatchDraft
    var redo: () -> Void

    private var store = CrewStore.shared
    private var router = Router.shared
    @State private var picking = false
    @State private var sent = false

    init(draft: Binding<WatchDraft>, redo: @escaping () -> Void) {
        _draft = draft
        self.redo = redo
    }

    var body: some View {
        let to = store.state.agents.first { $0.id == draft.agentId }

        VStack(alignment: .leading, spacing: 6) {
            DraftCard(to: to, text: draft.text)
            if let to, to.canSend {
                Button { router.path.append(.picker(to.id)) } label: {
                    PickLine(line: PickerModel.line(for: to)).frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.press)
            }
            if let to, !to.canSend {
                Text("\(to.tool) can't take messages. Pick another chat.").font(Face.font(.caption2)).foregroundStyle(Face.loud(Theme.yellow))
            }
            Button("send") { send() }
                .buttonStyle(.blockProminent)
                .disabled(sent || to?.canSend != true || draft.text.isEmpty)
            Group {
                Button("redo", action: redo)
                Button("Change chat") { picking.toggle() }
                TextFieldLink(prompt: Text("Message")) { Text("type instead") } onSubmit: { draft.text = $0 }
            }
            .buttonStyle(.block)
            if picking {
                AgentPicker(exclude: nil) { draft.agentId = $0; picking = false }
            }
        }
    }

    private func send() {
        guard !sent, let id = draft.agentId else { return }
        sent = true
        // Crew's own slash commands stay here. Anything else, "/" or not, goes to the agent after this tap.
        switch draft.text.trimmingCharacters(in: .whitespaces).lowercased() {
        case "/brief": router.path[router.path.count - 1] = .brief
        case "/pass": router.path[router.path.count - 1] = .handoff(id)
        case "/team": router.path[router.path.count - 1] = .team(id)
        case "/clear":
            router.feed(id).clear()
            router.showChat(id)
        case "/stop":
            router.stop(id)
            router.showChat(id)
        default:
            router.send(draft.text, to: id)
            router.showChat(id)
        }
    }
}

struct AgentPicker: View {
    var exclude: String?
    var pick: (String) -> Void
    private var store = CrewStore.shared

    init(exclude: String?, pick: @escaping (String) -> Void) { (self.exclude, self.pick) = (exclude, pick) }

    var body: some View {
        let all = store.state.projects.flatMap(\.agents).filter { $0.canSend && $0.id != exclude }
        let agents = all.filter(\.isChief) + all.filter { !$0.isChief }
        if agents.isEmpty {
            Text("No chats can take messages yet.").font(Face.font(.footnote)).foregroundStyle(Face.dim)
        }
        ForEach(agents) { agent in
            Button { pick(agent.id) } label: {
                HStack(spacing: 8) {
                    Creature(kind: agent.kind, color: agent.color).frame(width: 30, height: 22)
                    VStack(alignment: .leading) {
                        Text(agent.isChief && Face.clean ? "Alfred" : agent.tool).foregroundStyle(agent.color)
                        Text(agent.isChief ? "knows everything" : "\(agent.project) · \(agent.title)").foregroundStyle(Face.dim)
                    }
                    .font(Face.font(.caption2))
                    .lineLimit(1)
                }
                .box()
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.press)
        }
    }
}

struct TalkView: View {
    var target: String?

    private enum Phase { case ready, recording, thinking, draft }
    private var store = CrewStore.shared
    @State private var recorder = VoiceRecorder()
    @State private var phase = Phase.ready
    @State private var draft = WatchDraft(agentId: nil, text: "")
    @State private var say: String?
    @State private var failure: String?
    @State private var upload: Task<Void, Never>?
    @Environment(\.scenePhase) private var scene
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(target: String?) { self.target = target }

    var body: some View {
        ScrollView {
            VStack(spacing: 8) {
                if let failure {
                    Text(failure).font(Face.font(.footnote)).foregroundStyle(Face.red)
                }
                if Face.clean, target == "chief", phase == .recording || phase == .thinking {
                    AlfredFace(state: phase == .recording ? .listening : .thinking, size: 44)
                }
                // One waveform through both, so letting go squeezes it into a line.
                if phase == .recording || phase == .thinking {
                    Waveform(level: Face.clean && (reduceMotion || scene != .active) ? 0 : recorder.level)
                        .frame(height: phase == .recording ? 56 : 6)
                        .animation(Face.clean || reduceMotion ? nil : .snappy(duration: 0.3), value: phase)
                }
                switch phase {
                case .ready: ready
                case .recording: recording
                case .thinking:
                    LiveCreature(kind: .claude, state: .working, animate: true).frame(height: 54)
                    Text("thinking…").font(Face.font(.body))
                case .draft:
                    if let say { Text(say).font(Face.font(.footnote)).foregroundStyle(Face.dim) }
                    DraftView(draft: $draft) { say = nil; phase = .ready }
                }
            }
        }
        .navigationTitle("talk")
        // Recording stops by itself at 60 s.
        .onChange(of: recorder.isRecording) { _, on in if !on, phase == .recording { finish() } }
        .onChange(of: scene) { if scene == .background, phase == .recording { recorder.cancel(); phase = .ready } }
        .onDisappear { recorder.cancel(); upload?.cancel() }
    }

    @ViewBuilder private var ready: some View {
        let agent = store.state.agents.first { $0.id == target }
        Text(agent.map { $0.isChief ? (Face.clean ? "to Alfred" : "to Chief") : "to \($0.tool) · \($0.project)" } ?? "say who and what")
            .font(Face.font(.caption2)).foregroundStyle(Face.dim)
        Button { record() } label: {
            VStack(spacing: 6) {
                Image(systemName: "mic.fill").font(.system(size: 30))
                Text("tap to talk").font(Face.font(.footnote, .bold))
            }
            .foregroundStyle(Face.clean ? Clean.ink : .black)
            .frame(maxWidth: .infinity, minHeight: 86)
            .background(Face.loud(Theme.orange), in: RoundedRectangle(cornerRadius: Face.clean ? 43 : 14, style: .continuous))
        }
        .buttonStyle(.press)
        TextFieldLink(prompt: Text("Message")) { Text("type instead") } onSubmit: {
            draft = WatchDraft(agentId: target, text: $0)
            say = nil
            failure = nil
            phase = .draft
        }
        .buttonStyle(.block)
    }

    @ViewBuilder private var recording: some View {
        Button("stop") { finish() }
            .buttonStyle(.blockProminent)
            .handGestureShortcut(.primaryAction)
        Button("cancel") { recorder.cancel(); phase = .ready }
            .buttonStyle(.block)
    }

    private func record() {
        failure = nil
        Task {
            do {
                try await recorder.start()
                guard recorder.isRecording else { return }
                phase = .recording
                WKInterfaceDevice.current().play(.start)
                // So the Mac's speech model is up by the time you stop talking.
                Task { try? await store.client?.warmVoice() }
            } catch {
                failure = error.localizedDescription
            }
        }
    }

    private func finish() {
        guard phase == .recording else { return }
        guard let file = recorder.finish(), let client = store.client else { phase = .ready; return }
        WKInterfaceDevice.current().play(.stop)
        phase = .thinking
        upload = Task {
            do {
                let reply = try await client.voice(file: file, agent: target)
                if Task.isCancelled { return }
                draft = WatchDraft(agentId: reply.agentId ?? (reply.kind == "send" ? target : nil),
                                 text: reply.text.isEmpty ? reply.transcript : reply.text)
                say = reply.say
                // A spoken "what's going on?" is answered, not sent anywhere.
                if reply.kind == "brief", !Router.shared.path.isEmpty {
                    Router.shared.path[Router.shared.path.count - 1] = .brief
                } else {
                    phase = .draft
                }
            } catch {
                if Task.isCancelled { return }
                failure = error.localizedDescription
                phase = .ready
                WKInterfaceDevice.current().play(.failure)
            }
        }
    }
}

/// Blocky level meter.
private struct Waveform: View {
    var level: Float
    @State private var history = [Float](repeating: 0, count: 17)

    var body: some View {
        Canvas { ctx, size in
            let w = size.width / CGFloat(history.count)
            let block = max(3, w - 2)
            for (i, value) in history.enumerated() {
                let steps = max(1, Int(CGFloat(value) * size.height / (block + 1)))
                for s in 0..<steps {
                    let y = size.height / 2 + (CGFloat(s) - CGFloat(steps) / 2) * (block + 1)
                    ctx.fill(Path(CGRect(x: CGFloat(i) * w, y: y, width: block, height: block)), with: .color(Face.loud(Theme.orange)))
                }
            }
        }
        .onChange(of: level) { history = Array(history.dropFirst()) + [level] }
        .accessibilityLabel("Recording")
    }
}

/// "pass to…": take what one agent said and draft it for another.
struct HandoffView: View {
    var from: String

    private var store = CrewStore.shared
    @State private var draft: WatchDraft?
    @State private var thinking = false
    @State private var failure: String?
    @State private var request: Task<Void, Never>?

    init(from: String) { self.from = from }

    var body: some View {
        ScrollView {
            VStack(spacing: 6) {
                if let failure {
                    Text(failure).font(Face.font(.footnote)).foregroundStyle(Face.red)
                }
                if let current = draft {
                    DraftView(draft: Binding(get: { draft ?? current }, set: { draft = $0 })) { draft = nil }
                } else if thinking {
                    LiveCreature(kind: .claude, state: .working, animate: true).frame(height: 54)
                    Text("thinking…").font(Face.font(.body))
                } else {
                    AgentPicker(exclude: from) { hand(to: $0) }
                }
            }
        }
        .navigationTitle("pass to…")
        .onDisappear { request?.cancel() }
    }

    private func hand(to: String) {
        guard let client = store.client else { return }
        thinking = true
        failure = nil
        request = Task {
            do {
                let reply = try await client.handoff(from: from, to: to, note: nil)
                draft = WatchDraft(agentId: reply.agentId, text: reply.text)
            } catch {
                if Task.isCancelled { return }
                failure = error.localizedDescription
                WKInterfaceDevice.current().play(.failure)
            }
            thinking = false
        }
    }
}
