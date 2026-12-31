import SwiftUI

/// The board: the owner's wishes as cards, then ideas, what can be looked at and what was borrowed.
struct RoomBoardPane: View {
  @Environment(Desk.self) var d
  @Environment(\.onSheet) private var onSheet
  let session: RoomSession
  @State private var wish = ""
  @State private var editing: String?
  @State private var newWords = ""
  @State private var allDone = false
  @State private var showParked = false

  var open: Bool { session.room?.state.ended == false }

  var body: some View {
    VStack(spacing: 0) {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 8) {
        if open {
          wishField
        }
        column("now", "Now", empty: "Nothing is being built right now.")
        column("next", "Next", empty: "Your next wish lands here.")
        if !session.column("check").isEmpty { column("check", "Check") }
        if !session.column("done").isEmpty { column("done", "Done") }
        extras
        if !onSheet, let room = session.room, !room.state.ended, room.state != .finishing {
          Button("We are done") { d.finishRoom(session) }.font(.ui(size: 12.5, weight: .medium)).foregroundStyle(Theme.dim)
            .frame(maxWidth: .infinity, minHeight: 36).contentShape(Rectangle()).padding(.top, 10)
        }
      }.padding(14)
    }.scrollIndicators(.never)
      if onSheet, let room = session.room, !room.state.ended, room.state != .finishing {
        Button("We are done") { d.finishRoom(session) }.buttonStyle(DarkPill(height: 50)).padding(.horizontal, 14).padding(.vertical, 14)
      }
    }
  }

  var wishField: some View {
    TextField("Add a wish", text: $wish).textFieldStyle(.plain).padding(.horizontal, 14).frame(height: 36).card(18)
      .onSubmit(add).accessibilityLabel("Add a wish to Next")
  }
  /// What is not a column.
  @ViewBuilder var extras: some View {
    parked
    ideas
    results
    reused
  }

  private func add() {
    let words = wish.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !words.isEmpty else { return }
    Task { if await session.change(RoomCardChange(add: .init(words: words))), wish.trimmingCharacters(in: .whitespacesAndNewlines) == words { wish = "" } }
  }
  private func change(_ change: RoomCardChange) { Task { await session.change(change) } }

  func drop(_ ids: [String], column: String, before: String?) -> Bool {
    guard open, let id = ids.first, id != before, session.cards.contains(where: { $0.id == id }) else { return false }
    change(RoomCardChange(id: id, move: .init(column: column, before: before)))
    return true
  }

  private func title(_ text: String) -> some View {
    Text(text).font(.ui(size: 11.5)).foregroundStyle(Theme.dim).padding(.top, 14).padding(.leading, 4)
      .frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
  }

  /// Every column takes drops: on a card to go before it, on its name to go to the end.
  @ViewBuilder private func column(_ id: String, _ name: String, empty: String = "") -> some View {
    let cards = session.column(id)
    title(cards.isEmpty ? name : "\(name)  \(cards.count)").contentShape(Rectangle())
      .dropDestination(for: String.self) { ids, _ in drop(ids, column: id, before: nil) }
    if cards.isEmpty {
      Text(empty.isEmpty ? "Drop a card here" : empty).font(.ui(size: 11.5)).foregroundStyle(Theme.dim.opacity(0.7))
        .frame(maxWidth: .infinity, minHeight: 22, alignment: .leading).padding(.leading, 4).contentShape(Rectangle())
        .dropDestination(for: String.self) { ids, _ in drop(ids, column: id, before: nil) }
    }
    ForEach(id == "done" && !allDone ? Array(cards.prefix(3)) : cards) { c in
      card(c).draggable(c.id).dropDestination(for: String.self) { ids, _ in drop(ids, column: id, before: c.id) }
    }
    if id == "done" && cards.count > 3 {
      Button(allDone ? "Show less" : "All \(cards.count) done") { allDone.toggle() }.font(.ui(size: 12)).foregroundStyle(Theme.dim).padding(.leading, 4)
    }
  }

  /// Put away: one line until asked.
  @ViewBuilder private var parked: some View {
    let cards = session.column("parked")
    if !cards.isEmpty {
      Button { showParked.toggle() } label: {
        HStack(spacing: 5) {
          title("Parked  \(cards.count)").fixedSize()
          Image(systemName: "chevron.right").font(.ui(size: 8)).rotationEffect(.degrees(showParked ? 90 : 0))
            .foregroundStyle(Theme.dim).padding(.top, 14)
          Spacer()
        }.contentShape(Rectangle())
      }.dropDestination(for: String.self) { ids, _ in drop(ids, column: "parked", before: nil) }
      if showParked {
        ForEach(cards) { c in
          card(c).draggable(c.id).dropDestination(for: String.self) { ids, _ in drop(ids, column: "parked", before: c.id) }
        }
      }
    }
  }

  private func name(_ id: String) -> String { session.member(id)?.name ?? id }

  func card(_ c: RoomCard) -> some View {
    BoardCard(open: open, next: c.column == "next", current: c.column == "now", words: c.words) {
      change(RoomCardChange(id: c.id, now: true))
    } top: {
      if editing == c.id {
        TextField("Your words", text: $newWords).textFieldStyle(.plain)
          .onSubmit {
            let words = newWords.trimmingCharacters(in: .whitespacesAndNewlines)
            editing = nil
            if !words.isEmpty && words != c.words { change(RoomCardChange(id: c.id, words: words)) }
          }.onExitCommand { editing = nil }
      } else {
        Text(c.words).foregroundStyle(c.column == "done" ? Theme.dim : Theme.paper).frame(maxWidth: .infinity, alignment: .leading)
      }
    } bottom: {
      let who = session.tasks.filter { c.taskIds.contains($0.id) }.map { name($0.member) }
      if c.column == "done" {
        Label(c.proof ?? "No proof given", systemImage: "checkmark.seal").font(.ui(size: 11.5)).foregroundStyle(c.proof == nil ? Theme.yellow : Theme.green)
      }
      if c.column == "parked", let why = c.why { Text(why).font(.ui(size: 11.5)).foregroundStyle(Theme.dim) }
      if !who.isEmpty && ["now", "check"].contains(c.column) {
        HStack(spacing: 6) {
          if c.column == "now" { Motion(.dots) }
          Text(who.joined(separator: ", ")).font(.ui(size: 11.5)).foregroundStyle(Theme.dim)
        }
      }
    } menu: {
      actions(c)
    }
  }

  @ViewBuilder private func actions(_ c: RoomCard) -> some View {
    let list = session.column(c.column)
    let at = list.firstIndex { $0.id == c.id } ?? 0
    if ["next", "parked"].contains(c.column) { Button("Do this now") { change(RoomCardChange(id: c.id, now: true)) } }
    if at > 0 { Button("Move up") { change(RoomCardChange(id: c.id, move: .init(column: c.column, before: list[at - 1].id))) } }
    if at < list.count - 1 {
      Button("Move down") { change(RoomCardChange(id: c.id, move: .init(column: c.column, before: at + 2 < list.count ? list[at + 2].id : nil))) }
    }
    Button("Edit words") { newWords = c.words; editing = c.id }
    if c.column == "parked" || c.column == "done" { Button("Back to Next") { change(RoomCardChange(id: c.id, move: .init(column: "next"))) } }
    else { Button("Park") { change(RoomCardChange(id: c.id, move: .init(column: "parked"))) } }
    Divider()
    Button("Remove…", role: .destructive) {
      d.ask("Remove this card?\n“\(c.words)” leaves the board for good.") { change(RoomCardChange(id: c.id, remove: true)) }
    }
  }

  @ViewBuilder private var ideas: some View {
    if !session.ideas.isEmpty {
      title("Ideas")
      ForEach(session.ideas) { idea in
        VStack(alignment: .leading, spacing: 6) {
          Text(idea.title).foregroundStyle(idea.state == "new" ? Theme.paper : Theme.dim)
          if idea.state == "new" {
            if !idea.why.isEmpty { Text(idea.why).font(.ui(size: 12)).foregroundStyle(Theme.dim) }
            HStack(spacing: 6) {
              ForEach(["yes", "later", "no"], id: \.self) { answer in
                Button(answer.capitalized) { Task { await session.answer(idea, answer) } }.modifier(IdeaPill(main: answer == "yes")).accessibilityLabel("\(answer): \(idea.title)")
              }
              Spacer()
              Text(name(idea.from)).font(.ui(size: 11)).foregroundStyle(Theme.dim)
            }
          } else {
            Text(idea.state.capitalized).font(.ui(size: 11)).foregroundStyle(idea.state == "yes" ? Theme.green : Theme.dim)
          }
        }.padding(11).frame(maxWidth: .infinity, alignment: .leading).card(12)
      }
    }
  }

  @ViewBuilder private var results: some View {
    if !session.results.isEmpty {
      title("See it")
      ForEach(session.results) { r in
        VStack(alignment: .leading, spacing: 6) {
          Text(r.title).fontWeight(.medium)
          if !r.note.isEmpty { Text(r.note).font(.ui(size: 12)).foregroundStyle(Theme.dim) }
          if let image = r.image {
            HStack(alignment: .top, spacing: 6) {
              if let before = r.before { RoomPictureMac(room: session.id, ref: before, label: "Before") }
              RoomPictureMac(room: session.id, ref: image, label: r.before == nil ? r.title : "After")
            }
          }
          if let proof = r.proof, !proof.isEmpty { Label(proof, systemImage: "checkmark.seal").font(.ui(size: 11.5)).foregroundStyle(Theme.green) }
          if let link = r.open, let url = URL(string: link), ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
            Link("Open it", destination: url).font(.ui(size: 12)).foregroundStyle(Theme.blue)
          }
        }.padding(11).frame(maxWidth: .infinity, alignment: .leading).card(12)
      }
    }
  }

  @ViewBuilder private var reused: some View {
    if !session.reused.isEmpty {
      title("Reused")
      ForEach(session.reused) { item in
        HStack(alignment: .firstTextBaseline) {
          VStack(alignment: .leading, spacing: 1) {
            Text(item.name)
            Text(item.what).font(.ui(size: 11.5)).foregroundStyle(Theme.dim)
          }
          Spacer()
          Text(item.licence.isEmpty ? "licence unknown" : item.licence).font(.ui(size: 11)).foregroundStyle(item.licence.isEmpty ? Theme.yellow : Theme.dim)
        }.padding(.horizontal, 4).help(item.url)
      }
    }
  }
}

