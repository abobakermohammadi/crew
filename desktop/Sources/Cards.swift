import SwiftUI

enum ChatCard: String, CaseIterable { case space, limits, mac, working, todo }

/// Small floating cards beside a chat: only what has something to show, never over the words.
struct ActivityCards: View {
  static var width: CGFloat { Look.s(300) }
  @Environment(Desk.self) private var d
  @Environment(\.accessibilityReduceMotion) private var still
  let a: Agent
  /// What the page leaves for the column.
  var room = CardLayout.widths.upperBound
  @State private var pulledFrom: CGFloat?

  static func showing(_ a: Agent, _ d: Desk) -> [ChatCard] {
    ChatCard.allCases.filter { card in
      guard !d.hiddenCards.contains(card.rawValue) else { return false }
      switch card {
      case .space: return a.context != nil
      case .limits, .mac: return true
      case .working: return d.state.workers(of: a.id).contains { $0.state == .working }
      case .todo: return !(d.todos[a.id] ?? []).isEmpty
      }
    }
  }

  var body: some View {
    let layout = d.cardLayout
    let width = CardLayout.shown(wanted: layout.wanted, room: room) ?? CardLayout.widths.lowerBound
    let cards = layout.sorted(Self.showing(a, d))
    ScrollView {
      VStack(spacing: 12) {
        ForEach(cards, id: \.self) { card in
          let size = layout.size(card)
          CardFrame(card: card, name: name(card), size: size, width: width, value: value(card), bar: bar(card),
                    hide: { d.hiddenCards.insert(card.rawValue) }, open: { card == .limits ? (d.settings = .usage) : card == .mac ? (d.settings = .mac) : (d.lastInspector = .tasks, d.inspector = .tasks).0 }) {
            switch card {
            case .space: SpaceCard(a: a, size: size)
            case .limits: limits(big: size == .big)
            case .mac: machine(big: size == .big)
            case .working: working(big: size == .big)
            case .todo: todo(big: size == .big)
            }
          }
        }
      }.padding(.trailing, 16).padding(.vertical, 8)
        .animation(still ? nil : .easeInOut(duration: 0.2), value: layout.sizes)
        .animation(still ? nil : .easeInOut(duration: 0.2), value: layout.order)
    }.scrollIndicators(.never).frame(width: width + 16)
      .overlay(alignment: .leading) { edge(width) }
      .task { if d.logins.isEmpty { await d.loadLogins() } }
  }

  /// The left edge can be pulled; a double click puts it back.
  private func edge(_ width: CGFloat) -> some View {
    Color.clear.frame(width: 8).contentShape(Rectangle())
      .onHover { if $0 { NSCursor.resizeLeftRight.push() } else { NSCursor.pop() } }
      .gesture(DragGesture(minimumDistance: 1, coordinateSpace: .global)
        .onChanged { drag in
          let from = pulledFrom ?? width
          pulledFrom = from
          d.cardLayout.pull(to: from - drag.translation.width)
        }
        .onEnded { _ in pulledFrom = nil })
      .onTapGesture(count: 2) { d.cardLayout.normalWidth() }
      .accessibilityElement().accessibilityLabel("Width of the cards").accessibilityValue("\(Int(width)) points")
      .accessibilityAdjustableAction { d.cardLayout.pull(to: width + ($0 == .increment ? 40 : -40)) }
  }

  private func name(_ card: ChatCard) -> String {
    switch card {
    case .space: "Chat space"
    case .limits: "Limits"
    case .mac: "This Mac"
    case .working: "Working"
    case .todo: "To do"
    }
  }

  private var mac: MachineHealth? { d.liveHosts.first { $0.device == .mac } }
  private var accounts: [AccountLimit] { AccountLimit.all(d.limits, d.logins).filter { !$0.windows.isEmpty } }
  private var running: [Agent] { d.state.workers(of: a.id).filter { $0.state == .working } }
  private var spaceShare: Double? {
    let total = d.spaces[a.id]?.total ?? a.context.map { Double($0.used) }
    let size = d.spaces[a.id]?.max ?? a.context?.max.map { Double($0) }
    guard let total, let size, size > 0 else { return nil }
    return min(1, total / size)
  }

