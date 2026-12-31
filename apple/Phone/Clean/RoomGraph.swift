import SwiftUI

/// The crew as soft small boxes joined by thin curves (soft journal lines).
/// Lines always go through the lead. A dot travels only when somebody really spoke.
struct RoomGraph: View {
    var members: [RoomMember]
    var spoke: RoomMessage?
    var serial: Int
    @Binding var selected: String?
    /// The share of this round's tasks that are done. nil before there are any.
    var share: Double? = nil
    @Environment(\.accessibilityReduceMotion) private var still
    /// With Reduce Motion the speaker's line lights for a moment instead.
    @State private var flash: Set<String> = []

    private static let node = CGSize(width: 76, height: 52)
    private static let radius: CGFloat = 54

    private var lead: RoomMember? { Self.lead(members) }
    /// Those who think on the left, those who build on the right.
    private var columns: (left: [RoomMember], right: [RoomMember]) {
        let rest = members.filter { $0.id != lead?.id }
        let left = rest.filter { ["advisor", "scout", "owner"].contains($0.role) }
        return (left, rest.filter { m in !left.contains { $0.id == m.id } })
    }

    var body: some View {
        let columns = columns
        let height = max(Self.radius * 2 + 8, CGFloat(max(columns.left.count, columns.right.count)) * Self.node.height)
        GeometryReader { geo in
            let spots = spots(columns, size: geo.size)
            let hub = CGPoint(x: geo.size.width / 2, y: geo.size.height / 2)
            ZStack(alignment: .topLeading) {
                ForEach(members) { m in
                    if m.id != lead?.id, let at = spots[m.id] {
                        let on = selected.map { $0 == m.id || $0 == lead?.id } ?? false
                        let bright = on || flash.contains(m.id) || (selected == nil && m.busy)
                        Self.curve(at, hub)
                            .stroke(Dial.ink.opacity(bright ? 1 : selected == nil ? 0.32 : 0.14),
                                    style: .init(lineWidth: bright ? 1.9 : 1.2, lineCap: .round))
                    }
                }
                RoomTravel(paths: travel(spots, hub: hub), serial: serial, still: still)
                    .allowsHitTesting(false)
                if let lead {
                    center(lead).frame(width: Self.radius * 2, height: Self.radius * 2).position(hub)
                }
                ForEach(members) { m in
                    if m.id != lead?.id, let at = spots[m.id] {
                        node(m).frame(width: Self.node.width, height: Self.node.height).position(at)
                    }
                }
            }
        }
        .frame(height: height)
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .task(id: serial) {
            guard still, serial > 0, let spoke else { return }
            flash = spoke.from == lead?.id ? Set(spoke.to.isEmpty ? members.map(\.id) : spoke.to) : [spoke.from]
            try? await Task.sleep(for: .seconds(1.6))
            flash = []
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("The crew")
    }

    /// The lead holds the middle: the dial is the round.
    private func center(_ m: RoomMember) -> some View {
        let on = selected == m.id
        return Button { selected = on ? nil : m.id } label: {
            ZStack {
                DialRing.share(share ?? 0, ticks: 40)
                VStack(spacing: 1) {
                    Text(share.map { "\(Int(($0 * 100).rounded()))" } ?? "–").font(Dial.number(28)).monospacedDigit()
                    HStack(spacing: 3) {
                        if m.busy { RoomWorking().frame(width: 7, height: 7) }
                        Text(m.name).font(Dial.text(.caption2)).lineLimit(1)
                    }
                    if let until = m.waits {
                        Text(timerInterval: Date.now...until, countsDown: true).font(Dial.text(.caption2)).monospacedDigit()
                    }
                }
                .frame(maxWidth: Self.radius * 1.3)
            }
            .contentShape(Circle())
            .opacity(selected != nil && !on ? 0.6 : 1)
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel("\(m.name), lead, \(m.stateWords)" + (share.map { ", round \(Int($0 * 100)) percent done" } ?? ""))
        .accessibilityValue(m.doing ?? "")
        .accessibilityHint(on ? "Shows everybody's messages again" : "Shows only their messages")
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func node(_ m: RoomMember) -> some View {
        let on = selected == m.id
        let quiet = selected.map { $0 != m.id && $0 != lead?.id } ?? !m.busy
        return Button { selected = on ? nil : m.id } label: {
            VStack(spacing: 3) {
                RoomFace(member: m).frame(width: 24, height: 17)
                HStack(spacing: 3) {
                    Text(m.name).font(Dial.text(.caption2)).lineLimit(1).minimumScaleFactor(0.8)
                    if let mark = m.placeMark { Image(systemName: mark.icon).font(.system(size: 8)) }
                    if m.state == "failed" { Circle().fill(Dial.red).frame(width: 6, height: 6) }
                }
                if let until = m.waits {
                    Text(timerInterval: Date.now...until, countsDown: true).font(Dial.text(.caption2)).monospacedDigit().lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(on ? Dial.raised : .clear, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .opacity(quiet ? 0.68 : 1)
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel("\(m.name), \(m.roleName), \(m.stateWords)" + (m.placeMark.map { ", on \($0.name)" } ?? ""))
        .accessibilityValue(m.waits.map { "Waiting until \($0.formatted(date: .omitted, time: .shortened))" } ?? m.doing ?? "")
        .accessibilityHint(on ? "Shows everybody's messages again" : "Shows only their messages")
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func spots(_ columns: (left: [RoomMember], right: [RoomMember]), size: CGSize) -> [String: CGPoint] {
        var out: [String: CGPoint] = [:]
        for (column, x) in [(columns.left, Self.node.width / 2), (columns.right, size.width - Self.node.width / 2)] {
            let slot = size.height / CGFloat(max(1, column.count))
            for (i, m) in column.enumerated() { out[m.id] = CGPoint(x: x, y: slot * (CGFloat(i) + 0.5)) }
        }
        return out
    }

    private func travel(_ spots: [String: CGPoint], hub: CGPoint) -> [Path] {
        guard let spoke, let lead else { return [] }
        if spoke.from == lead.id {
            let to = spoke.to.isEmpty ? members.map(\.id).filter { $0 != lead.id } : spoke.to
            // From the middle out.
            return to.compactMap { spots[$0] }.map { Self.curve($0, hub, outward: true) }
        }
        return spots[spoke.from].map { [Self.curve($0, hub)] } ?? []
    }

    static func lead(_ members: [RoomMember]) -> RoomMember? { members.first { $0.role == "lead" } ?? members.first }

    /// From a member's side to the dial's side, level at both ends.
    private static func curve(_ a: CGPoint, _ hub: CGPoint, outward: Bool = false) -> Path {
        let side: CGFloat = a.x < hub.x ? 1 : -1
        let from = CGPoint(x: a.x + side * (node.width / 2 - 8), y: a.y), to = CGPoint(x: hub.x - side * (radius + 4), y: hub.y)
        let mid = (from.x + to.x) / 2
        var p = Path()
        p.move(to: outward ? to : from)
        p.addCurve(to: outward ? from : to, control1: CGPoint(x: mid, y: outward ? to.y : from.y),
                   control2: CGPoint(x: mid, y: outward ? from.y : to.y))
        return p
    }
}

/// A member's creature. You are a small person.
struct RoomFace: View {
    var member: RoomMember?
    var body: some View {
        if let member, member.role != "owner" {
            Creature(kind: member.kind, color: Dial.ink)
        } else {
            Image(systemName: "person.fill").resizable().scaledToFit().foregroundStyle(Dial.ink.opacity(0.85))
                .accessibilityHidden(true)
        }
    }
}

/// One dot per path, once. Core Animation moves it, so SwiftUI draws nothing per frame.
private struct RoomTravel: UIViewRepresentable {
    var paths: [Path]
    var serial: Int
    var still: Bool

    final class Coordinator { var seen = 0 }
    func makeCoordinator() -> Coordinator {
        let c = Coordinator()
        c.seen = serial // What was said before this view appeared does not travel again.
        return c
    }
    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.isUserInteractionEnabled = false
        return view
    }
    func updateUIView(_ view: UIView, context: Context) {
        guard serial != context.coordinator.seen else { return }
        context.coordinator.seen = serial
        guard !still else { return }
        for path in paths {
            let dot = CALayer()
            dot.bounds = CGRect(x: 0, y: 0, width: 8, height: 8)
            dot.cornerRadius = 4
            dot.backgroundColor = UIColor(Dial.ink).cgColor
            dot.opacity = 0
            view.layer.addSublayer(dot)

            let move = CAKeyframeAnimation(keyPath: "position")
            move.path = path.cgPath
            move.calculationMode = .paced
            move.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            let fade = CAKeyframeAnimation(keyPath: "opacity")
            fade.values = [0, 1, 1, 0]
            fade.keyTimes = [0, 0.12, 0.85, 1]
            let group = CAAnimationGroup()
            group.animations = [move, fade]
            group.duration = 0.5
            CATransaction.begin()
            CATransaction.setCompletionBlock { dot.removeFromSuperlayer() }
            dot.add(group, forKey: "travel")
            CATransaction.commit()
        }
    }
}

/// At work: a still open ring. Nothing loops while nobody speaks.
struct RoomWorking: View {
    var body: some View {
        Circle().trim(from: 0, to: 0.75).stroke(Clean.dim, style: .init(lineWidth: 1.4, lineCap: .round))
            .accessibilityHidden(true)
    }
}

/// The folded graph: one thin row of the same people.
struct RoomStrip: View {
    var members: [RoomMember]
    var speaker: String?
    @Binding var selected: String?

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 4) {
                ForEach(members) { m in
                    let on = selected == m.id
                    Button { selected = on ? nil : m.id } label: {
                        HStack(spacing: 6) {
                            RoomFace(member: m).frame(width: 18, height: 15)
                            if on || speaker == m.id { Text(m.name).font(Dial.text(.caption).weight(.medium)).lineLimit(1) }
                            if let until = m.waits {
                                Text(timerInterval: Date.now...until, countsDown: true).font(Dial.text(.caption2)).monospacedDigit().foregroundStyle(Clean.dim)
                                    .frame(maxWidth: 56)
                            }
                            if m.busy { RoomWorking().frame(width: 6, height: 6) }
                        }
                        .padding(.horizontal, 10)
                        .frame(minWidth: 44, minHeight: 32)
                        .background(Dial.ink.opacity(on ? 0.14 : 0), in: Capsule())
                        .frame(minHeight: 44).contentShape(Rectangle())
                        .opacity(selected != nil && !on ? 0.4 : 1)
                    }
                    .buttonStyle(PressStyle())
                    .accessibilityLabel("\(m.name), \(m.roleName), \(m.stateWords)")
                    .accessibilityHint(on ? "Shows everybody's messages again" : "Shows only their messages")
                    .accessibilityAddTraits(on ? .isSelected : [])
                }
            }
            .padding(.horizontal, 12)
        }
    }
}
