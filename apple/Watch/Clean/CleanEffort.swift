import SwiftUI
import WatchKit

/// Effort as the owner's slider: the level's name, the model under it, one stop per real level,
/// a round knob that the crown snaps along. "Use" is what changes anything.
struct CleanEffort: View {
    var agentId: String

    private var store = CrewStore.shared
    private var router = Router.shared
    @Environment(\.dismiss) private var dismiss
    @State private var picker: PickerModel
    @State private var crown = 0.0
    @State private var tick = 0
    @State private var failure: String?
    @FocusState private var focused: Bool

    init(agentId: String) {
        self.agentId = agentId
        _picker = State(initialValue: PickerModel(agent: CrewStore.shared.state.agents.first { $0.id == agentId }))
    }

    private var index: Int { picker.efforts.firstIndex(of: picker.pick.effort ?? "") ?? 0 }

    var body: some View {
        ScrollView {
            VStack(spacing: 8) {
                if let failure { Text(failure).font(Face.font(.footnote)).foregroundStyle(Clean.red) }
                if !picker.loaded {
                    if failure == nil { Text("Loading…").foregroundStyle(WatchDetail()) }
                } else if picker.efforts.isEmpty {
                    Text("This model has one level.").font(Face.font(.footnote)).foregroundStyle(WatchDetail())
                } else {
                    VStack(spacing: 8) {
                        Text((picker.pick.effort ?? "").capitalized).font(Face.thin(30))
                            .lineLimit(1).minimumScaleFactor(0.7)
                        Button { router.path.append(.picker(agentId)) } label: {
                            Text("\(picker.model?.name ?? "model") ›").font(Face.font(.footnote)).foregroundStyle(WatchDetail())
                                .frame(maxWidth: .infinity, minHeight: 44)
                        }
                        .buttonStyle(.press)
                        track
                    }
                    Button(picker.applying ? "Setting…" : "Use") { apply() }
                        .buttonStyle(.blockProminent)
                        .disabled(picker.applying || !picker.changed)
                    if let normal = picker.model?.effort, let stop = picker.efforts.firstIndex(of: normal) {
                        Button { crown = Double(stop) } label: {
                            Label("Reset", systemImage: "arrow.counterclockwise")
                        }
                        .buttonStyle(.block)
                        .disabled(picker.applying)
                    }
                }
            }
        }
        .navigationTitle("Effort")
        .task {
            do { picker.use(try await CleanData.harnesses()) }
            catch { failure = error.localizedDescription }
            crown = Double(index)
            focused = true
        }
    }

    private var track: some View {
        let stops = max(picker.efforts.count, 1)
        return GeometryReader { geo in
            let knob: CGFloat = 26
            let step = stops > 1 ? (geo.size.width - knob) / CGFloat(stops - 1) : 0
            ZStack(alignment: .leading) {
                Capsule().fill(Clean.card)
                Capsule().fill(Clean.cream).frame(width: knob + step * CGFloat(index))
                ForEach(0..<stops, id: \.self) { i in
                    Circle().fill(i <= index ? Clean.ink.opacity(0.5) : Clean.cream.opacity(0.6)).frame(width: 4, height: 4)
                        .offset(x: knob / 2 - 2 + step * CGFloat(i))
                }
                Circle().fill(Clean.ink).padding(4).frame(width: knob)
                    .offset(x: step * CGFloat(index))
            }
            .frame(height: knob)
            .frame(height: 44)
            .contentShape(Rectangle())
            .onTapGesture { point in
                guard step > 0 else { return }
                crown = Double(min(stops - 1, max(0, Int(((point.x - knob / 2) / step).rounded()))))
            }
        }
        .frame(height: 44)
        .focusable(stops > 1)
        .focused($focused)
        .digitalCrownRotation($crown, from: 0, through: Double(max(stops - 1, 1)), by: 1,
                              sensitivity: .low, isContinuous: false, isHapticFeedbackEnabled: false)
        .onChange(of: crown) {
            let i = min(max(Int(crown.rounded()), 0), picker.efforts.count - 1)
            guard i != index, !picker.applying, picker.efforts.indices.contains(i) else { return }
            picker.select(effort: picker.efforts[i])
            tick += 1
        }
        .sensoryFeedback(.selection, trigger: tick)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Effort")
        .accessibilityValue(picker.pick.effort ?? "")
        .accessibilityAdjustableAction {
            crown = Double(min(stops - 1, max(0, index + ($0 == .increment ? 1 : -1))))
        }
        .disabled(picker.applying)
    }

    private func apply() {
        failure = nil
        Task {
            do {
                try await picker.apply(client: store.client)
                WKInterfaceDevice.current().play(.success)
                await store.refresh()
                dismiss()
            } catch {
                failure = error.localizedDescription
                WKInterfaceDevice.current().play(.failure)
            }
        }
    }
}
