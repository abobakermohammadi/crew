import SwiftUI
import WatchKit

struct ApprovalList: View {
    private var store = CrewStore.shared
    private var router = Router.shared

    var body: some View {
        ScrollView {
            VStack(spacing: 6) {
                ForEach(store.state.hands ?? []) { HandsCard(hands: $0) }
                if store.state.approvals.isEmpty && (store.state.hands ?? []).isEmpty {
                    Text("Nothing needs you.").font(Face.font(.footnote)).foregroundStyle(Face.dim)
                }
                ForEach(store.state.approvals) { a in
                    Button { router.path.append(.approval(a.id)) } label: {
                        VStack(alignment: .leading) {
                            Text(a.project).foregroundStyle(Face.dim)
                            Text(a.title).foregroundStyle(Face.loud(Theme.yellow)).lineLimit(Face.clean ? nil : 2)
                        }
                        .font(Face.font(.footnote))
                        .box()
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.press)
                }
            }
        }
        .navigationTitle(Face.clean ? "Needs you" : "needs you")
    }
}

struct ApprovalView: View {
    var id: String

    private var store = CrewStore.shared
    @Environment(\.dismiss) private var dismiss
    /// Keeps the approval on screen while its answer is on the way.
    @State private var held: Approval?

    var position: String?
    var selected = true
    @State private var viewport: CGSize = .zero

    var body: some View {
        ScrollView {
            if let approval = store.state.approvals.first(where: { $0.id == id }) ?? held {
                RequestContent(approval: approval, viewport: viewport,
                               selected: position == nil ? Router.shared.path.last == .approval(id) : selected,
                               position: position, held: $held) {
                    if position == nil { dismiss() }
                }.id(approval)
            } else {
                VStack(spacing: 8) {
                    Creature(kind: .claude, color: Face.clean ? Clean.cream : nil, asleep: true).frame(height: 40)
                    Text(store.link == .live ? "Already answered or gone." : "Waiting for your Mac…")
                        .font(Face.font(.footnote)).multilineTextAlignment(.center)
                }
            }
        }
        .onGeometryChange(for: CGSize.self, of: { $0.size }) { viewport = $0 }
        .navigationTitle(position == nil ? (Face.clean ? "Request" : "approve?") : "")
    }
}

/// Measure the actual wrapped, unabridged command at this wrist width and text size.
/// Fail closed during layout, in snapshots, and for incomplete or invisible commands.
struct RequestContent: View {
    let approval: Approval
    let viewport: CGSize
    let selected: Bool
    var position: String?
    var terminal = false
    @Binding var held: Approval?
    var finished: () -> Void
    @State private var measured = CGSize.zero

    var body: some View {
        let agent = CrewStore.shared.state.agents.first { $0.id == approval.agentId || $0.approvalId == approval.id }
        let command = approval.detail
        let questionsOnly = command.isEmpty && approval.questions?.isEmpty == false
        let visible = !command.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !command.unicodeScalars.contains {
                $0.properties.isBidiControl || $0.properties.isDefaultIgnorableCodePoint
                    || ($0.properties.generalCategory == .control && $0 != "\n" && $0 != "\t")
            }
        let fits = !approval.truncated && (questionsOnly || (visible && measured.width > 0 && measured.height > 0
            && measured.width <= viewport.width && measured.height + 50 <= viewport.height))
        VStack(alignment: Face.clean ? .center : .leading, spacing: 5) {
            ApprovalCard(approval: approval, agent: agent, position: position)
            if !fits && !command.isEmpty && measured.height > viewport.height {
                Text("Look on iPhone").font(Face.font(.body, .semibold))
            }
            if !command.isEmpty {
                Text(verbatim: command)
                    .font(Theme.mono(.footnote))
                    .multilineTextAlignment(Face.clean ? .center : .leading)
                    .foregroundStyle(Face.dim)
                    .lineLimit(nil)
                    .fixedSize(horizontal: false, vertical: true)
                    .onGeometryChange(for: CGSize.self, of: { $0.size }) { measured = $0 }
                    .accessibilityLabel("Command: \(command)")
                    .privacySensitive()
            }
            ApprovalChoices(approval: approval, terminal: terminal, selected: selected, fits: fits,
                            held: $held, finished: finished)
        }
        .frame(maxWidth: .infinity)
    }
}

/// Questions and buttons. No button here takes the double-tap gesture, they lock while sending,
/// and success shows only once the gateway confirms.
struct ApprovalChoices: View {
    var approval: Approval
    /// The numbered choices of a CLI, for the chat.
    var terminal = false
    @Binding var held: Approval?
    var finished: () -> Void

    private var store = CrewStore.shared
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var picked: [Int: Set<String>] = [:]
    @State private var sending = false
    @State private var done: String?
    @State private var failure: String?
    let selected: Bool
    let fits: Bool
    @Environment(\.scenePhase) private var phase
    @Environment(\.isLuminanceReduced) private var dimmed
    private var active: Bool {
        selected && phase == .active && !dimmed && store.link == .live && store.state.approvals.contains(approval)
    }
    @State private var turning = false
    /// Off for a moment after appearing, so content that just moved can't be tapped by accident.
    @State private var armed = false

    init(approval: Approval, terminal: Bool, selected: Bool, fits: Bool, held: Binding<Approval?>, finished: @escaping () -> Void) {
        (self.approval, self.terminal, self.finished) = (approval, terminal, finished)
        self.selected = selected
        self.fits = fits
        _held = held
    }

