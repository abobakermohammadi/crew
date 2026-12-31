import SwiftUI

// Board assignment rule
func boardWorkers(column: String, taskIDs: [String], assignments: [String: String], crew: [String]) -> [String] {
    guard column == "now" || column == "check" else { return [] }
    let assigned = Set(taskIDs.compactMap { assignments[$0] })
    return crew.filter { assigned.contains($0) }
}
// End board assignment rule

private struct BoardSpots: PreferenceKey {
    static var defaultValue: [String: Anchor<CGRect>] { [:] }
    static func reduce(value: inout [String: Anchor<CGRect>], nextValue: () -> [String: Anchor<CGRect>]) {
        value.merge(nextValue()) { $1 }
    }
}

private struct BoardCurve: Shape {
    var start: CGPoint
    var end: CGPoint
    var edge: CGFloat
    var animatableData: AnimatablePair<CGPoint.AnimatableData, CGPoint.AnimatableData> {
        get { .init(start.animatableData, end.animatableData) }
        set { start.animatableData = newValue.first; end.animatableData = newValue.second }
    }
    func path(in rect: CGRect) -> Path {
        var line = Path()
        line.move(to: start)
        line.addCurve(to: CGPoint(x: edge, y: start.y + 24),
                      control1: CGPoint(x: start.x, y: start.y + 20),
                      control2: CGPoint(x: edge, y: start.y + 4))
        line.addLine(to: CGPoint(x: edge, y: end.y - 10))
        line.addQuadCurve(to: end, control: CGPoint(x: edge, y: end.y))
        return line
    }
}

private extension RoomMember {
    var boardTint: Color {
        switch harness {
        case "claude": Color(red: 217/255, green: 119/255, blue: 87/255)
        case "antigravity", "google", "gemini": Color(red: 91/255, green: 155/255, blue: 240/255)
        default: Color(red: 242/255, green: 240/255, blue: 235/255)
        }
    }
}


/// Beside the chat: who does what, the ideas, what can be looked at, and what was borrowed.
struct RoomBoard: View {
    var session: RoomSession
    var said: RoomMessage?
    @Namespace private var moves
    private var crew: [RoomMember] { (session.room?.members ?? []).filter { $0.role != "owner" } }

    private var crewRow: some View {
        HStack(spacing: 3) {
            ForEach(crew) { member in
                VStack(spacing: 5) {
                    Circle().fill(member.boardTint).frame(width: 12, height: 12)
                    Text(member.name).font(Dial.text(.caption)).lineLimit(1).minimumScaleFactor(0.7)
                }
                .frame(maxWidth: .infinity)
                .anchorPreference(key: BoardSpots.self, value: .bounds) { ["m:" + member.id: $0] }
                .accessibilityLabel(member.name)
            }
        }
        .padding(.top, 58)
        .overlayPreferenceValue(BoardSpots.self) { spots in
            GeometryReader { geo in
                if let said, let anchor = spots["m:" + said.from] {
                    let half = min(100, geo.size.width / 2)
                    Text(said.text).font(Dial.text(.caption)).lineLimit(2)
                        .padding(6).frame(width: half * 2).background(Clean.card, in: RoundedRectangle(cornerRadius: 12))
                        .position(x: min(max(half, geo[anchor].midX), geo.size.width - half), y: 27)
                        .accessibilityLabel(name(said.from) + " said " + said.text)
                }
            }
            .allowsHitTesting(false)
        }
    }

    private func lines(_ spots: [String: Anchor<CGRect>], _ geo: GeometryProxy) -> some View {
        let assignments = Dictionary(session.tasks.map { ($0.id, $0.member) }, uniquingKeysWith: { _, last in last })
        return ForEach(session.cards) { card in
            let workers = boardWorkers(column: card.column, taskIDs: card.taskIds, assignments: assignments, crew: crew.map(\.id))
            ForEach(workers, id: \.self) { id in
                if let a = spots["m:" + id], let b = spots["c:" + card.id], let member = session.member(id) {
                    let index = crew.firstIndex { $0.id == id } ?? 0
                    let edge = -4 - 12 * CGFloat(index) / CGFloat(max(1, crew.count - 1))
                    BoardCurve(start: CGPoint(x: geo[a].midX, y: geo[a].maxY),
                               end: CGPoint(x: geo[b].minX, y: geo[b].midY + edge + 10), edge: edge)
                        .stroke(member.boardTint, lineWidth: 1.5)
                        .accessibilityHidden(true)
                }
            }
        }
    }

