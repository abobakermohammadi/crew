import SwiftUI

/// Rooms on the wrist: what is on, the newest cool thing, your yes or no, a wish, and the end.
/// Nothing runs on a timer: reading happens while the screen is awake and in front, and the countdown is the system's.
@MainActor @Observable final class WatchRooms {
    static let shared = WatchRooms()

    /// nil until the Mac has answered once, so a Mac without rooms shows nothing and no error.
    private(set) var list: [Room]?
    private(set) var details: [String: RoomUpdate] = [:]
    var error: String?
    /// The same words keep their id across retries.
    @ObservationIgnored private var wishes: [String: UUID] = [:]

    var live: [Room] { (list ?? []).filter { !$0.state.ended } }
    func room(_ id: String) -> Room? { details[id]?.room ?? list?.first { $0.id == id } }

    func reset() {
        list = nil
        details = [:]
        wishes = [:]
        error = nil
    }

    private var demo: Bool {
        #if DEBUG
        CleanDemo.on
        #else
        false
        #endif
    }

    func refresh() async {
        #if DEBUG
        if demo {
            if list == nil { seedSample() }
            return
        }
        #endif
        guard let client = CrewStore.shared.client, let rooms = try? await client.rooms() else { return }
        guard !Task.isCancelled, client.pairing == CrewStore.shared.client?.pairing else { return }
        list = rooms
        if Router.shared.path.last == .projects {
            for room in live.prefix(2) where !Task.isCancelled { await load(room.id) }
        }
    }

    /// Returns false when the Mac could not be asked.
    @discardableResult
    func load(_ id: String, wait: Int = 0) async -> Bool {
        if demo { return true }
        guard let client = CrewStore.shared.client else { return false }
        let old = details[id]
        do {
            var new = try await client.room(id: id, since: old?.rev, wait: old == nil ? 0 : wait)
            guard !Task.isCancelled, client.pairing == CrewStore.shared.client?.pairing else { return false }
            if let old {
                new.messages = Self.merge(old.messages, new.messages)
                new.ideas = Self.merge(old.ideas, new.ideas)
                new.results = Self.merge(old.results, new.results)
                new.cards = Self.merge(old.cards, new.cards)
                new.tasks = Self.merge(old.tasks, new.tasks)
            }
            // The wrist only ever shows the newest few.
            new.messages = Array(new.messages.sorted { $0.at < $1.at }.suffix(20))
            new.cards.removeAll { $0.column == "removed" }
            details[id] = new
            if let index = list?.firstIndex(where: { $0.id == id }) { list?[index] = new.room }
            error = nil
            return true
        } catch {
            if !Task.isCancelled { self.error = error.localizedDescription }
            return false
        }
    }

    private static func merge<T: Identifiable>(_ old: [T], _ new: [T]) -> [T] where T.ID == String {
        let changed = Dictionary(new.map { ($0.id, $0) }, uniquingKeysWith: { _, b in b })
        let known = Set(old.map(\.id))
        return old.map { changed[$0.id] ?? $0 } + new.filter { !known.contains($0.id) }
    }

    private func send(_ id: String, _ call: (GatewayClient) async throws -> Void) async -> Bool {
        do {
            if !demo {
                guard let client = CrewStore.shared.client else { throw CrewError(message: "Not paired with your Mac.") }
                try await call(client)
                await load(id)
            }
            error = nil
            return true
        } catch {
            self.error = error.localizedDescription
            return false
        }
    }

    func answer(_ id: String, _ idea: RoomIdea, _ answer: String) async {
        guard await send(id, { try await $0.answerIdea(room: id, idea: idea.id, answer: answer) }) else { return }
        if let i = details[id]?.ideas.firstIndex(where: { $0.id == idea.id }) { details[id]?.ideas[i].state = answer }
    }

    func wish(_ id: String, _ words: String) async -> Bool {
        let request = wishes[words] ?? UUID()
        wishes[words] = request
        let sent = await send(id) { try await $0.card(room: id, RoomCardChange(add: .init(words: words)), requestId: request) }
        if sent { wishes[words] = nil }
        return sent
    }

