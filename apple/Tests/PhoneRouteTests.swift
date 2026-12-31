// The iPhone's sending route with the shared `Outgoing`, run on the Mac without the app or a simulator:
//   apple/Tests/run-phone-route.sh
import Foundation

@MainActor private final class Fake {
    var sent: [(chat: String, text: String, id: UUID)] = []
    var starts: [UUID] = []
    var rooms: [String] = []
    /// Thrown by the next sends or starts, one each.
    var sendErrors: [Error] = []
    var startErrors: [Error] = []
    var jobs: [Result<Job, Error>] = []

    var wire: PhoneWire {
        PhoneWire(
            send: { message in
                if !self.sendErrors.isEmpty { throw self.sendErrors.removeFirst() }
                self.sent.append((message.chat, message.text, message.id))
                return false
            },
            room: { room, message in
                self.rooms.append("\(room) \(message.text)")
                return true
            },
            start: { _, message in
                self.starts.append(message.id)
                if !self.startErrors.isEmpty { throw self.startErrors.removeFirst() }
                return "job"
            },
            job: { _, _ in
                guard !self.jobs.isEmpty else { throw CrewError(message: "Can't reach your Mac.") }
                return try self.jobs.removeFirst().get()
            })
    }
}

private func job(_ state: String, agent: String? = nil, line: String = "Starting", error: String? = nil) -> Result<Job, Error> {
    .success(Job(id: "job", state: state, lines: [JobLine(text: line, status: "running")], agentId: agent, error: error))
}

private let new = NewChat(project: "p", projectName: "crew", place: "mac", pick: Pick(harness: "claude"), tool: "Claude")

@main @MainActor struct PhoneRouteTests {
    static var failures = 0
    /// `Outgoing` holds its route weakly, as the app keeps it.
    private static var kept: [PhoneRoute] = []

    static func check(_ ok: Bool, _ what: String) {
        if !ok { failures += 1 }
        print(ok ? "ok   \(what)" : "FAIL \(what)")
    }

    private static func make() -> (Fake, PhoneRoute, Outgoing) {
        let fake = Fake(), route = PhoneRoute(fake.wire), outbox = Outgoing()
        route.pause = .milliseconds(1)
        outbox.pause = .milliseconds(1)
        outbox.route = route
        kept.append(route)
        return (fake, route, outbox)
    }

    static func main() async {
        do {
            let (fake, _, outbox) = make()
            outbox.send("one", to: "a")
            outbox.send("two", to: "a")
            check(outbox.messages("a").map(\.text) == ["one", "two"], "both stand in the chat before anything is sent")
            await outbox.settle()
            check(fake.sent.map(\.text) == ["one", "two"], "they go one at a time, in order")
            outbox.arrived("a", userTexts: ["one", "two"])
            check(outbox.messages("a").isEmpty, "the transcript takes over")
        }
        do {
            let (fake, _, outbox) = make()
            fake.sendErrors = [CrewError(message: "It is still answering. Wait a moment.")]
            outbox.send("later", to: "a")
            await outbox.settle()
            check(fake.sent.count == 1 && outbox.messages("a").first?.state == .sent, "a busy chat is waited for, not failed")
        }
        do {
            let (fake, _, outbox) = make()
            fake.sendErrors = [CrewError(message: "Can't reach your Mac.")]
            outbox.send("x", to: "a")
            await outbox.settle()
            let first = outbox.messages("a")[0]
            check(first.state == .failed("Can't reach your Mac."), "the reason stays on the message")
            outbox.retry(first.id)
            await outbox.settle()
            check(fake.sent.first?.id == first.id, "try again uses the same request id")
            outbox.retry(first.id)
            await outbox.settle()
            check(fake.sent.count == 1, "a sent message is never sent again")
        }
        do {
            let (fake, _, outbox) = make()
            var moved = ""
            outbox.became = { _, real in moved = real }
            fake.jobs = [job("running"), job("done", agent: "real")]
            let id = outbox.start(new, text: "hello", known: [])!
            check(Outgoing.isProvisional(id) && outbox.messages(id).count == 1, "the new chat has its page at once")
            outbox.send("and then", to: id)
            check(outbox.messages(id).last?.state == .waiting, "the next message waits its turn")
            await outbox.settle()
            check(moved == "real", "the real chat takes over")
            check(fake.starts.count == 1 && fake.sent.map(\.text) == ["and then"] && fake.sent.first?.chat == "real",
                  "started once, the second message goes to the real chat")
        }
        do {
            let (fake, route, outbox) = make()
            let other = CrewError.Better(id: "b", label: "Private", left: 90)
            fake.startErrors = [CrewError(message: "This account is out.", code: "account_out", better: other)]
            let id = outbox.start(new, text: "hi", known: [])!
            await outbox.settle()
            let message = outbox.messages(id)[0]
            check(message.state == .failed("This account is out.") && route.better[message.id] == other, "the other account is offered")
            var again = new
            again.account = "b"
            fake.jobs = [job("done", agent: "real")]
            outbox.retry(message.id, with: again)
            await outbox.settle()
            check(fake.starts.count == 2 && fake.starts[0] != fake.starts[1], "another account is a new request")
        }
        do {
            let (fake, _, outbox) = make()
            fake.jobs = [job("failed", error: "Claude is not signed in.")]
            let id = outbox.start(new, text: "hi", known: [])!
            await outbox.settle()
            check(outbox.messages(id).first?.state == .failed("Claude is not signed in."), "a failed job says why")
            let back = outbox.edit(outbox.messages(id)[0].id)
            check(back?.text == "hi" && outbox.starting(id) == nil, "edit gives the words back and drops the page")
        }
        do {
            let (fake, _, outbox) = make()
            // Named, then the Mac goes silent: the words are in that chat already.
            fake.jobs = [job("running", agent: "real")]
            _ = outbox.start(new, text: "hi", known: [])
            await outbox.settle()
            check(fake.starts.count == 1 && fake.sent.isEmpty && outbox.messages("real").first?.state == .sent,
                  "a named chat is never started or written to twice")
        }
        do {
            let (fake, _, outbox) = make()
            outbox.send("all", to: PhoneRoute.room + "r1")
            await outbox.settle()
            check(fake.rooms == ["r1 all"] && outbox.messages("room:r1").isEmpty, "a room message goes to the room")
        }
        print(failures == 0 ? "all passed" : "\(failures) failed")
        exit(failures == 0 ? 0 : 1)
    }
}