    @State private var allDone = false
    @State private var wish = ""
    @State private var adding = false
    @State private var removing: RoomCard?
    @State private var editing: RoomCard?
    @State private var newWords = ""
    @State private var answering: Set<String> = []
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 26) {
                if session.room == nil && session.error == nil { Sleeping(text: "Loading room…") }
                if let error = session.error {
                    CleanError(text: error)
                    Button("Try again") { Task { _ = await session.refresh() } }
                }
                if !crew.isEmpty { crewRow }
                if session.room?.state.ended == false { addWish }
                if session.room != nil {
                    if session.cards.isEmpty { now } else { columns }
                    ideas
                    seeIt
                    reused
                }
            }
            .backgroundPreferenceValue(BoardSpots.self) { spots in
                GeometryReader { geo in lines(spots, geo) }.allowsHitTesting(false)
            }
            .padding(.horizontal, 18).padding(.vertical, 12)
            .animation(still ? nil : Clean.fold, value: session.ideas.map { $0.id + $0.state })
            .animation(still ? nil : Clean.fold, value: allDone)
            .animation(still ? nil : .easeInOut(duration: 0.5), value: session.cards.map { "\($0.id)\($0.column)\($0.order)" })
        }
        .scrollDismissesKeyboard(.interactively)
        .alert("Remove this card?", isPresented: Binding { removing != nil } set: { if !$0 { removing = nil } }, presenting: removing) { card in
            Button("Keep it", role: .cancel) {}
            Button("Remove", role: .destructive) { change(RoomCardChange(id: card.id, remove: true)) }
        } message: { card in
            Text("“\(card.words)” leaves the board for good.")
        }
        .alert("Edit the words", isPresented: Binding { editing != nil } set: { if !$0 { editing = nil } }, presenting: editing) { card in
            TextField("Your words", text: $newWords)
            Button("Go back", role: .cancel) {}
            Button("Save") {
                let words = newWords.trimmingCharacters(in: .whitespacesAndNewlines)
                if !words.isEmpty { change(RoomCardChange(id: card.id, words: words)) }
            }
        }
    }

    // MARK: Cards

    private func change(_ change: RoomCardChange) { Task { await session.change(change) } }

    private var addWish: some View {
        HStack(spacing: 6) {
            TextField("Add a wish", text: $wish, axis: .vertical)
                .lineLimit(1...4).tint(Dial.ink)
                .padding(.vertical, 10).padding(.leading, 12).frame(minHeight: 44)
            Button {
                let words = wish.trimmingCharacters(in: .whitespacesAndNewlines)
                adding = true
                Task {
                    if await session.change(RoomCardChange(add: .init(words: words))), wish.trimmingCharacters(in: .whitespacesAndNewlines) == words { wish = "" }
                    adding = false
                }
            } label: {
                Image(systemName: "plus").font(Dial.text(.body).weight(.semibold)).cleanTarget()
            }
            .buttonStyle(PressStyle())
            .disabled(adding || wish.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            .accessibilityLabel("Add to Next")
        }
        .background(Clean.card, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
    }

    private var columns: some View {
        let onCards = Set(session.cards.flatMap(\.taskIds))
        let loose = session.tasks.filter { !onCards.contains($0.id) && ["running", "checking"].contains($0.state) }
        return VStack(alignment: .leading, spacing: 26) {
            section("Now", empty: "Nothing is being built right now.", isEmpty: session.column("now").isEmpty && loose.isEmpty) {
                ForEach(session.column("now")) { card($0) }
                ForEach(loose) { task($0) }
            }
            if !session.column("check").isEmpty {
                section("Being checked", empty: "", isEmpty: false) { ForEach(session.column("check")) { card($0) } }
            }
            section("Next", empty: "Your next wish lands here.", isEmpty: session.column("next").isEmpty) {
                let next = session.column("next")
                ForEach(next) { c in
                    card(c)
                        .draggable(c.id)
                        .dropDestination(for: String.self) { ids, _ in drop(ids, before: c.id) }
                }
                Text("Hold and drag to change the order.").font(Dial.text(.caption)).foregroundStyle(Clean.dim)
                    .frame(maxWidth: .infinity, minHeight: 32)
                    .contentShape(Rectangle())
                    .dropDestination(for: String.self) { ids, _ in drop(ids, before: nil) }
                    .accessibilityHidden(true)
            }
            let done = session.column("done")
            if !done.isEmpty {
                section("Done", empty: "", isEmpty: false) {
                    ForEach(allDone ? done : Array(done.prefix(3))) { card($0) }
                    if done.count > 3 {
                        Button(allDone ? "Show less" : "All \(done.count) done") { allDone.toggle() }
                            .font(Dial.text(.footnote)).foregroundStyle(Clean.dim).buttonStyle(CleanTextAction())
                    }
                }
            }
            if !session.column("parked").isEmpty {
                section("Parked", empty: "", isEmpty: false) { ForEach(session.column("parked")) { card($0) } }
            }
        }
    }

    private func drop(_ ids: [String], before: String?) -> Bool {
        guard let id = ids.first, id != before, session.cards.contains(where: { $0.id == id }) else { return false }
        change(RoomCardChange(id: id, move: .init(column: "next", before: before)))
        return true
    }

    private func card(_ c: RoomCard) -> some View {
        let next = session.column("next")
        let at = next.firstIndex { $0.id == c.id }
        let who = session.tasks.filter { c.taskIds.contains($0.id) }.map { name($0.member) }
        let open = session.room?.state.ended == false
        let up: (() -> Void)? = open && (at ?? 0) > 0 ? { change(RoomCardChange(id: c.id, move: .init(column: "next", before: next[at! - 1].id))) } : nil
        let down: (() -> Void)? = open && at.map { $0 < next.count - 1 } == true
            ? { change(RoomCardChange(id: c.id, move: .init(column: "next", before: at! + 2 < next.count ? next[at! + 2].id : nil))) } : nil
        return VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .top, spacing: 4) {
                Text(c.words).font(Dial.text(.callout)).foregroundStyle(c.column == "done" ? Clean.dim : Dial.ink)
                    .frame(maxWidth: .infinity, minHeight: 24, alignment: .leading)
                if open {
                    Menu {
                        if ["next", "parked"].contains(c.column) {
                            Button("Do this now", systemImage: "bolt") { change(RoomCardChange(id: c.id, now: true)) }
                        }
                        if let up { Button("Move up", systemImage: "arrow.up", action: up) }
                        if let down { Button("Move down", systemImage: "arrow.down", action: down) }
                        Button("Edit words", systemImage: "pencil") { newWords = c.words; editing = c }
                        if c.column == "parked" || c.column == "done" {
                            Button("Back to Next", systemImage: "arrow.uturn.left") { change(RoomCardChange(id: c.id, move: .init(column: "next"))) }
                        } else {
                            Button("Park", systemImage: "pause") { change(RoomCardChange(id: c.id, move: .init(column: "parked"))) }
                        }
                        Button("Remove", systemImage: "trash", role: .destructive) { removing = c }
                    } label: {
                        Image(systemName: "ellipsis").foregroundStyle(Clean.dim).cleanTarget()
                    }
                    .accessibilityLabel("Actions for \(c.words)")
                }
            }
            if let proof = c.proof, c.column == "done" {
                Label(proof, systemImage: "checkmark.seal").font(Dial.text(.footnote)).foregroundStyle(Dial.ink)
            } else if c.column == "done" {
                Text("No proof given").font(Dial.text(.footnote)).foregroundStyle(Dial.ink)
            }
            if let why = c.why, c.column == "parked" { Text(why).font(Dial.text(.footnote)).foregroundStyle(Clean.dim) }
            if !who.isEmpty && ["now", "check"].contains(c.column) {
                HStack(spacing: 6) {
                    if c.column == "now" { RoomWorking().frame(width: 9, height: 9) }
                    Text(who.joined(separator: ", ")).font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                }
            }
            if open && c.column == "next" {
                Button("Do this now") { change(RoomCardChange(id: c.id, now: true)) }
                    .font(Dial.text(.footnote).weight(.semibold)).foregroundStyle(Dial.ink).buttonStyle(CleanTextAction())
            }
        }
        .cleanCard(padding: 14, radius: 16)
        .matchedGeometryEffect(id: c.id, in: moves)
        .anchorPreference(key: BoardSpots.self, value: .bounds) { ["c:" + c.id: $0] }
        .accessibilityElement(children: .contain)
    }

    private func name(_ id: String) -> String { session.member(id)?.name ?? id }

    private func section(_ title: String, empty: String, isEmpty: Bool, @ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            CleanHeading(text: title)
            if isEmpty { Text(empty).font(Dial.text(.footnote)).foregroundStyle(Clean.dim) } else { content() }
        }
    }

    // MARK: Now

    private var now: some View {
        let order = ["running", "checking", "next"]
        let open = session.tasks.filter { order.contains($0.state) }
            .sorted { (order.firstIndex(of: $0.state) ?? 0) < (order.firstIndex(of: $1.state) ?? 0) }
        let closed = session.tasks.filter { !order.contains($0.state) }.sorted { $0.round > $1.round }
        return section("Now", empty: "No tasks yet.", isEmpty: session.tasks.isEmpty) {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(open) { task($0) }
                ForEach(allDone ? closed : Array(closed.prefix(2))) { task($0) }
                if closed.count > 2 {
                    Button(allDone ? "Show less" : "\(closed.count - 2) more finished") { allDone.toggle() }
                        .font(Dial.text(.footnote)).foregroundStyle(Clean.dim).buttonStyle(CleanTextAction())
                }
            }
        }
    }

    private func task(_ t: RoomTask) -> some View {
        let words = switch t.state {
        case "running": "doing it"
        case "checking": "being checked"
        case "done": "done"
        case "undone": "taken back"
        default: "next"
        }
        return HStack(alignment: .firstTextBaseline, spacing: 12) {
            Group {
                switch t.state {
                case "running": RoomWorking().frame(width: 10, height: 10)
                case "checking": Image(systemName: "eye").font(Dial.text(.caption)).foregroundStyle(Dial.ink)
                case "done": Image(systemName: "checkmark").font(Dial.text(.caption).weight(.semibold)).foregroundStyle(Dial.ink.opacity(0.5))
                case "undone": Image(systemName: "arrow.uturn.backward").font(Dial.text(.caption)).foregroundStyle(Clean.dim)
                default: Circle().strokeBorder(Dial.ink.opacity(0.35), lineWidth: 1.2).frame(width: 9, height: 9)
                }
            }
            .frame(width: 18)
            VStack(alignment: .leading, spacing: 2) {
                Text(t.title).font(Dial.text(.callout))
                    .strikethrough(t.state == "undone")
                    .foregroundStyle(["done", "undone"].contains(t.state) ? Clean.dim : Dial.ink)
                Text("\(name(t.member)), \(words)").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 7)
        .accessibilityElement(children: .combine)
    }

    // MARK: Ideas

    private var ideas: some View {
        let fresh = session.ideas.filter { $0.state == "new" }, answered = session.ideas.filter { $0.state != "new" }
        return section("Ideas", empty: "Cool ideas land here.", isEmpty: session.ideas.isEmpty) {
            ForEach(fresh) { idea in
                VStack(alignment: .leading, spacing: 8) {
                    Text(idea.title).font(Dial.text(.callout).weight(.semibold))
                    if !idea.why.isEmpty { Text(idea.why).font(Dial.text(.subheadline)).foregroundStyle(Clean.dim) }
                    if let image = idea.image { RoomPicture(ref: image, label: idea.title) }
                    HStack(spacing: 8) {
                        Text(name(idea.from)).font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                        if let url = RoomLink.web(idea.link) {
                            Link(destination: url) { Text(url.host() ?? "Link").font(Dial.text(.footnote)).cleanTarget() }.tint(Dial.ink)
                        }
                    }
                    ButtonRow {
                        answer(idea, "yes", "Yes", primary: true)
                        answer(idea, "later", "Later")
                        answer(idea, "no", "No")
                    }
                }
                .cleanCard()
                .transition(.opacity)
            }
            ForEach(answered) { idea in
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    Text(idea.state.capitalized).font(Dial.text(.caption).weight(.semibold))
                        .foregroundStyle(idea.state == "yes" ? Dial.ink : Clean.dim)
                        .frame(minWidth: 36, alignment: .leading)
                    Text(idea.title).font(Dial.text(.subheadline)).foregroundStyle(Clean.dim)
                    Spacer(minLength: 0)
                }
                .accessibilityElement(children: .combine)
            }
        }
    }

    private func answer(_ idea: RoomIdea, _ value: String, _ label: String, primary: Bool = false) -> some View {
        Button {
            answering.insert(idea.id)
            Task {
                await session.answer(idea, value)
                answering.remove(idea.id)
            }
        } label: { Text(label).frame(maxWidth: .infinity) }
        .buttonStyle(CleanButtonStyle(primary: primary))
        .disabled(answering.contains(idea.id))
        .accessibilityLabel("\(label): \(idea.title)")
    }

    // MARK: See it, Reused

    private var seeIt: some View {
        section("See it", empty: "Pictures of each round show up here.", isEmpty: session.results.isEmpty) {
            ForEach(session.results) { r in
                VStack(alignment: .leading, spacing: 8) {
                    Text(r.title).font(Dial.text(.callout).weight(.semibold))
                    if !r.note.isEmpty { Text(r.note).font(Dial.text(.subheadline)).foregroundStyle(Clean.dim) }
                    if let image = r.image {
                        HStack(alignment: .top, spacing: 8) {
                            if let before = r.before { picture(before, "Before", r.title) }
                            picture(image, r.before == nil ? nil : "After", r.title)
                        }
                    }
                    if let proof = r.proof, !proof.isEmpty {
                        Label(proof, systemImage: "checkmark.seal").font(Dial.text(.footnote)).foregroundStyle(Dial.ink)
                    }
                    if let url = RoomLink.web(r.open) {
                        Link(destination: url) { Text("Open it") }.buttonStyle(CleanButtonStyle())
                    }
                }
                .cleanCard()
            }
        }
    }

    private func picture(_ ref: String, _ caption: String?, _ title: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            RoomPicture(ref: ref, label: [caption, title].compactMap(\.self).joined(separator: ", "))
            if let caption { Text(caption).font(Dial.text(.caption)).foregroundStyle(Clean.dim).accessibilityHidden(true) }
        }
    }

    private var reused: some View {
        section("Reused", empty: "Borrowed code is named here, with its licence.", isEmpty: session.reused.isEmpty) {
            ForEach(session.reused) { item in
                VStack(alignment: .leading, spacing: 2) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        if let url = RoomLink.web(item.url) {
                            Link(destination: url) { Text(item.name).font(Dial.text(.callout).weight(.medium)).cleanTarget() }.tint(Dial.ink)
                        } else {
                            Text(item.name).font(Dial.text(.callout).weight(.medium))
                        }
                        Spacer(minLength: 0)
                        Text(item.licence.isEmpty ? "licence unknown" : item.licence)
                            .font(Dial.text(.caption).weight(.semibold))
                            .foregroundStyle(item.licence.isEmpty ? Dial.ink : Clean.dim)
                    }
                    Text(item.what).font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                }
            }
        }
    }
}