    func done(_ id: String) async {
        guard await send(id, { try await $0.control(room: id, do: "done") }) else { return }
        if demo {
            details[id]?.room.state = .done
            list?.removeAll { $0.id == id }
        }
    }

    #if DEBUG
    func seedSample() {
        list = [Self.sample.room]
        details = [Self.sample.room.id: Self.sample]
    }

    static let sample: RoomUpdate = {
        let now = Date.now.timeIntervalSince1970 * 1000
        var u = RoomUpdate(rev: "1", room: Room(id: "demo1", title: "Make Crew look amazing", state: .running, round: 4, members: [
            RoomMember(id: "a", role: "advisor", name: "Astra", harness: "codex"),
            RoomMember(id: "n", role: "advisor", name: "Neon", harness: "antigravity"),
            RoomMember(id: "s", role: "worker", name: "Sonnet", harness: "claude", state: "working"),
            RoomMember(id: "t", role: "worker", name: "Terra", harness: "codex"),
        ]))
        u.results = [RoomResult(id: "r", at: now, title: "Home, calmer")]
        u.ideas = [RoomIdea(id: "i", title: "Draw all lines into one point at the end")]
        u.cards = [RoomCard(id: "k", words: "lines like my journal", column: "now"), RoomCard(id: "n", words: "quieter top bar"),
                   RoomCard(id: "d", words: "calmer home", column: "done")]
        return u
    }()
    #endif
}

/// "Round 4 · Running", or when a resting room goes on.
struct RoomLine: View {
    var room: Room
    @Environment(\.isLuminanceReduced) private var dimmed
    @Environment(\.accessibilityReduceMotion) private var reduced

    var body: some View {
        if room.state == .resting, let at = room.resumeAt.map({ Date(timeIntervalSince1970: $0 / 1000) }), at > .now {
            // A lowered wrist gets the clock time, which never changes.
            if dimmed || reduced { Text("Continues at \(at.formatted(date: .omitted, time: .shortened))") }
            else { Text("Continues in \(Text(timerInterval: Date.now...at, countsDown: true))").monospacedDigit() }
        } else {
            Text("Round \(room.round) · \(Self.words(room.state))")
        }
    }

    static func words(_ state: RoomState) -> String {
        switch state {
        case .setup: "Not started"
        case .running: "Running"
        case .resting: "Resting"
        case .asking: "Asking you"
        case .paused: "Paused"
        case .finishing: "Wrapping up"
        case .done: "Done"
        case .failed: "Stopped"
        }
    }
}

/// Projects also keeps rooms between rounds.
struct CleanRoomsSection: View {
    var rooms = WatchRooms.shared
    @Environment(\.isLuminanceReduced) private var dimmed
    @Environment(\.scenePhase) private var phase

    var body: some View {
        VStack(spacing: 0) {
            if !rooms.live.isEmpty { SectionTitle("Rooms") }
            ForEach(rooms.live) { room in
                let on = rooms.details[room.id]?.cards.first { $0.column == "now" }
                Button { Router.shared.path.append(.room(room.id)) } label: {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(room.title).font(Face.font(.headline, .semibold)).lineLimit(2)
                        RoomLine(room: rooms.room(room.id) ?? room).font(Face.font(.caption2))
                            .foregroundStyle(room.state == .asking ? AnyShapeStyle(Clean.cream) : AnyShapeStyle(WatchDetail()))
                        if let on {
                            Text(on.words).font(Face.font(.footnote)).lineLimit(1).privacySensitive()
                        }
                    }
                    .hairRow()
                }
                .buttonStyle(.press)
            }
        }
        .task(id: phase == .active && !dimmed && Router.shared.path.last == .projects) {
            guard phase == .active && !dimmed && Router.shared.path.last == .projects else { return }
            await rooms.refresh()
        }
    }
}

