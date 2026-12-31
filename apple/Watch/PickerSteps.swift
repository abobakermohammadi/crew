import SwiftUI

/// The picker at wrist size: three small pages (who, model, effort), last used first.
/// No store or navigation in here, so it can be rendered anywhere.
struct PickerSteps: View {
    var picker: PickerModel
    @Binding var step: Int
    var finish: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(["who", "model", "effort"][step])
                .font(Theme.mono(.headline, .bold))
                .foregroundStyle(Theme.orange)
                .accessibilityAddTraits(.isHeader)
            switch step {
            case 0: who
            case 1: models
            default: effort
            }
            if step > 0 {
                Button("back") { step -= 1 }.buttonStyle(.block)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var who: some View {
        // The usual choice is one tap.
        if let last = picker.lastPick {
            Button {
                picker.select(last)
                finish()
            } label: {
                VStack(spacing: 0) {
                    Text("same as last").font(Theme.mono(.footnote, .bold))
                    Text([last.harness, name(of: last), last.effort].compactMap { $0 }.joined(separator: " · "))
                        .font(Theme.mono(.caption2)).lineLimit(1).minimumScaleFactor(0.7)
                }
            }
            .buttonStyle(.blockProminent)
        }
        ForEach(picker.sortedHarnesses) { h in
            let on = h.id == picker.pick.harness
            let usable = picker.usable(h) || h.id == picker.startHarness
            row(h.name, note: picker.note(h), on: on) {
                picker.select(harness: h.id)
                step = 1
            }
            .disabled(!usable)
        }
    }

    @ViewBuilder private var models: some View {
        ForEach(picker.sortedModels) { m in
            row(m.name, note: nil, on: m.id == picker.pick.model) {
                picker.select(model: m.id)
                if m.efforts.isEmpty && picker.agent == nil { finish() } else { step = 2 }
            }
        }
    }

    @ViewBuilder private var effort: some View {
        Text(picker.line).font(Theme.mono(.caption2)).foregroundStyle(Theme.dim).lineLimit(2)
        if !picker.efforts.isEmpty {
            EffortBlocks(efforts: picker.efforts, effort: picker.pick.effort) { picker.select(effort: $0) }
        }
        if picker.agent != nil {
            // One button that cycles: three side by side don't fit a wrist.
            Button("for this \(picker.scope.rawValue)") {
                picker.scope = switch picker.scope { case .message: .chat; case .chat: .project; case .project: .message }
            }
            .buttonStyle(.block)
            .accessibilityHint("Changes between this message, this chat and this project")
        }
        Button("use", action: finish).buttonStyle(.blockProminent).disabled(picker.applying)
    }

    private func name(of pick: Pick) -> String? {
        picker.harnesses.first { $0.id == pick.harness }?.models.first { $0.id == pick.model }?.name
    }

    private func row(_ title: String, note: String?, on: Bool, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 0) {
                Text("\(on ? "❯" : " ") \(title)")
                if let note { Text(note).font(Theme.mono(.caption2)).foregroundStyle(Theme.dim).lineLimit(2) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .buttonStyle(.block)
    }
}