/// The board as the main thing, with the chat beside it.
struct RoomLiveBoard: View {
  let session: RoomSession
  var body: some View { RoomBoardPane(session: session).stage }
}
extension RoomBoardPane { var stage: some View { Stage(pane: self) } }

/// One wish. "Do this now" shows only under the pointer or the keyboard; its place is kept, so nothing moves.
private struct BoardCard<Top: View, Bottom: View, Actions: View>: View {
  @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
  let open: Bool, next: Bool
  var current = false
  let words: String
  @Environment(\.onSheet) private var onSheet
  let now: () -> Void
  @ViewBuilder let top: () -> Top
  @ViewBuilder let bottom: () -> Bottom
  @ViewBuilder let menu: () -> Actions
  @State private var hover = false
  @FocusState private var focus: Bool
  var body: some View {
    let shown = hover || focus || voiceOver
    VStack(alignment: .leading, spacing: 5) {
      HStack(alignment: .top, spacing: 6) {
        top()
        if open && next {
          Button(action: now) {
            Image(systemName: "arrow.up.circle.fill").font(.ui(size: 15)).foregroundStyle(Theme.orange)
              .frame(width: 18, height: 16).contentShape(Rectangle())
          }.focused($focus).opacity(shown ? 1 : 0.001).help("Do this now").accessibilityLabel("Do this now: " + words)
        }
        if open {
          Menu { menu() } label: { Image(systemName: "ellipsis").foregroundStyle(Theme.dim) }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize().accessibilityLabel("Actions for \(words)")
        }
      }
      bottom()
    }.padding(.horizontal, 11).padding(.vertical, 10).frame(maxWidth: .infinity, alignment: .leading)
      .foregroundStyle(Theme.paper)
      .environment(\.colorScheme, .dark)
      .modifier(CardBack(plain: onSheet && current)).contentShape(Rectangle())
      .contextMenu { if open { menu() } }.onHover { hover = $0 }
  }
}

