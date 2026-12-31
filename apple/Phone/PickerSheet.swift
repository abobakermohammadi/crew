import SwiftUI

/// Who, which model, how hard, and for how long. Built on `PickerModel`; no system menus.
struct PickerSheet: View {
    @Bindable var picker: PickerModel
    var place: String? = nil
    /// Called after the choice took effect.
    var done: (SessionChange) -> Void = { _ in }
    var model = AppModel.shared
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?
    @State private var limits: Limits?

    private var running: Bool { picker.agent != nil }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if !picker.loaded && picker.failure == nil { Text("✻ asking your Mac…").foregroundStyle(Theme.yellow) }
                    ErrorLine(text: picker.failure)
                    if picker.failure != nil && !picker.loaded {
                        Button("try again") { Task { await model.load(picker, place: place) } }.buttonStyle(CrewButtonStyle())
                    }
                    if picker.loaded { rows }
                }
                .font(Theme.mono(.callout))
                .padding()
            }
            .safeAreaInset(edge: .bottom) { if picker.loaded { footer } }
            .crewScreen()
            .navigationTitle("who")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("close") { dismiss() } } }
            .task { if !picker.loaded { await model.load(picker, place: place) } }
            .task { limits = try? await model.limits() }
        }
        .presentationDetents([.large])
    }

    @ViewBuilder private var rows: some View {
        section("who") {
            ForEach(picker.sortedHarnesses) { harness in
                choice(harness.name.lowercased(), note: picker.note(harness),
                       left: limits?.tools.first { $0.id == harness.id }, on: harness.id == picker.pick.harness) {
                    picker.select(harness: harness.id)
                }
                .disabled(!picker.usable(harness) && harness.id != picker.startHarness)
            }
        }
        section("model") {
            ForEach(picker.sortedModels) { item in
                choice(item.name, on: item.id == picker.pick.model) { picker.select(model: item.id) }
            }
        }
        if !picker.efforts.isEmpty {
            section("effort") {
                EffortBlocks(efforts: picker.efforts, effort: picker.pick.effort) { picker.select(effort: $0) }
            }
        }
        if running {
            section("for") {
                // Chief has no project of its own.
                ForEach(picker.agent?.isChief == true ? [PickScope.message, .chat] : [.message, .chat, .project], id: \.self) { scope in
                    choice("this \(scope.rawValue)", on: picker.scope == scope) { picker.scope = scope }
                }
            }
        }
    }

    private var footer: some View {
        VStack(alignment: .leading, spacing: 8) {
            // The Mac's own reason, for example a running session that can't switch model.
            if let error {
                Text("Not changed. \(error)").font(Theme.mono(.footnote)).foregroundStyle(Theme.yellow)
                    .crewBox(Theme.yellow, padding: 8)
            }
            if running && picker.handsOff {
                Text("! \(picker.harness?.name ?? "That") can't resume this session. A new session continues the work, with a handoff note.")
                    .font(Theme.mono(.footnote)).foregroundStyle(Theme.yellow)
            } else if running && picker.changed {
                Text("Applies from your next message.").font(Theme.mono(.footnote)).foregroundStyle(Theme.dim)
            }
            Text(picker.line).font(Theme.mono(.footnote)).foregroundStyle(Theme.dim)
            Button { apply() } label: {
                Text(picker.applying ? "waiting for your Mac…" : running && picker.handsOff ? "continue in a new session" : "use this")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(CrewButtonStyle(filled: true))
            .disabled(picker.applying || picker.harness == nil)
        }
        .padding()
        .background(.black)
    }

    private func section(_ title: String, @ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).foregroundStyle(Theme.orange).accessibilityAddTraits(.isHeader)
            content()
        }
        .crewBox(Theme.orange.opacity(0.6), padding: 12)
    }

    private func choice(_ label: String, note: String? = nil, left: ToolLimit? = nil, on: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("❯").opacity(on ? 1 : 0).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    Text(label)
                    if let left { Text(left.short).font(Theme.mono(.caption)).foregroundStyle(left.color) }
                }
                Spacer(minLength: 0)
                if let note { Text(note).font(Theme.mono(.footnote)).foregroundStyle(Theme.dim) }
            }
            .foregroundStyle(on ? Theme.orange : note == nil ? .white : Theme.dim)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func apply() {
        error = nil
        Task {
            do {
                let change = try await model.apply(picker)
                dismiss()
                done(change)
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

extension PickerModel: Identifiable {}