struct CleanRoom: View {
    var id: String
    var rooms = WatchRooms.shared
    @Environment(\.isLuminanceReduced) private var dimmed
    @Environment(\.scenePhase) private var phase
    @State private var askDone = false
    @State private var busy = false
    @State private var added = false
    /// Words that didn't get through, for another try.
    @State private var unsent: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                if let room = rooms.room(id) { content(room, rooms.details[id]) }
                else { Text("Waiting for your Mac").font(Face.font(.footnote)).foregroundStyle(WatchDetail()) }
                if let error = rooms.error { Text(error).font(Face.font(.caption2)).foregroundStyle(Clean.red) }
            }
        }
        .navigationTitle("Room")
        .confirmationDialog(doneQuestion, isPresented: $askDone, titleVisibility: .visible) {
            Button("We are done") { act { await rooms.done(id) } }
            Button("Keep going", role: .cancel) {}
        }
        .task(id: phase == .active && !dimmed) {
            guard phase == .active && !dimmed else { return }
            #if DEBUG
            if CleanDemo.on { return }
            #endif
            while !Task.isCancelled {
                let before = rooms.details[id]?.rev
                let ok = await rooms.load(id, wait: 25)
                try? await Task.sleep(for: .seconds(!ok ? 10 : before == rooms.details[id]?.rev ? 5 : 1))
            }
        }
    }

    private var doneQuestion: String {
        let open = rooms.details[id]?.cards.filter { ["now", "check", "next"].contains($0.column) }.count ?? 0
        return open == 0 ? "Finish this room?" : "Finish? \(open) still open. They stay on the board."
    }

    @ViewBuilder private func content(_ room: Room, _ detail: RoomUpdate?) -> some View {
        let cards = detail?.cards ?? []
        let count = { (column: String) in cards.filter { $0.column == column }.count }
        // Parked wishes are not part of the goal, so they are not part of the ring.
        let goal = cards.filter { ["now", "next", "check", "done"].contains($0.column) }.count
        let on = cards.filter { $0.column == "now" }.min { $0.order < $1.order }
        VStack(spacing: 3) {
            Text(room.title).font(Face.font(.footnote)).foregroundStyle(WatchDetail())
            if goal > 0 {
                ZStack {
                    WatchDial(fraction: Double(count("done")) / Double(goal))
                    VStack(spacing: -4) {
                        Text("\(count("done"))").font(Face.thin(38)).lineLimit(1).minimumScaleFactor(0.6)
                        Text("of \(goal) done").font(Face.font(.footnote))
                    }
                }
                .frame(width: 116, height: 116)
            }
            if let on {
                Text(on.words).font(Face.font(.body, .semibold)).privacySensitive()
                if let worker = room.members.first(where: \.busy) {
                    Text("\(worker.name) is on it").font(Face.font(.footnote)).foregroundStyle(WatchDetail())
                }
            }
            RoomLine(room: room).font(Face.font(.footnote))
                .foregroundStyle(room.state == .asking ? AnyShapeStyle(Clean.cream) : AnyShapeStyle(WatchDetail()))
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)

        if let cool = newest(detail) {
            Text(cool).font(Face.font(.footnote)).lineLimit(1).privacySensitive().hairRow()
        }

        if !cards.isEmpty {
            Text("\(count("now")) now · \(count("next")) next · \(count("done")) done")
                .font(Face.font(.caption2)).monospacedDigit().foregroundStyle(WatchDetail()).hairRow()
        }

        ForEach((detail?.ideas ?? []).filter { $0.state == "new" }) { idea in
            VStack(spacing: 6) {
                Text(idea.title).font(Face.font(.footnote)).frame(maxWidth: .infinity, alignment: .leading).privacySensitive()
                ForEach(["yes", "later", "no"], id: \.self) { answer in
                    Button(answer.capitalized) { act { await rooms.answer(id, idea, answer) } }
                        .buttonStyle(.block)
                        .accessibilityLabel("\(answer.capitalized): \(idea.title)")
                }
            }
            .cleanCard()
            .disabled(busy)
        }

        if !room.state.ended {
            TextFieldLink(prompt: Text("Your wish")) {
                Label("Add a wish", systemImage: "mic")
            } onSubmit: { add($0) }
            .buttonStyle(.blockProminent)
            if let unsent { Button("Try again") { add(unsent) }.buttonStyle(.block).disabled(busy) }
            else if added { Text("Added to the board").font(Face.font(.caption2)).foregroundStyle(WatchDetail()) }
            if room.state != .finishing {
                Button("We are done") { askDone = true }.buttonStyle(.block).disabled(busy)
            }
        }
    }

    /// The last thing worth seeing: a result, else something the scout found.
    private func newest(_ detail: RoomUpdate?) -> String? {
        if let result = detail?.results.max(by: { $0.at < $1.at }) { return result.title }
        return detail?.messages.last { $0.kind == "find" }?.text
    }

    private func add(_ words: String) {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return }
        unsent = nil
        added = false
        act {
            if await rooms.wish(id, words) {
                added = true
                WKInterfaceDevice.current().play(.success)
            } else {
                unsent = words
            }
        }
    }

    private func act(_ work: @escaping () async -> Void) {
        guard !busy else { return }
        busy = true
        Task {
            await work()
            busy = false
        }
    }
}