/// A picture the Mac holds. Web addresses are not fetched by themselves: they came from agents.
struct RoomPicture: View {
    @Environment(\.roomID) private var room
    var ref: String
    var label: String
    @State private var image: UIImage?

    var body: some View {
        Group {
            #if DEBUG
            if ref.hasPrefix("demo:") { RoomDemoPicture(after: ref == "demo:after") } else { loaded }
            #else
            loaded
            #endif
        }
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Dial.ink.opacity(0.1)))
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isImage)
        .accessibilityLabel(label)
    }

    @ViewBuilder private var loaded: some View {
        if let url = RoomLink.web(ref) {
            Link(destination: url) { placeholder("Open picture") }
        } else if let image {
            Image(uiImage: image).resizable().scaledToFit().frame(maxWidth: .infinity)
        } else {
            placeholder("Picture on your Mac")
                .task(id: ref) {
                    guard let room, let client = CrewStore.shared.client, let data = try? await client.roomFile(room: room, ref: ref) else { return }
                    image = UIImage(data: data)
                }
        }
    }

    private func placeholder(_ text: String) -> some View {
        Label(text, systemImage: "photo").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
            .frame(maxWidth: .infinity, minHeight: 90).background(Dial.page)
    }
}

extension EnvironmentValues {
    /// The room on screen, for its pictures.
    @Entry var roomID: String?
}