  /// The one number of a card drawn as a line.
  private func value(_ card: ChatCard) -> String? {
    switch card {
    case .space: spaceShare.map { "\(Int($0 * 100))%" }
    case .limits: accounts.map(\.worst).max().map { "\(Int($0))%" }
    case .mac: mac.map { h in h.hot ? "Hot" : HealthWords.lowStorage(h) ? "Low space" : HealthWords.fullMemory(h) ? "Memory full" : "Good" }
    case .working: "\(running.count)"
    case .todo: "\((d.todos[a.id] ?? []).filter { $0.state == "done" }.count) of \((d.todos[a.id] ?? []).count)"
    }
  }
  private func bar(_ card: ChatCard) -> Double? {
    switch card {
    case .space: spaceShare
    case .limits: accounts.map(\.worst).max().map { $0 / 100 }
    case .todo: (d.todos[a.id] ?? []).isEmpty ? nil : Double((d.todos[a.id] ?? []).filter { $0.state == "done" }.count) / Double(d.todos[a.id]?.count ?? 1)
    case .mac, .working: nil
    }
  }

  @ViewBuilder private func limits(big: Bool) -> some View {
    let all = accounts
    if all.isEmpty { Text("No reading yet").foregroundStyle(Theme.dim) }
    ForEach(all) { a in
      if big || a.label.isEmpty {
        // Big: every account with both windows.
        ForEach(a.windows.filter { ["5h", "week"].contains($0.name) }, id: \.name) { w in
          LimitBar(title: "\(a.title), \(UsageWords.name(w))", detail: Self.detail(w), used: w.used, mark: UsageWords.now(w))
        }
      } else if let w = a.windows.max(by: { $0.used < $1.used }) {
        // One line for each account: the window that ends first.
        LimitBar(title: a.title, detail: Self.detail(w), used: w.used, mark: UsageWords.now(w))
      }
    }
  }
  private static func detail(_ w: LimitWindow) -> String {
    "\(Int(w.used))%" + (UsageWords.when(w.resetsAt).isEmpty ? "" : ", " + UsageWords.when(w.resetsAt))
  }

  @ViewBuilder private func machine(big: Bool) -> some View {
    if let h = mac {
      let past = d.history[h.name] ?? []
      LazyVGrid(columns: [GridItem(.flexible(), alignment: .leading), GridItem(.flexible(), alignment: .leading)], alignment: .leading, spacing: 12) {
        number(h.diskFree.map(MachineHealth.size), "free space")
        number(h.memUsed.map(MachineHealth.size), "memory used", big ? past.map { ($0.at, $0.memory) } : nil)
        number(h.cpu.map { "\(Int($0))%" }, "processor", big ? past.map { ($0.at, $0.cpu) } : nil)
        number(h.heat.map { "\(Int($0))°" }, HealthWords.heat(h), big ? past.map { ($0.at, $0.heat) } : nil)
      }
    } else {
      Text("No reading yet").foregroundStyle(Theme.dim)
    }
  }
  private func number(_ value: String?, _ label: String, _ past: [(Date, Double?)]? = nil) -> some View {
    VStack(alignment: .leading, spacing: 1) {
      Text(value ?? "–").font(.system(size: Look.s(16), weight: .semibold)).monospacedDigit()
      Text(label).font(.system(size: Look.s(11.5))).foregroundStyle(Theme.dim)
      // The last ten minutes.
      if let past { Spark(points: past).stroke(Theme.supporting, lineWidth: 1.2).frame(height: Look.s(22)).accessibilityHidden(true) }
    }.accessibilityElement(children: .combine)
  }

  @ViewBuilder private func working(big: Bool) -> some View {
    ForEach(running) { w in
      Button { d.open(w.id) } label: {
        VStack(alignment: .leading, spacing: 2) {
          HStack(spacing: 9) {
            Motion(.ring)
            Text(w.title).lineLimit(1)
            Spacer(minLength: 6)
            // Only a start that was seen is counted from.
            if let from = d.liveStarts[w.id] ?? d.clock.since[w.id] {
              TimelineView(.everyMinute) { now in Text(WorkClock.length(from, now.date)).foregroundStyle(Theme.dim).monospacedDigit().fixedSize() }
            }
          }
          if big && !w.doing.isEmpty { Text(w.doing).foregroundStyle(Theme.dim).lineLimit(3).multilineTextAlignment(.leading) }
        }.frame(minHeight: 22).contentShape(Rectangle())
      }
    }
  }

  @ViewBuilder private func todo(big: Bool) -> some View {
    let items = d.todos[a.id] ?? []
    ForEach(big ? items[...] : items.prefix(8)) { item in
      HStack(alignment: .firstTextBaseline, spacing: 9) {
        Image(systemName: item.state == "done" ? "circle.fill" : item.state == "doing" ? "circle.dotted.circle" : "circle").font(.system(size: Look.s(10)))
        Text(item.text).fixedSize(horizontal: false, vertical: true)
      }.foregroundStyle(item.state == "done" ? Theme.dim : Theme.paper).accessibilityElement(children: .combine).accessibilityValue(item.state)
    }
    if !big && items.count > 8 { Text("\(items.count - 8) more").foregroundStyle(Theme.dim) }
  }
}

