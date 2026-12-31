// The picker: harness, model, effort. One model and one effort control for iPhone and Watch.
import Observation
import SwiftUI

@MainActor @Observable final class PickerModel {
    /// The running session being changed. nil = choosing for something new.
    let agent: Agent?
    let project: String?

    private(set) var harnesses: [Harness] = []
    private(set) var loaded = false
    private(set) var failure: String?
    private(set) var applying = false
    /// The selection. Always valid once `loaded`.
    private(set) var pick: Pick
    var scope: PickScope = .chat

    /// The session's harness id, once the list is known.
    private(set) var startHarness: String?
    private var start: Pick?
    @ObservationIgnored private let defaults: UserDefaults

    init(agent: Agent? = nil, project: String? = nil, defaults: UserDefaults = .standard) {
        self.agent = agent
        self.project = project ?? agent?.project
        self.defaults = defaults
        pick = Pick(harness: "")
    }

    // MARK: Reading

    var harness: Harness? { harnesses.first { $0.id == pick.harness } }
    var model: HarnessModel? { harness?.models.first { $0.id == pick.model } }
    /// Empty = hide the effort row.
    var efforts: [String] { model?.efforts ?? [] }
    /// Another harness can't resume this session: it becomes a handoff. Say so before applying.
    /// Chief keeps its conversation with us, so it switches without one.
    var handsOff: Bool { agent?.isChief != true && startHarness.map { $0 != pick.harness } ?? false }
    var changed: Bool { start != pick }
    /// The closed state: "claude · opus 5.6 · high".
    var line: String {
        [harness?.name.lowercased() ?? pick.harness, model?.name, pick.effort].compactMap { $0 }.filter { !$0.isEmpty }
            .joined(separator: " · ")
    }
    /// The closed state for a running session, before the list is loaded.
    static func line(for agent: Agent) -> String {
        [agent.tool, agent.model, agent.effort].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    func usable(_ h: Harness) -> Bool { h.ready && resting(h) == nil }
    /// When a resting harness is back.
    func resting(_ h: Harness) -> Date? {
        guard let at = h.restingUntil else { return nil }
        let date = Date(timeIntervalSince1970: Double(at) / 1000)
        return date > .now ? date : nil
    }
    /// Why it can't be picked: "back at 18:00", or what the gateway said.
    func note(_ h: Harness) -> String? {
        if let back = resting(h) { return "back at \(back.formatted(date: .omitted, time: .shortened))" }
        return h.ready ? nil : h.why ?? "not ready"
    }

    /// The last thing used for this project, or anywhere, if it can still run. Offer it as one tap.
    var lastPick: Pick? {
        guard let last = stored("project.\(project ?? "")") ?? stored("last"),
              let h = harnesses.first(where: { $0.id == last.harness }), usable(h),
              last.model == nil || h.models.contains(where: { $0.id == last.model })
        else { return nil }
        return last
    }
    /// Last used first.
    var sortedHarnesses: [Harness] {
        let first = stored("last")?.harness
        return harnesses.filter { $0.id == first } + harnesses.filter { $0.id != first }
    }
    var sortedModels: [HarnessModel] {
        let models = harness?.models ?? [], first = stored("harness.\(pick.harness)")?.model
        return models.filter { $0.id == first } + models.filter { $0.id != first }
    }

    /// One tool's models, the one last used with it first. For a list that shows every tool at once.
    func models(of h: Harness) -> [HarnessModel] {
        let first = stored("harness.\(h.id)")?.model
        return h.models.filter { $0.id == first } + h.models.filter { $0.id != first }
    }

    // MARK: Loading

    func load(client: GatewayClient?, place: String? = nil) async {
        guard let client else { failure = "Not paired."; return }
        failure = nil
        do { use(try await client.harnesses(place: place)) }
        catch is CancellationError {}
        catch { if !Task.isCancelled { failure = error.localizedDescription } }
    }

    /// Takes a fresh list and keeps the selection valid. Also for demo data.
    func use(_ list: [Harness]) {
        let firstTime = !loaded
        harnesses = list
        loaded = true
        // The session's harness: what the gateway names, else its kind or tool, else whoever has its model.
        if firstTime, let agent, let h = list.first(where: { $0.id == (agent.harness == "agy" ? "antigravity" : agent.harness) })
            ?? list.first(where: { $0.id == agent.kind.rawValue || $0.name.caseInsensitiveCompare(agent.tool) == .orderedSame })
            ?? list.first(where: { h in h.models.contains { $0.id == agent.model || $0.name == agent.model } }) {
            startHarness = h.id
            // A transcript may name the model in full ("claude-opus-5-6") where the list has the alias.
            let parts = (agent.model ?? "").lowercased().split(separator: "-").map(String.init)
            let m = h.models.first { $0.id == agent.model || $0.name == agent.model }
                ?? h.models.first { parts.contains($0.id) }
            pick = Pick(harness: h.id, model: m?.id, effort: agent.effort)
            repair()
            start = pick
        } else if firstTime {
            pick = lastPick ?? stored("last") ?? Pick(harness: "")
            repair()
            // An agent whose harness isn't listed: whatever is picked now is a handoff.
            if let agent, !agent.isChief { startHarness = agent.kind.rawValue }
        } else {
            repair()
        }
    }

    // MARK: Choosing

    /// Changing harness brings back the model and effort last used with it.
    func select(harness id: String) {
        guard let h = harnesses.first(where: { $0.id == id }), usable(h) || id == startHarness, id != pick.harness else { return }
        if id == startHarness, let start { pick = start; return }
        let last = stored("harness.\(id)")
        pick = Pick(harness: id, model: last?.model, effort: last?.effort)
        repair()
    }

    func select(model id: String) {
        guard harness?.models.contains(where: { $0.id == id }) == true else { return }
        pick.model = id
        repair()
    }

    func select(effort: String) {
        if efforts.contains(effort) { pick.effort = effort }
    }

    func select(_ whole: Pick) {
        pick = whole
        repair()
    }

    private func repair() {
        // Stay on the session's own harness even while it rests; otherwise move to one that can run.
        let keep = harness.map { usable($0) || $0.id == startHarness } ?? false
        if !keep, let h = harnesses.first(where: usable) ?? harnesses.first {
            pick = Pick(harness: h.id, model: stored("harness.\(h.id)")?.model, effort: stored("harness.\(h.id)")?.effort)
        }
        guard let h = harness else { return }
        if !h.models.contains(where: { $0.id == pick.model }) {
            let last = stored("harness.\(h.id)")?.model
            pick.model = h.models.first { $0.id == last }?.id ?? h.models.first?.id
        }
        let choices = efforts
        if choices.isEmpty {
            pick.effort = nil
        } else if !choices.contains(pick.effort ?? "") {
            pick.effort = model?.effort.flatMap { choices.contains($0) ? $0 : nil } ?? choices[choices.count / 2]
        }
    }

    // MARK: Using

    /// Sends the change for a running session and remembers it. Throws what the gateway said.
    @discardableResult
    func apply(client: GatewayClient?) async throws -> SessionChange {
        applying = true
        defer { applying = false }
        var change = SessionChange()
        if let agent, changed {
            guard let client else { throw CrewError(message: "Not paired.") }
            change = try await client.setSession(agent: agent.id, pick: pick, scope: scope)
            start = pick
        }
        remember()
        return change
    }

    func remember() {
        store(pick, "harness.\(pick.harness)")
        // "This message" is a one-off: it doesn't become anyone's usual.
        guard scope != .message else { return }
        store(pick, "last")
        if let project { store(pick, "project.\(project)") }
    }

    private func stored(_ key: String) -> Pick? {
        defaults.data(forKey: "pick.\(key)").flatMap { try? JSONDecoder().decode(Pick.self, from: $0) }
    }
    private func store(_ value: Pick, _ key: String) {
        defaults.set(try? JSONEncoder().encode(value), forKey: "pick.\(key)")
    }
}

/// The closed picker: one line, tap to open (wrap it in a Button).
struct PickLine: View {
    var line: String