struct RoomPage: View {
    let room: Room
    let detail: RoomUpdate?

    var body: some View {
        let cards = detail?.cards.filter { ["next", "now", "check", "done"].contains($0.column) } ?? []
        let wish = cards.filter { $0.column == "now" }.min { $0.order < $1.order }
        let share = cards.isEmpty ? nil : Double(cards.filter { $0.column == "done" }.count) / Double(cards.count)
        let members = (detail?.room ?? room).members
        Button { Router.shared.path.append(.room(room.id)) } label: {
            VStack(spacing: 3) {
                map(Array(members.prefix(4)), share: share)
                Text(wish?.words ?? room.title).font(Face.font(.body, .semibold)).lineLimit(2).privacySensitive()
                Group {
                    if let busy = members.first(where: \.busy) {
                        Text("\(busy.name) is on it")
                    } else { RoomLine(room: room) }
                }.font(Face.font(.footnote)).foregroundStyle(WatchDetail()).lineLimit(1)
            }
            .multilineTextAlignment(.center)
        }
        .buttonStyle(.press)
        .accessibilityHint("Shows the room and its wishes")
    }

    private func map(_ members: [RoomMember], share: Double?) -> some View {
        GeometryReader { proxy in
            let w = proxy.size.width, h = proxy.size.height
            let side = min(w * 0.44, h * 0.85)
            ZStack {
                ForEach(Array(members.enumerated()), id: \.element.id) { i, member in
                    let sign: CGFloat = i < 2 ? -1 : 1
                    let x = w/2 + sign * (w/2 - 25) // clear of the page dots
                    let y = h * (i.isMultiple(of: 2) ? 0.16 : 0.84)
                    let end = w/2 + sign * side/2
                    Path { path in
                        path.move(to: CGPoint(x: x - sign * 16, y: y))
                        path.addCurve(to: CGPoint(x: end, y: h/2),
                                      control1: CGPoint(x: x - sign * 40, y: y),
                                      control2: CGPoint(x: end + sign * 24, y: h/2))
                    }.stroke(Clean.cream.opacity(member.busy ? 1 : 0.32), lineWidth: member.busy ? 2.8 : 1.4)
                    if member.busy {
                        // Halfway along its own curve.
                        Circle().fill(Clean.cream).frame(width: 9, height: 9)
                            .position(x: 0.125 * (x - sign * 16) + 0.375 * (x - sign * 40) + 0.375 * (end + sign * 24) + 0.125 * end,
                                      y: (y + h/2) / 2)
                    }
                    Creature(kind: AgentKind(rawValue: member.harness) ?? .other, color: Clean.cream)
                        .frame(width: 26).opacity(member.busy ? 1 : 0.55).position(x: x, y: y)
                }
                ZStack {
                    WatchDial(fraction: share, ticks: 30)
                    Text(share.map { "\(Int(($0 * 100).rounded()))" } ?? "–")
                        .font(Face.font(.body, .light))
                        .accessibilityLabel(share.map { "\(Int(($0 * 100).rounded())) percent done" } ?? "No count yet")
                }.frame(width: side, height: side).position(x: w/2, y: h/2)
            }
        }
    }
}
