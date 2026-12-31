import XCTest
@testable import Crew

@MainActor private final class Fake: OutgoingRoute {
  var delivered = [(UUID, String, String)]()
  var begun = [UUID]()
  var failNext = 0
  var named: String? = "real"
  var early = false
  var gate = false

  func deliver(_ message: OutgoingMessage) async throws -> Bool {
    while gate { await Task.yield() }
    if failNext > 0 { failNext -= 1; throw CrewError(message: "No network.") }
    delivered.append((message.id, message.chat, message.text))
    return false
  }
  func begin(_ new: NewChat, message: OutgoingMessage, report: @escaping @MainActor (String?, String?) -> Void) async throws -> String? {
    begun.append(message.id)
    report("Reading…", early ? named : nil)
    while gate { await Task.yield() }
    if failNext > 0 { failNext -= 1; throw CrewError(message: "Did not start.") }
    return named
  }
}

@MainActor final class OutgoingTests: XCTestCase {
  private let new = NewChat(project: "p", projectName: "P", place: "mac", pick: Pick(harness: "claude"), tool: "Claude")

  private func box() -> (Outgoing, Fake) {
    let out = Outgoing(), fake = Fake()
    out.route = fake
    return (out, fake)
  }

  func testFilesAloneStartAChatAndSurviveFailure() async throws {
    let (out, fake) = box()
    XCTAssertNil(out.start(new, text: "  ", known: []))
    let file = Attachment(name: "plan.txt", data: Data([1, 2]))
    fake.failNext = 1
    let chat = try XCTUnwrap(out.start(new, text: "", files: [file], known: []))
    XCTAssertEqual(out.starting(chat)?.title, file.name)
    XCTAssertEqual(out.messages(chat).first?.files, [file])
    await out.settle()
    let failed = try XCTUnwrap(out.messages(chat).first)
    XCTAssertEqual(out.edit(failed.id)?.files, [file])
  }

  func testQueueSnapshotConfirmsLostReplyWithoutSwallowingAnIdenticalCaption() async throws {
    let (out, fake) = box()
    fake.failNext = 1
    let file = Attachment(name: "pic.png", data: Data([1]))
    out.send("", files: [file], to: "a")
    out.send("", files: [file], to: "a")
    await out.settle()
    let first = try XCTUnwrap(out.messages.first?.id)
    let second = try XCTUnwrap(out.messages.last?.id)
    out.arrived("a", userTexts: [], queuedIDs: [first.uuidString])
    await out.settle()
    XCTAssertEqual(fake.delivered.map(\.0), [second])
    XCTAssertEqual(out.messages.map(\.id), [second])
  }

  func testTwoInARowGoInOrderAndTheSecondWaits() async {
    let (out, fake) = box()
    fake.gate = true
    out.send("one", to: "a")
    out.send("two", to: "a")
    XCTAssertEqual(out.messages.map(\.state), [.sending, .waiting])
    fake.gate = false
    await out.settle()
    XCTAssertEqual(fake.delivered.map(\.2), ["one", "two"])
    out.arrived("a", userTexts: ["one"])
    XCTAssertEqual(out.messages.map(\.text), ["two"])
    out.arrived("a", userTexts: ["one", "two"])
    XCTAssertTrue(out.messages.isEmpty)
  }

  /// The owner, 20:26: a new OpenCode chat, "hey", and it stood there twice until the answer came.
  func testTheFirstWordsStandThereOnceWhileTheStartGoesOn() async {
    let (out, fake) = box()
    fake.early = true
    fake.gate = true
    let id = out.start(new, text: "hey", known: [])!
    while out.starting(id)?.real == nil { await Task.yield() }
    XCTAssertEqual(out.messages("real").map(\.state), [.sending])
    out.arrived("real", userTexts: ["hey"])
    XCTAssertTrue(out.messages("real").isEmpty)
    out.send("what can you do for me", to: "real", seen: ["hey"])
    fake.gate = false
    await out.settle()
    XCTAssertEqual(fake.begun.count, 1)
    XCTAssertEqual(fake.delivered.map(\.2), ["what can you do for me"])
  }