    var body: some View {
        HStack(spacing: 4) {
            Text(line).lineLimit(1).minimumScaleFactor(0.7)
            Text("▾").accessibilityHidden(true)
        }
        .font(Theme.mono(.footnote))
        .foregroundStyle(Theme.dim)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Model: \(line)")
    }
}

/// Effort as pixel blocks. Drag or tap on iPhone; tap or turn the crown on Watch.
struct EffortBlocks: View {
    var efforts: [String]
    var effort: String?
    var select: (String) -> Void
    #if os(watchOS)
    @State private var crown = 0.0
    @FocusState private var focused: Bool
    #endif

    private var index: Int { efforts.firstIndex(of: effort ?? "") ?? 0 }

    var body: some View {
        VStack(spacing: 4) {
            GeometryReader { geo in
                HStack(spacing: 4) {
                    ForEach(efforts.indices, id: \.self) { i in
                        Rectangle()
                            .fill(i <= index ? Theme.orange : .clear)
                            .overlay(Rectangle().strokeBorder(i <= index ? Theme.orange : Theme.dim, lineWidth: 1))
                    }
                }
                .contentShape(Rectangle())
                #if os(watchOS)
                .onTapGesture { point in pick(at: point.x, width: geo.size.width) }
                #else
                .gesture(DragGesture(minimumDistance: 0).onChanged { pick(at: $0.location.x, width: geo.size.width) })
                #endif
            }
            .frame(height: 30)
            .padding(.vertical, 7) // 44 pt to hit
            HStack {
                Text(efforts.first ?? "")
                Spacer()
                Text(effort ?? "").fontWeight(.bold).foregroundStyle(Theme.orange)
                Spacer()
                Text(efforts.last ?? "")
            }
            .font(Theme.mono(.caption2))
            .foregroundStyle(Theme.dim)
            .lineLimit(1)
            .minimumScaleFactor(0.7)
        }
        #if os(watchOS)
        .focusable()
        .focused($focused)
        // The haptic below covers each step, so the crown's own is off.
        .digitalCrownRotation($crown, from: 0, through: Double(max(efforts.count - 1, 1)), by: 1,
                              sensitivity: .low, isContinuous: false, isHapticFeedbackEnabled: false)
        .onChange(of: crown) { step(to: Int(crown.rounded())) }
        .onChange(of: index) { if Int(crown.rounded()) != index { crown = Double(index) } }
        .onAppear { crown = Double(index); focused = true }
        #endif
        .sensoryFeedback(.selection, trigger: effort)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Effort")
        .accessibilityValue(effort ?? "")
        .accessibilityAdjustableAction { direction in
            step(to: index + (direction == .increment ? 1 : -1))
        }
    }

    private func pick(at x: CGFloat, width: CGFloat) {
        guard width > 0, !efforts.isEmpty else { return }
        step(to: Int(x / width * CGFloat(efforts.count)))
    }

    private func step(to i: Int) {
        guard !efforts.isEmpty else { return }
        let next = efforts[min(max(i, 0), efforts.count - 1)]
        if next != effort { select(next) }
    }
}
