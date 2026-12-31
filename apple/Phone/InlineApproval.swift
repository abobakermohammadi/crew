import SwiftUI

/// An approval or question inside the terminal, with numbered choices like the CLI.
struct InlineApproval: View {
    var approval: Approval
    /// Called only after the gateway confirmed.
    var answered: (String) -> Void
    var model = AppModel.shared
    @State private var picked: [Int: Set<String>] = [:]
    @State private var busy = false
    @State private var error: String?

    private var questions: [Question] { approval.questions ?? [] }
    /// Saved data has no command text. Nobody can allow what they have not seen.
    private var unread: Bool { model.link != .live && approval.detail.isEmpty }
    private var complete: Bool { questions.indices.allSatisfy { !picked[$0, default: []].isEmpty } }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("●").foregroundStyle(Theme.yellow)
                Text(approval.title).bold().foregroundStyle(.white)
            }
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("└").foregroundStyle(Theme.dim).accessibilityHidden(true)
                Text(approval.detail.isEmpty ? "waiting for the command…" : approval.detail)
                    .foregroundStyle(Theme.paper)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.leading, 12)
            if approval.truncated {
                Text("! Cut off. You are NOT seeing the whole command.").foregroundStyle(Theme.red)
            }
            if let note = approval.note { Text(note).foregroundStyle(Theme.dim) }
            if questions.isEmpty {
                Text("Do you want to proceed?").foregroundStyle(.white)
                choice(1, approval.truncated ? "Cut off, can't allow" : "Yes", selected: !approval.truncated, enabled: !unread && !approval.truncated) {
                    allow()
                }
                choice(2, "No", selected: approval.truncated) { answer(false) }
            } else {
                ForEach(Array(questions.enumerated()), id: \.offset) { index, question in
                    Text(question.question).foregroundStyle(.white)
                    ForEach(Array(question.options.enumerated()), id: \.offset) { number, option in
                        let on = picked[index, default: []].contains(option.label)
                        choice(number + 1, (question.multiSelect ? (on ? "[x] " : "[ ] ") : "") + option.label,
                               detail: option.description, selected: on) {
                            if !question.multiSelect { picked[index] = [option.label] }
                            else if on { picked[index]?.remove(option.label) }
                            else { picked[index, default: []].insert(option.label) }
                        }
                    }
                }
                ButtonRow {
                    Button("submit") { allow() }
                        .buttonStyle(CrewButtonStyle(filled: !approval.truncated))
                        .disabled(!complete || unread || approval.truncated)
                    Button("deny") { answer(false) }.buttonStyle(CrewButtonStyle(color: .white))
                }
            }
            if busy { Text("✻ waiting for your Mac…").foregroundStyle(Theme.yellow) }
            ErrorLine(text: error)
        }
        .disabled(busy)
    }

    private func choice(_ number: Int, _ label: String, detail: String? = nil, selected: Bool, enabled: Bool = true,
                        action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("❯").opacity(selected ? 1 : 0).accessibilityHidden(true)
                VStack(alignment: .leading) {
                    Text("\(number). \(label)")
                    if let detail { Text(detail).foregroundStyle(Theme.dim) }
                }
                Spacer(minLength: 0)
            }
            .multilineTextAlignment(.leading)
            .foregroundStyle(selected ? Theme.blue : .white)
            .opacity(enabled ? 1 : 0.4)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .disabled(!enabled)
        .accessibilityAddTraits(selected && !questions.isEmpty ? .isSelected : [])
    }

    /// A cut off command always asks once more.
    private func allow() {
        if !approval.truncated { answer(true) }
    }

    private func answer(_ yes: Bool) {
        busy = true
        error = nil
        let answers = yes ? approval.answers(picked: picked) : nil
        let word = yes ? (questions.isEmpty ? "allowed" : "answered") : "denied"
        Task {
            defer { busy = false }
            do {
                try await model.answer(approval, allow: yes, answers: answers)
                answered(word)
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