  func testTheChatIsInTheListOnce() async throws {
    let (out, fake) = box()
    fake.gate = true
    let id = out.start(new, text: "hey", known: [])!
    var agent = Desk(demo: true).state.agents[0]
    agent.id = "real"; agent.requestId = out.messages[0].id.uuidString
    out.seen([agent])
    XCTAssertEqual(out.starting(id)?.real, "real")
    fake.gate = false
    await out.settle()
    out.seen([agent])
    XCTAssertTrue(out.starting.isEmpty)
    XCTAssertEqual(fake.begun.count, 1)
  }

  func testSentWordsDoNotComeBackIntoTheField() {
    let desk = Desk(demo: true)
    desk.type("hey", in: Fresh.key)
    desk.startChat(new, text: "hey", projectID: "p")
    desk.type("hey", in: Fresh.key)
    XCTAssertEqual(desk.drafts[Fresh.key] ?? "", "")
    desk.type("hey", in: "another-chat")
    XCTAssertEqual(desk.drafts["another-chat"], "hey")
    desk.type("h", in: Fresh.key)
    XCTAssertEqual(desk.drafts[Fresh.key], "h")
  }

  /// The owner, 20:29: "it says you can't message this session, when the answer comes then I can."
  func testTheFieldStaysWhileItAnswers() async {
    let desk = Desk(demo: true)
    var a = desk.state.agents[0]
    a.parentId = nil; a.canSend = true; a.state = .done
    desk.state.agents[0] = a
    desk.noteTakers()
    a.canSend = false; a.state = .working
    desk.state.agents[0] = a
    XCTAssertTrue(desk.takesWords(a))
    desk.drafts[a.id] = "and then this"
    desk.send(a)
    XCTAssertEqual(desk.outgoing.messages.map(\.text), ["and then this"])
    var worker = a
    worker.id = "w"; worker.parentId = a.id
    XCTAssertFalse(desk.takesWords(worker))
  }

  func testPictureFitsTheWholeViewerWithoutCropping() {
    let room = CGSize(width: 1470, height: 860)
    XCTAssertEqual(PictureEditor.size(CGSize(width: 200, height: 100), in: room), CGSize(width: 1470, height: 735))
    XCTAssertEqual(PictureEditor.size(CGSize(width: 100, height: 200), in: room), CGSize(width: 430, height: 860))
    XCTAssertEqual(PictureEditor.size(.zero, in: room), .zero)
  }

  /// The owner, 20:53: "I should be seeing 4 Codex accounts" wherever limits are.
  func testEveryAccountHasItsOwnLimit() {
    let codex = (1...4).map { LoginAccount(id: "\($0)", tool: "codex", label: $0 == 4 ? "Studio" : "abo…", name: "", state: "out", signedIn: true, windows: [.init(name: "5h", used: Double($0 * 20))]) }
    let limits = [ToolLimit(id: "claude", windows: [.init(name: "week", used: 81)], state: "ok"), ToolLimit(id: "codex", windows: [.init(name: "5h", used: 100)], state: "out")]
    let all = AccountLimit.all(limits, codex)
    XCTAssertEqual(all.filter { $0.tool == "codex" }.count, 4)
    XCTAssertEqual(Set(all.map(\.title)).count, all.count)
    XCTAssertEqual(all.first?.title, "Claude")
    XCTAssertEqual(all.first { $0.label == "Studio" }?.worst, 80)
  }

  func testADoubleReturnSendsOnce() async {
    let desk = Desk(demo: true)
    desk.drafts["0"] = "Hello"
    desk.send(desk.state.agents[0])
    XCTAssertEqual(desk.drafts["0"], "")
    desk.send(desk.state.agents[0])
    XCTAssertEqual(desk.outgoing.messages.count, 1)
    await desk.outgoing.settle()
    XCTAssertEqual(desk.chats["0"]?.messages.filter { $0.text == "Hello" }.count, 1)
  }

  func testAFailureStaysAndTriesAgainWithTheSameRequest() async {
    let (out, fake) = box()
    fake.failNext = 1
    out.send("one", to: "a")
    out.send("two", to: "a")
    await out.settle()
    let id = out.messages[0].id
    XCTAssertEqual(out.messages.map(\.state), [.failed("No network."), .waiting])
    out.retry(id)
    await out.settle()
    XCTAssertEqual(fake.delivered.map(\.2), ["one", "two"])
    XCTAssertEqual(fake.delivered[0].0, id)
  }