private struct CardFrame<Content: View>: View {
  @Environment(Desk.self) private var d
  let card: ChatCard
  let name: String
  let size: CardSize
  let width: CGFloat
  let value: String?
  let bar: Double?
  let hide: () -> Void
  let open: () -> Void
  @ViewBuilder let content: () -> Content
  @State private var hover = false
  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      title
      if size != .line { content() }
      else if let bar {
        GeometryReader { g in
          ZStack(alignment: .leading) {
            Capsule().fill(Theme.paper.opacity(0.1))
            Capsule().fill(card == .limits && bar >= 0.75 ? Color(red: 0.88, green: 0.66, blue: 0.29) : Theme.paper).frame(width: g.size.width * min(1, max(0, bar)))
          }
        }.frame(height: 4).accessibilityHidden(true)
      }
    }
      .font(.system(size: Look.s(12.5))).padding(14).frame(width: width, alignment: .leading)
      .background(Theme.raised.opacity(0.6), in: RoundedRectangle(cornerRadius: 16))
      .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(Theme.cardLine))
      .shadow(color: .black.opacity(0.25), radius: 10, y: 4)
      .contentShape(RoundedRectangle(cornerRadius: 16)).onTapGesture(perform: open)
      .overlay(alignment: .topTrailing) {
        HStack(spacing: 2) {
          control("minus", "Smaller", size != .line) { d.cardLayout.set(card, size.smaller) }
          control("plus", "Bigger", size != .big) { d.cardLayout.set(card, size.bigger) }
          control("xmark", "Put away", true, hide)
        }.opacity(hover ? 1 : 0.011).offset(x: 4, y: -8)
      }
      .onHover { hover = $0 }
      .dropDestination(for: String.self) { dropped, _ in
        guard let other = dropped.first.flatMap(ChatCard.init) else { return false }
        d.cardLayout.move(other, onto: card)
        return true
      }
      .contextMenu {
        Button("Bigger") { d.cardLayout.set(card, size.bigger) }.disabled(size == .big)
        Button("Smaller") { d.cardLayout.set(card, size.smaller) }.disabled(size == .line)
        Button("Put away", action: hide)
        if !d.hiddenCards.isEmpty { Button("Show all again") { d.hiddenCards = [] } }
      }
      .accessibilityElement(children: .contain).accessibilityLabel("\(name), \(size.rawValue) size")
      .accessibilityAction(named: "Bigger") { d.cardLayout.set(card, size.bigger) }
      .accessibilityAction(named: "Smaller") { d.cardLayout.set(card, size.smaller) }
      .accessibilityAction(named: "Put away", hide)
      .accessibilityAction(named: "Open in the side panel", open)
  }

  /// A click goes one size on, the arrows too, and by it the card is dragged.
  private var title: some View {
    HStack(spacing: 8) {
      Text(name).fontWeight(.semibold).lineLimit(1)
      Spacer(minLength: 0)
      if let value, size == .line || card == .mac { Text(value).foregroundStyle(Theme.dim).monospacedDigit().lineLimit(1) }
    }
    .contentShape(Rectangle())
    .onTapGesture { d.cardLayout.set(card, size.next) }
    .draggable(card.rawValue)
    .focusable()
    .onKeyPress(keys: [.upArrow, .rightArrow, .return]) { press in
      d.cardLayout.set(card, press.key == .return ? size.next : size.bigger)
      return .handled
    }
    .onKeyPress(keys: [.downArrow, .leftArrow]) { _ in
      d.cardLayout.set(card, size.smaller)
      return .handled
    }
    .accessibilityAddTraits(.isButton)
    .accessibilityAction { d.cardLayout.set(card, size.next) }
  }

  private func control(_ icon: String, _ label: String, _ on: Bool, _ go: @escaping () -> Void) -> some View {
    Button(action: go) {
      Image(systemName: icon).font(.system(size: Look.s(9), weight: .semibold)).foregroundStyle(on ? Theme.paper : Theme.dim)
        .frame(width: 20, height: 20).background(Theme.raised, in: Circle()).contentShape(Circle())
    }.help(label + " " + name).accessibilityLabel(label + " " + name).disabled(!on)
  }
}
