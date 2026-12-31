import SwiftUI

/// Who works on which card: only what the room really recorded.
struct RoomLink: Equatable, Identifiable {
  let member: String, card: String
  /// Being built now, not only looked over.
  let building: Bool
  var id: String { member + ">" + card }

  static func of(cards: [RoomCard], tasks: [RoomTask], members: [RoomMember]) -> [RoomLink] {
    let known = Set(members.filter { $0.role != "owner" }.map(\.id))
    var seen = Set<String>()
    return cards.filter { $0.column == "now" || $0.column == "check" }.flatMap { card in
      tasks.filter { card.taskIds.contains($0.id) && known.contains($0.member) }
        .map { RoomLink(member: $0.member, card: card.id, building: card.column == "now") }
    }.filter { seen.insert($0.id).inserted }
  }
}

/// Where the crew and the cards are, so the lines can find them.
private struct StageSpots: PreferenceKey {
  static var defaultValue: [String: Anchor<CGRect>] { [:] }
  static func reduce(value: inout [String: Anchor<CGRect>], nextValue: () -> [String: Anchor<CGRect>]) { value.merge(nextValue()) { $1 } }
}
extension View {
  fileprivate func spot(_ id: String) -> some View { anchorPreference(key: StageSpots.self, value: .bounds) { [id: $0] } }
}

/// From a member down to a card. Both ends move with what they hold.
private struct StageCurve: Shape {
  var from: CGPoint, to: CGPoint
  var animatableData: AnimatablePair<CGPoint.AnimatableData, CGPoint.AnimatableData> {
    get { .init(from.animatableData, to.animatableData) }
    set { from.animatableData = newValue.first; to.animatableData = newValue.second }
  }
  func path(in rect: CGRect) -> Path {
    var p = Path()
    let k = (to.y - from.y) * 0.55
    p.move(to: from)
    p.addCurve(to: to, control1: .init(x: from.x, y: from.y + k), control2: .init(x: to.x, y: to.y - k))
    return p
  }
}

private struct StageLine: View {
  let from: CGPoint, to: CGPoint, color: Color, width: CGFloat
  @Environment(\.accessibilityReduceMotion) private var still
  @State private var drawn = false
  var body: some View {
    StageCurve(from: from, to: to).trim(from: 0, to: drawn || still ? 1 : 0)
      .stroke(color, style: .init(lineWidth: width, lineCap: .round))
      .onAppear { withAnimation(.easeInOut(duration: 0.45)) { drawn = true } }
  }
}

/// The living board: the crew on top, a line from each to the card in hand, what was just said above who said it.
extension RoomBoardPane {
  struct Stage: View {
    @Environment(Desk.self) private var d
    @Environment(\.accessibilityReduceMotion) private var still
    @Namespace private var moves
    let pane: RoomBoardPane
    @State private var said: RoomMessage?
    @State private var hovered: String?

    private var session: RoomSession { pane.session }
    private var members: [RoomMember] { (session.room?.members ?? []).filter { $0.role != "owner" } }

    var body: some View {
      let links = RoomLink.of(cards: session.cards, tasks: session.tasks, members: members)
      VStack(spacing: 0) {
        ScrollView {
          VStack(alignment: .leading, spacing: 0) {
            crew(Set(links.map(\.member))).padding(.top, 54).padding(.bottom, 62)
            HStack(alignment: .top, spacing: 18) {
              column("now", "Now", links)
              column("check", "Being checked", links)
              column("next", "Next", links)
              column("done", "Done", links)
            }
            VStack(alignment: .leading, spacing: 8) { pane.extras }.frame(maxWidth: 520, alignment: .leading).padding(.top, 14)
          }
          .padding(.horizontal, 30).padding(.bottom, 24).frame(maxWidth: 1180).frame(maxWidth: .infinity)
          // The lines run behind the cards, the words above everything.
          .backgroundPreferenceValue(StageSpots.self) { spots in GeometryReader { geo in lines(spots, geo, links) } }
          .overlayPreferenceValue(StageSpots.self) { spots in GeometryReader { geo in over(spots, geo) }.allowsHitTesting(false) }
          .animation(still ? nil : .spring(duration: 0.5, bounce: 0.12), value: session.cards)
        }.scrollIndicators(.never)
        if pane.open { pane.wishField.padding(.horizontal, 30).padding(.vertical, 18).frame(maxWidth: 1180) }
      }
      .task(id: session.spokeSerial) {
        guard session.spokeSerial > 0, let new = session.spoke, new.kind != "system" else { return }
        withAnimation(still ? nil : .easeOut(duration: 0.2)) { said = new }
        try? await Task.sleep(for: .seconds(6))
        guard !Task.isCancelled else { return }
        withAnimation(still ? nil : .easeIn(duration: 0.2)) { said = nil }
      }
      .onDisappear { d.roomPick = nil }
    }

    private func crew(_ atWork: Set<String>) -> some View {
      HStack(spacing: 14) {
        ForEach(members) { m in tile(m, on: atWork.contains(m.id) || said?.from == m.id) }
      }.frame(maxWidth: .infinity).accessibilityElement(children: .contain).accessibilityLabel("The crew")
    }

