import SwiftUI

/// "Who should do it?": one dot. Left saves limits, right is strongest, up thinks deep, down answers quick.
/// It only ever picks among the models and effort levels the tool reports.
struct DialChooser: View {
    @Bindable var picker: PickerModel
    /// Where the finger is while dragging, inside the shape's box.
    @GestureState private var finger: CGPoint?
    @Environment(\.accessibilityReduceMotion) private var still
    private static let box = CGSize(width: 260, height: 220)
    private static let reach = CGSize(width: 76, height: 66)

    /// Weakest first. A guess from the family's name; ties keep the tool's own order, earlier counting as stronger.
    private var models: [HarnessModel] {
        func rank(_ m: HarnessModel) -> Int {
            let name = (m.id + " " + m.name).lowercased()
            if ["haiku", "mini", "flash", "luna", "nano"].contains(where: name.contains) { return 0 }
            if ["sonnet", "terra"].contains(where: name.contains) { return 1 }
            if ["opus", "fable", "pro", "max"].contains(where: name.contains) { return 3 }
            return 2
        }
        return (picker.harness?.models ?? []).enumerated()
            .sorted { (rank($0.element), -$0.offset) < (rank($1.element), -$1.offset) }.map(\.element)
    }
    private var strength: CGFloat {
        let list = models
        guard list.count > 1, let i = list.firstIndex(where: { $0.id == picker.pick.model }) else { return 0.5 }
        return CGFloat(i) / CGFloat(list.count - 1)
    }
    private var depth: CGFloat {
        guard picker.efforts.count > 1, let i = picker.efforts.firstIndex(of: picker.pick.effort ?? "") else { return 0.5 }
        return CGFloat(i) / CGFloat(picker.efforts.count - 1)
    }

    private var sentence: String {
        if depth >= 0.6 { return strength >= 0.6 ? "Takes longer and uses more of your limit." : "Thinks it through, on a lighter model." }
        if depth <= 0.4 { return strength <= 0.4 ? "Answers fast and saves your limit." : "A strong model, answering quickly." }
        return "A bit of both."
    }
    private var manner: String {
        guard picker.efforts.count > 1 else { return "one way of thinking" }
        return depth >= 0.6 ? "thinks hard" : depth <= 0.4 ? "answers quickly" : "thinks a moment"
    }

    var body: some View {
        VStack(spacing: 18) {
            VStack(spacing: 6) {
                Text("Deep")
                HStack(spacing: 4) {
                    side("Saves limits", -90)
                    shape
                    side("Strongest", 90)
                }
                Text("Quick")
            }
            .font(Dial.text(.footnote)).foregroundStyle(Dial.ink.opacity(0.8))
            .accessibilityHidden(true)
            VStack(spacing: 4) {
                Text(picker.model?.name ?? picker.harness?.name ?? "No model").font(Dial.text(.title3))
                Text([manner, picker.pick.effort.map(effortName)].compactMap(\.self).joined(separator: ", "))
                    .font(Dial.text(.body)).foregroundStyle(Dial.ink.opacity(0.75))
                Text(sentence).font(Dial.text(.subheadline)).foregroundStyle(Dial.ink.opacity(0.75)).padding(.top, 6)
            }
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Who should do it")
            .accessibilityValue([picker.model?.name, picker.pick.effort.map(effortName), sentence].compactMap(\.self).joined(separator: ", "))
            .accessibilityHint("Swipe up for a stronger model, down for a lighter one")
            .accessibilityAdjustableAction { step(model: $0 == .increment ? 1 : -1) }
            .accessibilityAction(named: "Think harder") { step(effort: 1) }
            .accessibilityAction(named: "Answer quicker") { step(effort: -1) }
        }
        .sensoryFeedback(.selection, trigger: "\(picker.pick.model ?? "") \(picker.pick.effort ?? "")")
    }

    private func side(_ text: String, _ turn: Double) -> some View {
        Text(text).fixedSize().rotationEffect(.degrees(turn)).frame(width: 24)
    }

    private var shape: some View {
        let middle = CGPoint(x: Self.box.width / 2, y: Self.box.height / 2)
        let rest = CGPoint(x: middle.x + (strength * 2 - 1) * Self.reach.width, y: middle.y - (depth * 2 - 1) * Self.reach.height)
        let at = finger.map { p in
            CGPoint(x: min(max(p.x, middle.x - Self.reach.width), middle.x + Self.reach.width),
                    y: min(max(p.y, middle.y - Self.reach.height), middle.y + Self.reach.height))
        } ?? rest
        return ZStack {
            Blob().fill(Dial.box)
            Blob().fill(RadialGradient(colors: [.clear, .clear, picker.pick.harness == "antigravity" ? Dial.tool("antigravity") : Dial.tool("claude")],
                                       center: UnitPoint(x: 0.45, y: 0.5), startRadius: 0, endRadius: 170))
                .opacity(0.2 + Double(depth) * 0.6)
            Blob().stroke(Dial.ink, lineWidth: 2)
            Circle().fill(Dial.ink).frame(width: 44, height: 44)
                .overlay { Creature(kind: AgentKind(rawValue: picker.pick.harness) ?? .other, color: Dial.page).frame(width: 24, height: 18) }
                .position(at)
                .animation(still || finger != nil ? nil : Clean.snap, value: at)
        }
        .frame(width: Self.box.width, height: Self.box.height)
        .contentShape(Rectangle())
        .gesture(DragGesture(minimumDistance: 0)
            .updating($finger) { value, finger, _ in finger = value.location }
            .onChanged { pick($0.location, middle) })
    }

    private func pick(_ p: CGPoint, _ middle: CGPoint) {
        let x = min(1, max(0, ((p.x - middle.x) / Self.reach.width + 1) / 2))
        let y = min(1, max(0, (1 - (p.y - middle.y) / Self.reach.height) / 2))
        let list = models
        if !list.isEmpty {
            let id = list[Int((x * CGFloat(list.count - 1)).rounded())].id
            if id != picker.pick.model { picker.select(model: id) }
        }
        let efforts = picker.efforts
        if efforts.count > 1 {
            let effort = efforts[Int((y * CGFloat(efforts.count - 1)).rounded())]
            if effort != picker.pick.effort { picker.select(effort: effort) }
        }
    }

    private func step(model by: Int) {
        let list = models
        guard let i = list.firstIndex(where: { $0.id == picker.pick.model }) else { return }
        picker.select(model: list[min(list.count - 1, max(0, i + by))].id)
    }
    private func step(effort by: Int) {
        let efforts = picker.efforts
        guard let i = efforts.firstIndex(of: picker.pick.effort ?? "") else { return }
        picker.select(effort: efforts[min(efforts.count - 1, max(0, i + by))])
    }

    /// The soft shape of the drawing.
    private struct Blob: Shape {
        func path(in r: CGRect) -> Path {
            let c = CGPoint(x: r.midX, y: r.midY)
            func at(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: c.x + x, y: c.y + y) }
            var p = Path()
            p.move(to: at(-104, 18))
            p.addCurve(to: at(8, -78), control1: at(-110, -46), control2: at(-34, -34))
            p.addCurve(to: at(100, -62), control1: at(40, -112), control2: at(88, -108))
            p.addCurve(to: at(2, 102), control1: at(114, -6), control2: at(76, 92))
            p.addCurve(to: at(-104, 18), control1: at(-62, 108), control2: at(-98, 72))
            p.closeSubpath()
            return p
        }
    }
}
