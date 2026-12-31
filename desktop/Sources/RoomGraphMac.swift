import SwiftUI

/// The crew as three calm columns joined by the journal's curves: advisors and you, the lead, then the workers.
struct RoomGraphView: View {
  let members: [RoomMember]
  let spoke: RoomMessage?
  let serial: Int
  @Binding var selected: String?
  /// Who is on a wish in "Now".
  var active = Set<String>()
  @State private var hovered: String?

  private static let box = CGSize(width: 148, height: 36)
  private static let gap: CGFloat = 10

  private var lead: RoomMember? { members.first { $0.role == "lead" } ?? members.first }
  private var columns: [[RoomMember]] {
    let rest = members.filter { $0.id != lead?.id }
    let left = rest.filter { ["advisor", "owner", "scout"].contains($0.role) }
    return [left, lead.map { [$0] } ?? [], rest.filter { m in !left.contains { $0.id == m.id } }]
  }

  var body: some View {
    let columns = columns
    let rows = max(1, columns.map(\.count).max() ?? 1)
    let height = CGFloat(rows) * Self.box.height + CGFloat(rows - 1) * Self.gap
    GeometryReader { geo in
      let box = CGSize(width: min(Self.box.width, (geo.size.width - 60) / 3), height: Self.box.height)
      let spots = spots(columns, size: geo.size, box: box)
      let lit = hovered ?? selected
      ZStack(alignment: .topLeading) {
        ForEach(members) { m in
          if let lead, m.id != lead.id, let a = spots[m.id], let b = spots[lead.id] {
            let on = lit == m.id || lit == lead.id
            Self.curve(a, b, width: box.width)
              .stroke(Theme.paper.opacity(Look.dial && active.contains(m.id) ? 1 : on ? 0.65 : m.busy ? (Look.dial ? 0.3 : 0.38) : lit == nil ? 0.16 : 0.12), style: .init(lineWidth: Look.dial && active.contains(m.id) ? 2 : 1, lineCap: .round))
          }
        }
        RoomDots(paths: travel(spots, width: box.width), serial: serial).allowsHitTesting(false)
        ForEach(members) { m in
          if let at = spots[m.id] {
            node(m, faded: lit.map { $0 != m.id && $0 != lead?.id && m.id != lead?.id } ?? false)
              .frame(width: box.width, height: box.height).position(at)
          }
        }
      }
    }.frame(height: height).frame(maxWidth: 640)
      .accessibilityElement(children: .contain).accessibilityLabel("The crew")
  }

  private func node(_ m: RoomMember, faded: Bool) -> some View {
    let on = selected == m.id
    return Button { selected = on ? nil : m.id } label: {
      HStack(spacing: 7) {
        RoomFaceMac(member: m).frame(width: 18, height: 14)
        VStack(alignment: .leading, spacing: 0) {
          Text(m.name).font(.ui(size: 12, weight: .medium)).lineLimit(1)
          if let until = m.waits {
            RoomWait(until: until, prefix: "").font(.ui(size: 10)).foregroundStyle(Theme.dim).lineLimit(1)
          }
        }
        Spacer(minLength: 0)
        if m.busy { Motion(.ring) }
        if m.state == "failed" { Circle().fill(Theme.red).frame(width: 7, height: 7) }
        if let mark = m.placeMark { Image(systemName: mark.icon).font(.ui(size: 9)).foregroundStyle(Theme.dim) }
      }
      .padding(.horizontal, 10)
      .opacity(faded ? 0.35 : 1)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      // Solid underneath, so a faded box still hides the line behind it.
      .background(Theme.paper.opacity(on ? 0.14 : Look.dial && active.contains(m.id) ? 0.13 : 0.07), in: RoundedRectangle(cornerRadius: 11))
      .background(Look.page, in: RoundedRectangle(cornerRadius: 11))
      .overlay(RoundedRectangle(cornerRadius: 11).strokeBorder(on ? Theme.orange : Theme.paper.opacity(Look.dial && active.contains(m.id) ? 0.55 : m.role == "lead" ? 0.28 : 0.09), lineWidth: 1))
      .contentShape(Rectangle())
    }
    .onHover { hovered = $0 ? m.id : hovered == m.id ? nil : hovered }
    .help([m.roleName, m.doing ?? m.job, m.placeMark?.name].compactMap(\.self).filter { !$0.isEmpty }.joined(separator: " · "))
    .accessibilityLabel("\(m.name), \(m.roleName), \(m.stateWords)")
    .accessibilityHint(on ? "Shows everybody's messages again" : "Shows only their messages")
    .accessibilityAddTraits(on ? .isSelected : [])
  }

  private func spots(_ columns: [[RoomMember]], size: CGSize, box: CGSize) -> [String: CGPoint] {
    var out: [String: CGPoint] = [:]
    for (c, column) in columns.enumerated() {
      let x = c == 0 ? box.width / 2 : c == 1 ? size.width / 2 : size.width - box.width / 2
      let tall = CGFloat(column.count) * box.height + CGFloat(max(0, column.count - 1)) * Self.gap
      for (i, m) in column.enumerated() {
        out[m.id] = CGPoint(x: x, y: (size.height - tall) / 2 + box.height / 2 + CGFloat(i) * (box.height + Self.gap))
      }
    }
    return out
  }

  /// The journal's curve: leaves the side that faces the other box and arrives level.
  static func curve(_ a: CGPoint, _ b: CGPoint, width: CGFloat) -> Path {
    let side: CGFloat = b.x >= a.x ? 1 : -1
    let from = CGPoint(x: a.x + side * width / 2, y: a.y), to = CGPoint(x: b.x - side * width / 2, y: b.y)
    let k = side * max(24, abs(to.x - from.x) * 0.5)
    var p = Path()
    p.move(to: from)
    p.addCurve(to: to, control1: CGPoint(x: from.x + k, y: from.y), control2: CGPoint(x: to.x - k, y: to.y))
    return p
  }

  private func travel(_ spots: [String: CGPoint], width: CGFloat) -> [Path] {
    guard let spoke, let lead, let hub = spots[lead.id] else { return [] }
    if spoke.from == lead.id {
      let to = spoke.to.isEmpty ? members.map(\.id).filter { $0 != lead.id } : spoke.to.filter { $0 != lead.id }
      return to.compactMap { spots[$0] }.map { Self.curve(hub, $0, width: width) }
    }
    return spots[spoke.from].map { [Self.curve($0, hub, width: width)] } ?? []
  }
}

/// A member's creature; you are a small person.
struct RoomFaceMac: View {
  let member: RoomMember?
  var body: some View {
    if let member, member.role != "owner" { Face(kind: member.kind) }
    else { Image(systemName: "person.fill").resizable().scaledToFit().foregroundStyle(Theme.paper.opacity(0.85)) }
  }
}
