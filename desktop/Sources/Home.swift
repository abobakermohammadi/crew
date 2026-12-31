import SwiftUI

extension View {
  func card(_ r: CGFloat = 18) -> some View {
    background(Theme.cardFill, in: RoundedRectangle(cornerRadius: r)).overlay(
      RoundedRectangle(cornerRadius: r).strokeBorder(Theme.cardLine, lineWidth: 1))
  }
  func chip() -> some View {
    font(.ui(size: 13, weight: .medium)).padding(.horizontal, 13).padding(.vertical, 8)
      .background(Theme.cardFill, in: Capsule()).overlay(Capsule().strokeBorder(Theme.cardLine, lineWidth: 1))
  }
}
struct Heading: View {
  @Environment(Desk.self) var d
  let title: String
  init(_ title: String) { self.title = title }
  var body: some View {
    Text(d.cli ? title.uppercased() : title).font(
      .ui(size: d.cli ? 15 : 22, weight: .semibold, design: d.cli ? .monospaced : .rounded)
    ).padding(.top, 12)
  }
}
struct Meter: View {
  var title: String, value: String, amount: Double?
  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack {
        Text(title).lineLimit(1)
        Spacer()
        Text(value).foregroundStyle(Theme.supporting).lineLimit(1)
      }.font(.ui(size: 13, weight: .medium)).minimumScaleFactor(0.75)
      GeometryReader { g in
        Capsule().fill(Theme.paper.opacity(0.14)).overlay(alignment: .leading) {
          if let amount {
            Capsule().fill(amount >= 85 ? Theme.orange : Theme.supporting).frame(
              width: g.size.width * min(1, max(0, amount / 100)))
          }
        }
      }.frame(height: 4)
    }.accessibilityElement(children: .combine)
  }
}
struct SessionRow: View {
  @Environment(Desk.self) var d
  let a: Agent
  var compact = false
  var body: some View {
    Button {
      d.open(a.id)
    } label: {
      HStack(spacing: 16) {
        if a.isChief { Bot(size: 32) } else { Face(kind: a.kind).frame(width: compact ? 24 : 35).accessibilityLabel(a.tool) }
        VStack(alignment: .leading, spacing: 5) {
          Text(a.isChief ? d.bot : a.title).fontWeight(.medium).lineLimit(1)
          if !compact {
            Text(a.doing.isEmpty ? a.state.label : a.doing).foregroundStyle(Theme.supporting).font(
              .ui(size: 14, design: d.cli ? .monospaced : .default)
            ).lineLimit(1)
          }
        }
        Spacer()
        Text(compact ? a.state.label : [a.account, a.project].compactMap { $0 }.joined(separator: " · ")).font(.ui(size: 12.5)).foregroundStyle(Theme.supporting)
        Circle().fill(a.state.color).frame(width: 7, height: 7)
      }.padding(.vertical, 4).contentShape(Rectangle())
    }.accessibilityLabel("\(a.tool), \(a.title), \(a.state.label), \(a.doing)")
  }
}
struct Requests: View {
  @Environment(Desk.self) var d
  let requests: [Approval]
  var stacked = false
  /// Held by id, so a new request never slides under a click meant for another.
  @State private var held: String?

  var body: some View {
    let visible = d.shelf.visible(requests)
    let count = requests.count - visible.count
    if !requests.isEmpty {
      VStack(alignment: .leading, spacing: 10) {
        if stacked, !visible.isEmpty {
          let position = visible.firstIndex { $0.id == held } ?? 0
          let current = visible[position]
          HStack {
            Text("Needs you").fontWeight(.semibold)
            Spacer()
            if visible.count > 1 {
              Button("\(position + 1) of \(visible.count) ›") { held = visible[(position + 1) % visible.count].id }.foregroundStyle(Theme.supporting)
            }
          }
          Request(a: current, full: d.expandedRequest == current.id, digits: true).id(current.id)
        } else {
          ForEach(visible) { Request(a: $0) }
        }
        if count > 0 {
          Button("\(count) put aside · Show") {
            held = requests.first { !visible.contains($0) }?.id
            d.shelf.show(requests)
          }.font(.ui(size: 12.5)).foregroundStyle(Theme.supporting)
        }
      }.onChange(of: visible.map(\.id), initial: true) { _, ids in
        if !ids.contains(held ?? "") { held = ids.first }
      }
    }
  }
}
