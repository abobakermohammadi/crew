import SwiftUI

struct ApprovalView: View {
    var id: String
    var model = AppModel.shared
    @Environment(\.dismiss) private var dismiss
    @State private var shown: Approval?
    @State private var seen: String?
    @State private var picked: [Int: Set<String>] = [:]
    @State private var busy = false
    @State private var confirmed: String?
    @State private var error: String?

    private var live: Approval? { model.state.approvals.first { $0.id == id } }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    LinkBanner()
                    if let approval = live ?? shown {
                        content(approval)
                    } else if model.link == .connecting {
                        // Opened from a push before the Mac has answered.
                        Text("loading…").foregroundStyle(Theme.dim)
                    } else {
                        Text("This request is already answered or gone.").foregroundStyle(Theme.dim)
                    }
                }
                .font(Theme.mono(.callout))
                .padding()
            }
            .safeAreaInset(edge: .bottom) { if let approval = live ?? shown { actions(approval) } }
            .crewScreen()
            .navigationTitle("needs you")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("close") { dismiss() } } }
        }
        // Keeps the last version on screen after it is answered or gone.
        .onChange(of: live, initial: true) { if let live { shown = live } }
    }

    @ViewBuilder private func content(_ approval: Approval) -> some View {
        let agent = model.agent(approval.agentId)
        HStack(spacing: 12) {
            if let agent { Creature(kind: agent.kind).frame(width: 48, height: 40) }
            VStack(alignment: .leading) {
                Text(agent?.tool ?? "agent").foregroundStyle(agent?.kind.color ?? Theme.dim)
                Text(approval.project).foregroundStyle(Theme.dim)
            }
        }
        Text("● \(approval.title)").foregroundStyle(Theme.yellow)
        if approval.truncated {
            Text("! Cut off. You are NOT seeing the whole command. Check it on the Mac before you allow.")
                .foregroundStyle(Theme.red).crewBox(Theme.red)
        }
        if !approval.detail.isEmpty {
            ReadableText(text: approval.detail, read: $seen).id(approval.detail)
                .padding(12)
                .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Theme.orange))
        }
        if let note = approval.note { Text("└ \(note)").foregroundStyle(Theme.dim) }
        ForEach(Array((approval.questions ?? []).enumerated()), id: \.offset) { index, question in
            questionView(index, question)
        }
        if live == nil && confirmed == nil && !busy {
            Text("This request is no longer pending. It was answered elsewhere or expired.").foregroundStyle(Theme.yellow)
        }
    }

    private func questionView(_ index: Int, _ question: Question) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if let header = question.header { Text(header).foregroundStyle(Theme.orange) }
            Text(question.question)
            Text(question.multiSelect ? "pick any" : "pick one").font(Theme.mono(.footnote)).foregroundStyle(Theme.dim)
            ForEach(question.options, id: \.label) { option in
                let on = picked[index, default: []].contains(option.label)
                Button {
                    if !question.multiSelect { picked[index] = [option.label] }
                    else if on { picked[index]?.remove(option.label) }
                    else { picked[index, default: []].insert(option.label) }
                } label: {
                    HStack(alignment: .top) {
                        Text(question.multiSelect ? (on ? "[x]" : "[ ]") : (on ? "(•)" : "( )")).accessibilityHidden(true)
                        VStack(alignment: .leading) {
                            Text(option.label)
                            if let text = option.description { Text(text).font(Theme.mono(.footnote)).foregroundStyle(Theme.dim) }
                        }
                        Spacer(minLength: 0)
                    }
                    .multilineTextAlignment(.leading)
                    .foregroundStyle(on ? Theme.orange : .white)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .crewBox(Theme.orange.opacity(0.6))
    }

    private func actions(_ approval: Approval) -> some View {
        let questions = approval.questions ?? []
        let complete = questions.indices.allSatisfy { !picked[$0, default: []].isEmpty }
        // Saved data has no command text. Nobody can allow what they have not seen.
        let unread = approval.detail.isEmpty ? (questions.isEmpty || model.link != .live) : seen != approval.detail
        return VStack(spacing: 8) {
            ErrorLine(text: error)
            if unread { Text(approval.detail.isEmpty ? "Waiting for your Mac to send the command…" : "Scroll to the end to allow.").foregroundStyle(Theme.yellow) }
            if let confirmed {
                Text("\(confirmed) ✓").foregroundStyle(Theme.green).frame(minHeight: 44)
            } else {
                if busy { Text("waiting for your Mac…").foregroundStyle(Theme.dim) }
                ButtonRow {
                    // A cut off command never gets a one-tap allow.
                    Button {
                        answer(approval, allow: true)
                    } label: {
                        Text(approval.truncated ? "cut off, can't allow" : questions.isEmpty ? "allow" : "send answer")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(CrewButtonStyle(filled: !approval.truncated, color: approval.truncated ? Theme.dim : Theme.orange))
                    .disabled(!complete || unread || approval.truncated)
                    Button { answer(approval, allow: false) } label: { Text("deny").frame(maxWidth: .infinity) }
                        .buttonStyle(CrewButtonStyle(color: .white))
                }
                .disabled(busy || live == nil)
            }
        }
        .font(Theme.mono(.callout))
        .padding()
        .background(.black)
    }

    private func answer(_ approval: Approval, allow: Bool) {
        let questions = approval.questions ?? []
        let answers = allow ? approval.answers(picked: picked) : nil
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                shown = approval
                try await model.answer(approval, allow: allow, answers: answers)
                confirmed = allow ? (questions.isEmpty ? "allowed" : "answered") : "denied"
                try? await Task.sleep(for: .seconds(0.8))
                dismiss()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