    var body: some View {
        let questions = approval.questions ?? []
        // A snapshot has no command text, so only a live state can be answered.
        let ready = active && armed && !sending
        let answered = questions.indices.allSatisfy { picked[$0]?.isEmpty == false }

        VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(questions.enumerated()), id: \.offset) { index, question in
                VStack(alignment: .leading, spacing: 4) {
                    Text(question.question).font(Face.font(.footnote, .semibold))
                        .fixedSize(horizontal: false, vertical: true)
                    if question.multiSelect {
                        Text("pick any").font(Face.font(.caption2)).foregroundStyle(Face.dim)
                    }
                    ForEach(Array(question.options.enumerated()), id: \.offset) { number, option in
                        let on = picked[index]?.contains(option.label) == true
                        Button { toggle(option.label, at: index, multi: question.multiSelect) } label: {
                            VStack(alignment: terminal ? .leading : .center, spacing: 1) {
                                Text(terminal ? "\(on ? "❯" : " ") \(number + 1). \(option.label)" : "\(on ? "●" : "○") \(option.label)")
                                if let d = option.description, !d.isEmpty {
                                    Text(d).font(Face.font(.caption2))
                                }
                            }
                            .frame(maxWidth: .infinity, alignment: terminal ? .leading : .center)
                        }
                        .buttonStyle(BlockButtonStyle(prominent: on))
                        .disabled(sending || done != nil)
                        .accessibilityLabel([option.label, option.description ?? ""].joined(separator: ". "))
                        .accessibilityAddTraits(on ? .isSelected : [])
                    }
                }
            }

            if store.link != .live { StaleLine() }
            if let failure {
                Text(failure).font(Face.font(.footnote)).foregroundStyle(Face.red)
            }

            if let done {
                Text("✓ \(done)").font(Face.font(.headline, .bold)).foregroundStyle(Face.loud(Theme.green))
                    .frame(maxWidth: .infinity)
            } else {
                if sending { ProgressView().frame(maxWidth: .infinity) }
                if !fits {
                    Text("Look on iPhone").font(Face.font(.body, .semibold))
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .foregroundStyle(Face.dim)
                    notNow(ready)
                } else if turning && questions.isEmpty {
                    TurnToAllow(enabled: ready) { answer(allow: true) }
                    Button(word("cancel", "Cancel")) { turning = false }.buttonStyle(.block)
                } else if terminal {
                    choice(questions.isEmpty ? "1. Yes" : "❯ send answers", enabled: ready && answered) { answer(allow: true) }
                    choice(questions.isEmpty ? "2. No" : "deny", enabled: ready) { answer(allow: false) }
                } else if questions.isEmpty {
                    if Face.clean {
                        allow("Yes", enabled: ready)
                        notNow(ready)
                    } else {
                        // Side by side, stacked when the text is large.
                        let row = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 6)) : AnyLayout(HStackLayout(spacing: 6))
                        row {
                            notNow(ready)
                            allow("allow", enabled: ready)
                        }
                    }
                    // Below the whole command, so reaching it means you scrolled through it.
                    Button(word("turn to allow ⟳", "Turn to allow ⟳")) { turning = true }.buttonStyle(.block).disabled(!ready)
                } else if Face.clean {
                    allow("Send answers", enabled: ready && answered)
                    notNow(ready)
                } else {
                    notNow(ready)
                    allow("send answers", enabled: ready && answered)
                }
            }
        }
        .task(id: [active, fits]) {
            armed = false
            turning = false
            guard active else { return }
            try? await Task.sleep(for: .milliseconds(600))
            if !Task.isCancelled { armed = true }
        }
    }

    private func word(_ cli: String, _ clean: String) -> String { Face.clean ? clean : cli }

    private func notNow(_ enabled: Bool) -> some View {
        Button(word("deny", "No")) { answer(allow: false) }.buttonStyle(.block).disabled(!enabled)
            .accessibilityHint("Says no to this request")
    }

    private func allow(_ title: String, enabled: Bool) -> some View {
        Button(title) { answer(allow: true) }.buttonStyle(.blockProminent).disabled(!enabled)
    }

    private func choice(_ title: String, enabled: Bool, _ action: @escaping () -> Void) -> some View {
        Button(action: action) { Text(title).frame(maxWidth: .infinity, alignment: .leading) }
            .buttonStyle(.block)
            .disabled(!enabled)
    }

    private func toggle(_ label: String, at index: Int, multi: Bool) {
        var set = picked[index] ?? []
        if set.contains(label) {
            set.remove(label)
        } else {
            if !multi { set.removeAll() }
            set.insert(label)
        }
        picked[index] = set
    }

    private func answer(allow: Bool) {
        guard active, armed, !sending, done == nil, !allow || fits else { return }
        if allow, let questions = approval.questions,
           !questions.indices.allSatisfy({ picked[$0]?.isEmpty == false }) { return }
        sending = true
        failure = nil
        held = approval
        let sent = approval
        Task {
            do {
                try await store.answer(sent, allow: allow, answers: allow ? sent.answers(picked: picked) : nil)
                done = allow ? word("allowed", "Allowed") : word("denied", "Not allowed")
                sending = false
                WKInterfaceDevice.current().play(.success)
                try? await Task.sleep(for: .seconds(1.2))
                finished()
            } catch {
                sending = false
                turning = false
                held = nil
                failure = error.localizedDescription
                WKInterfaceDevice.current().play(.failure)
            }
        }
    }
}