  func testEditGivesTheWordsBack() async {
    let (out, fake) = box()
    fake.failNext = 1
    let chat = out.start(new, text: "build it", known: [])!
    out.send("and test it", to: chat)
    await out.settle()
    let back = out.edit(out.messages[0].id)
    XCTAssertEqual(back?.text, "build it\n\nand test it")
    XCTAssertTrue(out.messages.isEmpty)
    XCTAssertTrue(out.starting.isEmpty)
  }

  func testTheRealChatTakesOverInPlace() async {
    let (out, fake) = box()
    var moved = [String]()
    out.became = { moved = [$0, $1] }
    fake.gate = true
    let chat = out.start(new, text: "build it", known: [])!
    XCTAssertTrue(Outgoing.isProvisional(chat))
    XCTAssertEqual(out.starting(chat)?.line, "Starting Claude…")
    out.send("and test it", to: chat)
    XCTAssertEqual(out.messages.map(\.state), [.sending, .waiting])
    fake.gate = false
    await out.settle()
    XCTAssertEqual(moved, [chat, "real"])
    XCTAssertEqual(fake.delivered.map(\.1), ["real"])
  }

  func testAChatTheServerDidNotNameIsFound() async {
    let (out, fake) = box()
    fake.named = nil
    let chat = out.start(new, text: "hola", known: ["old"])!
    await out.settle()
    let agent = { (id: String, at: Int) in Agent(id: id, kind: .claude, tool: "Claude Code", title: "hola", doing: "", project: "P", machine: "M",
                                                 state: .working, at: at, canSend: false, canStop: false, approvalId: nil, harness: "claude") }
    var other = agent("other", 10)
    other.requestId = UUID().uuidString
    out.send("follow-up", to: chat)
    out.seen([other])
    out.seen([agent("one", 7), agent("two", 8)])
    await out.settle()
    XCTAssertTrue(fake.delivered.isEmpty)
    XCTAssertNil(out.starting(chat)?.real)
    out.seen([agent("old", 9), other, agent("fresh", 5)])
    await out.settle()
    XCTAssertEqual(fake.delivered.map(\.1), ["fresh"])
    XCTAssertEqual(out.messages.map(\.chat), ["fresh", "fresh"])
    XCTAssertNil(out.starting(chat))
  }

  func testLeavingThePageDoesNotStopIt() async {
    let desk = Desk(demo: true)
    desk.startChat(NewChat(project: "Atlas", projectName: "Atlas", place: "mac", pick: Pick(harness: "claude"), tool: "Claude"), text: "hi", projectID: "Atlas")
    let provisional = desk.route.last!
    XCTAssertEqual(desk.selected?.title, "hi")
    XCTAssertTrue(desk.sessions(desk.projects.first { $0.name == "Atlas" }!).contains { $0.id == provisional })
    desk.fresh()
    await desk.outgoing.settle()
    XCTAssertTrue(desk.route.isEmpty)
    XCTAssertTrue(desk.state.agents.contains { $0.title == "hi" })
  }

  func testTheDemoMovesTheSamePageToTheRealChat() async {
    let desk = Desk(demo: true)
    desk.startChat(NewChat(project: "Atlas", projectName: "Atlas", place: "mac", pick: Pick(harness: "claude"), tool: "Claude"), text: "hi", projectID: "Atlas")
    let provisional = desk.route.last!
    await desk.outgoing.settle()
    let real = desk.route.last!
    XCTAssertFalse(Outgoing.isProvisional(real))
    XCTAssertEqual(desk.pageID(real), provisional)
  }

  func testRoomWorkCopiesAreNotProjects() {
    for name in ["r1-t1", "r3-t12", "r2", "r4-read", "crew-room-test"] { XCTAssertFalse(Desk.isProject(name), name) }
    for name in ["crew", "r2-d2", "rust", "fieldnotes"] { XCTAssertTrue(Desk.isProject(name), name) }
  }
}