    private func tile(_ m: RoomMember, on: Bool) -> some View {
      let picked = d.roomPick == m.id
      return Button { d.roomPick = picked ? nil : m.id } label: {
        VStack(spacing: 8) {
          Face(kind: m.kind, color: Self.own(m.kind)).frame(width: 36, height: 24).opacity(m.waits == nil ? 1 : 0.4)
          Group {
            if let until = m.waits { RoomWait(until: until, prefix: "") } else { Text(m.name) }
          }.font(.ui(size: 12)).foregroundStyle(on || picked ? Theme.paper : Theme.dim).lineLimit(1).minimumScaleFactor(0.8)
        }
        .padding(.horizontal, 6).frame(maxWidth: 92, minHeight: 72)
        .background(on ? Dial.raised : Theme.cardFill, in: RoundedRectangle(cornerRadius: 16)).background(Look.page, in: RoundedRectangle(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(picked ? Theme.paper.opacity(0.75) : m.state == "failed" ? Theme.red : on ? Theme.paper.opacity(0.35) : Theme.cardLine, lineWidth: 1))
        .overlay(alignment: .topTrailing) { if m.busy { Motion(.ring).scaleEffect(0.8).padding(6) } }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain).spot("m:" + m.id).onHover { hovered = $0 ? m.id : hovered == m.id ? nil : hovered }
      .help([m.roleName, m.doing ?? m.job, m.placeMark?.name].compactMap(\.self).filter { !$0.isEmpty }.joined(separator: ", "))
      .accessibilityLabel("\(m.name), \(m.roleName), \(m.stateWords)")
      .accessibilityHint(picked ? "Shows everybody's messages again" : "Shows only their messages")
      .accessibilityAddTraits(picked ? .isSelected : [])
    }

    private func column(_ id: String, _ name: String, _ links: [RoomLink]) -> some View {
      let cards = session.column(id)
      return VStack(alignment: .leading, spacing: 10) {
        Text("\(name)  \(cards.count)").font(.ui(size: 12.5)).foregroundStyle(Theme.dim).monospacedDigit().lineLimit(1)
          .frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
        ForEach(id == "done" ? Array(cards.prefix(6)) : cards) { c in
          pane.card(c).background(Look.page, in: RoundedRectangle(cornerRadius: 12))
            .overlay { if links.contains(where: { $0.card == c.id }) { RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.paper.opacity(0.4), lineWidth: 1) } }
            .spot("c:" + c.id)
            .matchedGeometryEffect(id: c.id, in: moves)
            .draggable(c.id).dropDestination(for: String.self) { ids, _ in pane.drop(ids, column: id, before: c.id) }
        }
        if id == "done" && cards.count > 6 { Text("and \(cards.count - 6) more").font(.ui(size: 12)).foregroundStyle(Theme.dim) }
      }
      .frame(maxWidth: .infinity, minHeight: 150, alignment: .top).contentShape(Rectangle())
      .dropDestination(for: String.self) { ids, _ in pane.drop(ids, column: id, before: nil) }
    }

    private func lines(_ spots: [String: Anchor<CGRect>], _ geo: GeometryProxy, _ links: [RoomLink]) -> some View {
      let lit = hovered ?? d.roomPick
      return ZStack(alignment: .topLeading) {
        ForEach(links) { link in
          if let a = spots["m:" + link.member].map({ geo[$0] }), let b = spots["c:" + link.card].map({ geo[$0] }) {
            StageLine(from: .init(x: a.midX, y: a.maxY), to: .init(x: b.midX, y: b.minY), color: color(link.member, building: link.building), width: link.building ? 1.5 : 1)
              .opacity(lit == nil || lit == link.member ? 1 : 0.2)
          }
        }
      }
    }

    @ViewBuilder private func over(_ spots: [String: Anchor<CGRect>], _ geo: GeometryProxy) -> some View {
      ZStack(alignment: .topLeading) {
        RoomDots(paths: said.map { talk($0, spots, geo) } ?? [], serial: session.spokeSerial)
        if let said, let at = spots["m:" + said.from].map({ geo[$0] }) {
          let room = min(300, geo.size.width - 24)
          Text(said.text.split(whereSeparator: \.isNewline).first.map(String.init) ?? "")
            .font(.ui(size: 12.5)).foregroundStyle(Theme.paper).lineLimit(1).padding(.horizontal, 12).frame(height: 30)
            .background(Dial.raised, in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.cardLine, lineWidth: 1))
            .frame(width: room)
            .position(x: min(max(at.midX, room / 2 + 12), geo.size.width - room / 2 - 12), y: at.minY - 24)
            .transition(.asymmetric(insertion: .opacity, removal: .identity)).id(said.id)
        }
      }
    }

    private func color(_ id: String, building: Bool) -> Color {
      guard building else { return Theme.paper.opacity(0.45) }
      return session.member(id).map { Self.own($0.kind) } ?? Theme.paper
    }
    /// Each tool's own colour, here only: it tells whose line goes where.
    static func own(_ kind: AgentKind) -> Color {
      switch kind {
      case .claude: Color(red: 0.851, green: 0.467, blue: 0.341)
      case .antigravity: Color(red: 0.357, green: 0.608, blue: 0.941)
      default: Theme.paper.opacity(0.9)
      }
    }

    /// Below the crew, from who spoke to whom it was for.
    private func talk(_ m: RoomMessage, _ spots: [String: Anchor<CGRect>], _ geo: GeometryProxy) -> [Path] {
      guard let a = spots["m:" + m.from].map({ geo[$0] }) else { return [] }
      let to = m.to.isEmpty ? members.map(\.id) : m.to
      return to.filter { $0 != m.from }.compactMap { id in
        spots["m:" + id].map { geo[$0] }.map { b in
          var p = Path()
          p.move(to: .init(x: a.midX, y: a.maxY))
          p.addCurve(to: .init(x: b.midX, y: b.maxY), control1: .init(x: a.midX, y: a.maxY + 26), control2: .init(x: b.midX, y: b.maxY + 26))
          return p
        }
      }
    }
  }
}