/// A picture the room made, from its own server. Web addresses are not fetched by themselves.
private struct RoomPictureMac: View {
  let room: String, ref: String, label: String
  @State private var image: NSImage?
  var body: some View {
    Group {
      if ref.hasPrefix("demo:") { RoomDemoPicture(after: ref == "demo:after") }
      else if let image { Image(nsImage: image).resizable().scaledToFit() }
      else {
        Label("Picture", systemImage: "photo").font(.ui(size: 11.5)).foregroundStyle(Theme.dim)
          .frame(maxWidth: .infinity, minHeight: 70).background(Color.black)
          .task(id: ref) {
            if let data = try? await RoomsHost.client()?.roomFile(room: room, ref: ref) { image = NSImage(data: data) }
          }
      }
    }.clipShape(RoundedRectangle(cornerRadius: 10)).accessibilityElement(children: .ignore).accessibilityLabel(label).accessibilityAddTraits(.isImage)
  }
}

/// The card being built has its own ground; all others are the usual soft card.
private struct CardBack: ViewModifier {
  let plain: Bool
  func body(content: Content) -> some View {
    if plain { content.background(Dial.raised, in: RoundedRectangle(cornerRadius: 12)) } else { content.card(12) }
  }
}

/// Yes is the main one in the panel; elsewhere the usual chip.
private struct IdeaPill: ViewModifier {
  let main: Bool
  @Environment(\.onSheet) private var onSheet
  func body(content: Content) -> some View {
    if onSheet { content.buttonStyle(DarkPill(height: 32, soft: !main, wide: false)) } else { content.chip() }
  }
}
