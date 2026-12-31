import SwiftUI

/// Three sizes for every card beside the chat.
enum CardSize: String, CaseIterable {
  case line, normal, big
  var bigger: CardSize { self == .line ? .normal : .big }
  var smaller: CardSize { self == .big ? .normal : .line }
  /// A click on the title: one size on, and after the biggest the smallest.
  var next: CardSize { self == .big ? .line : bigger }
}

/// The owner's sizes, order and column width, kept in the app's settings.
@MainActor @Observable final class CardLayout {
  nonisolated static let widths: ClosedRange<CGFloat> = 220...460
  private(set) var sizes = [String: String]()
  private(set) var order = [String]()
  /// 0: the normal width.
  private(set) var width: CGFloat = 0
  @ObservationIgnored private var store: UserDefaults?

  func start(_ store: UserDefaults?) {
    self.store = store
    guard let store else { return }
    sizes = store.dictionary(forKey: "cardSizes") as? [String: String] ?? [:]
    order = store.stringArray(forKey: "cardOrder") ?? []
    width = store.double(forKey: "cardWidth")
  }

  func size(_ card: ChatCard) -> CardSize { sizes[card.rawValue].flatMap(CardSize.init) ?? .normal }

  func set(_ card: ChatCard, _ size: CardSize) {
    sizes[card.rawValue] = size == .normal ? nil : size.rawValue
    store?.set(sizes, forKey: "cardSizes")
  }

  func sorted(_ cards: [ChatCard]) -> [ChatCard] { Self.full(order).filter(cards.contains) }

  /// A dragged card takes the place of the one it is dropped on.
  func move(_ card: ChatCard, onto other: ChatCard) {
    var all = Self.full(order)
    guard card != other, let from = all.firstIndex(of: card), let to = all.firstIndex(of: other) else { return }
    all.remove(at: from)
    all.insert(card, at: to)
    order = all.map(\.rawValue)
    store?.set(order, forKey: "cardOrder")
  }

  /// Every card once: the saved ones first, unknown names dropped, new cards at the end.
  nonisolated static func full(_ saved: [String]) -> [ChatCard] {
    var all = [ChatCard]()
    for card in saved.compactMap(ChatCard.init) + ChatCard.allCases where !all.contains(card) { all.append(card) }
    return all
  }

  func pull(to points: CGFloat) {
    width = min(Self.widths.upperBound, max(Self.widths.lowerBound, points))
    store?.set(Double(width), forKey: "cardWidth")
  }
  func normalWidth() {
    width = 0
    store?.set(0.0, forKey: "cardWidth")
  }

  /// The width on screen; the column gives way before the chat does. nil: no room for it at all.
  nonisolated static func shown(wanted: CGFloat, room: CGFloat) -> CGFloat? {
    room < widths.lowerBound ? nil : min(wanted, room)
  }
  var wanted: CGFloat { width > 0 ? width : ActivityCards.width }
}
