import XCTest
@testable import Crew

@MainActor final class SimpleTests: XCTestCase {
  func testTaskInstructionsGetAShortName() {
    XCTAssertEqual(ShortName.of("Read docs/MAC-POLISH-TASK.md in this repo and do exactly that."), "Mac polish")
    XCTAssertEqual(ShortName.of("Read docs/SAFETY-REVIEW-2-TASK.md in this repo and do exactly that."), "Safety review 2")
    XCTAssertEqual(ShortName.of("read `docs/ALFRED_MEMORY_TASK.md` and follow it"), "Alfred memory")
    XCTAssertEqual(ShortName.of("Read docs/COOL-TASK.md."), "Cool")
  }

  func testPlainSentencesStayAsTheyAre() {
    for title in ["Apple Watch AI agent interface", "Fix the links in README.md",
                  "Read README.md and tell me what is wrong with it", "Read the logs and do a summary",
                  "Test from Crew.", "Read TASK.md", ""] {
      XCTAssertEqual(ShortName.of(title), title)
    }
  }

  func testOnlyTheOwnerChangesThePanels() throws {
    let name = "crew.simple.test"
    let store = try XCTUnwrap(UserDefaults(suiteName: name))
    store.removePersistentDomain(forName: name)
    defer { store.removePersistentDomain(forName: name) }
    let first = Desk(demo: true, store: store)
    XCTAssertTrue(first.sidebar)
    XCTAssertFalse(first.sheetOpen)
    XCTAssertFalse(first.roomBoard)
    // Going through the pages touches none of them.
    first.open("chief")
    first.openRoom("demo1")
    first.openRooms()
    first.openThreads()
    first.fresh()
    XCTAssertTrue(first.sidebar)
    XCTAssertFalse(first.sheetOpen)
    XCTAssertFalse(first.roomBoard)
    first.sidebar = false
    first.sheetOpen = true
    let next = Desk(demo: true, store: store)
    XCTAssertFalse(next.sidebar)
    XCTAssertTrue(next.sheetOpen)
    next.sidebar = true
    XCTAssertTrue(Desk(demo: true, store: store).sidebar)
  }

  func testLetItRunIsNeverPickedForYou() throws {
    let name = "crew.mode.test"
    let store = try XCTUnwrap(UserDefaults(suiteName: name))
    store.removePersistentDomain(forName: name)
    defer { store.removePersistentDomain(forName: name) }
    let desk = Desk(demo: true, store: store)
    let modes = Desk.tools[0].modes ?? []
    XCTAssertEqual(desk.rememberedMode(for: "claude", among: modes), "ask")
    desk.rememberMode("edits", for: "claude")
    XCTAssertEqual(desk.rememberedMode(for: "claude", among: modes), "edits")
    desk.rememberMode("full", for: "claude")
    XCTAssertEqual(desk.rememberedMode(for: "claude", among: modes), "ask")
  }

  func testRoomCardSaysOnlyWhatIsThere() {
    var room = RoomDemo.rooms[0]
    XCTAssertEqual(RoomCardWords.now(room, messages: []), "Sonnet: Editing Home.swift")
    XCTAssertEqual(RoomCardWords.state(room), "Round 4")
    room.state = .asking
    XCTAssertEqual(RoomCardWords.now(room, messages: [RoomMessage(id: "1", from: "opus", kind: "question", text: "May Terra change it?")]), "May Terra change it?")
    XCTAssertNil(RoomCardWords.wishes([]))
    let wishes = RoomCardWords.wishes(RoomDemo.cards)
    XCTAssertEqual(wishes?.done, 1)
    XCTAssertEqual(wishes?.all, 5)
  }

  func testPathsGoBehindTheWords() {
    XCTAssertEqual(Desk.adding(["/a/b.txt", "/a/c d.png"], to: "Look at"), "Look at /a/b.txt \"/a/c d.png\" ")
    XCTAssertEqual(Desk.adding(["/a"], to: ""), "/a ")
  }

  func testChatsSortThreeWays() {
    let agent = { (id: String, title: String, state: AgentState, at: Int) in
      Agent(id: id, kind: .claude, tool: "Claude Code", title: title, doing: "", project: "P", machine: "M",
            state: state, at: at, canSend: true, canStop: false, approvalId: nil)
    }
    let chats = [agent("1", "b", .idle, 3), agent("2", "c", .waiting, 1), agent("3", "a", .working, 2)]
    XCTAssertEqual(FolderSort.newest.apply(chats).map(\.id), ["1", "3", "2"])
    XCTAssertEqual(FolderSort.name.apply(chats).map(\.id), ["3", "1", "2"])
    XCTAssertEqual(FolderSort.needs.apply(chats).map(\.id), ["2", "3", "1"])
  }

  func testOneButtonAndEscapeCloseThePanel() {
    let desk = Desk(demo: true)
    desk.open("chief")
    XCTAssertFalse(desk.panelOpen)
    desk.togglePanel()
    XCTAssertTrue(desk.panelOpen)
    desk.togglePanel()
    XCTAssertFalse(desk.panelOpen)
    desk.open("0")
    XCTAssertFalse(desk.panelOpen)
    desk.togglePanel()
    XCTAssertNotNil(desk.inspector)
    desk.back()
    XCTAssertFalse(desk.panelOpen)
    XCTAssertEqual(desk.selected?.id, "0")
    // The living board has its chat beside it from the start, and Back leaves the room at once.
    desk.openRoom("demo1")
    XCTAssertTrue(desk.panelOpen)
    desk.back()
    XCTAssertNil(desk.roomRoute)
    // The older layout: the board is the panel.
    desk.roomLive = false
    desk.openRoom("demo1")
    XCTAssertFalse(desk.panelOpen)
    desk.togglePanel()
    XCTAssertTrue(desk.roomBoard)
    desk.back()
    XCTAssertFalse(desk.roomBoard)
    XCTAssertEqual(desk.roomRoute, "demo1")
  }
}

final class AirTests: XCTestCase {
  func testChatBlocksHaveRoom() {
    XCTAssertEqual(Markdown.gap(after: nil, before: .text("a")), 0)
    XCTAssertEqual(Markdown.gap(after: .text("a"), before: .text("b")), 11)
    XCTAssertEqual(Markdown.gap(after: .text("a"), before: .heading(2, "b")), 24)
    XCTAssertEqual(Markdown.gap(after: .heading(2, "b"), before: .text("a")), 8)
    XCTAssertEqual(Markdown.gap(after: .item(0, "•", "a"), before: .item(0, "•", "b")), 6)
    XCTAssertEqual(Markdown.gap(after: .item(0, "•", "a"), before: .text("b")), 20)
    XCTAssertEqual(Markdown.gap(after: .text("a"), before: .text("**Next:**")), 20)
  }
}

@MainActor final class ChatTests: XCTestCase {
  private func step(_ name: String, _ text: String) -> ChatMessage { .init(id: UUID().uuidString, role: .tool, text: text, status: "ok", name: name) }

  func testStepsBecomeOneLine() {
    XCTAssertEqual(Activity.summary([step("Read", "a"), step("Read", "b"), step("Bash", "swift test -c release")]), "Read 2 files, ran the tests")
  }

  func testEveryArgumentGoesToTheShellAlone() {
    let way = ChatWay(command: "claude", args: ["--resume", "a'; rm -rf x"], cwd: "/tmp/$(x)", env: ["CLAUDE_CONFIG_DIR": "/a b"])
    XCTAssertEqual(Ways.script(way), "#!/bin/zsh -il\nrm -f -- \"$0\"\nexport CLAUDE_CONFIG_DIR='/a b'\ncd -- '/tmp/$(x)' || exit 1\nexec 'claude' '--resume' 'a'\\''; rm -rf x'\n")
    XCTAssertNil(Ways.script(ChatWay(command: "claude", env: ["A;B": "1"])))
    XCTAssertNil(Ways.script(ChatWay(command: "claude", cwd: "relative")))
    XCTAssertNil(Ways.link(ChatWay(url: "file:///etc/hosts")))
    XCTAssertNotNil(Ways.link(ChatWay(url: "codex://threads/1")))
    XCTAssertFalse(Ways.usable(nil, here: true))
    XCTAssertFalse(Ways.usable(way, here: false))
  }

  func testArchivedChatsLeaveTheListsAndComeBack() async {
    let desk = Desk(demo: true)
    let folder = desk.folders.first { $0.name == "Fieldnotes" }!
    desk.open("0")
    desk.archive("0", true)
    while desk.busy { await Task.yield() }
    XCTAssertFalse(desk.sessions(folder).contains { $0.id == "0" })
    XCTAssertEqual(desk.archivedSessions(folder).map(\.id), ["0"])
    XCTAssertTrue(desk.route.isEmpty)
    XCTAssertFalse(desk.workingNow.contains { $0.id == "0" })
    desk.archive("0", false)
    while desk.busy { await Task.yield() }
    XCTAssertTrue(desk.sessions(folder).contains { $0.id == "0" })
    desk.rename("0", "  Trains  ")
    while desk.busy { await Task.yield() }
    XCTAssertEqual(desk.state.agents.first { $0.id == "0" }?.title, "Trains")
  }

  func testActivityCardsBringThemselvesBack() {
    let desk = Desk(demo: true)
    XCTAssertFalse(desk.activityOpen)
    desk.hiddenCards = ["todo"]
    desk.toggleActivity()
    XCTAssertTrue(desk.hiddenCards.isEmpty)
    desk.toggleActivity()
    XCTAssertFalse(desk.activityOpen)
  }
}

@MainActor final class ZoomTests: XCTestCase {
  func testZoomStaysBetweenItsEndsAndIsRemembered() throws {
    let name = "crew.zoom.test"
    let store = try XCTUnwrap(UserDefaults(suiteName: name))
    store.removePersistentDomain(forName: name)
    defer { store.removePersistentDomain(forName: name); Look.zoom = 1 }
    let desk = Desk(demo: true, store: store)
    for _ in 0..<10 { desk.zoom(by: -1) }
    XCTAssertEqual(desk.zoom, 0.8)
    for _ in 0..<10 { desk.zoom(by: 1) }
    XCTAssertEqual(desk.zoom, 1.3)
    XCTAssertEqual(Desk(demo: true, store: store).zoom, 1.3)
    desk.zoom(by: 0)
    XCTAssertEqual(Look.zoom, 1)
  }
}

@MainActor final class SpaceTests: XCTestCase {
  func testFreeAndCleanupComeFromTheServersNumbersOnly() {
    let space = Desk.sampleSpace
    XCTAssertEqual(space.rows.last?.name, "Free")
    XCTAssertEqual(space.rows.last?.tokens, 469_000)
    XCTAssertEqual(space.rows.first?.name, "Tools and setup")
    XCTAssertNil(space.untilCleanup)
    XCTAssertEqual(SpaceParts(total: 100, max: 1000, parts: [.init(name: "Reserved", tokens: 100)]).untilCleanup, 800)
    XCTAssertNil(SpaceParts(total: 100, parts: [.init(name: "Answers", tokens: 100)]).rows.first?.share)
  }
}

final class KeeperTests: XCTestCase {
  private func at(_ s: Double) -> Date { Date(timeIntervalSince1970: s) }

  func testStartsOnlyAfterTwoMisses() {
    var rule = KeeperRule()
    XCTAssertFalse(rule.looked(up: true, now: at(0)))
    XCTAssertFalse(rule.looked(up: false, now: at(30)))
    XCTAssertFalse(rule.looked(up: true, now: at(60)))
    XCTAssertFalse(rule.looked(up: false, now: at(90)))
    XCTAssertTrue(rule.looked(up: false, now: at(120)))
  }

  func testWaitsLongerEachTimeItDoesNotHelp() {
    var rule = KeeperRule()
    var started = [Double]()
    for t in stride(from: 30.0, through: 1200, by: 30) where rule.looked(up: false, now: at(t)) { started.append(t) }
    XCTAssertEqual(started, [60, 90, 150, 270, 570, 870, 1170])
  }

  func testAnAnswerAndASleepForgetTheWaits() {
    var rule = KeeperRule()
    for t in [30.0, 60, 90, 150] { _ = rule.looked(up: false, now: at(t)) }
    XCTAssertFalse(rule.looked(up: true, now: at(180)))
    XCTAssertEqual(rule.starts, 0)
    for t in [210.0, 240] { _ = rule.looked(up: false, now: at(t)) }
    rule.woke()
    XCTAssertFalse(rule.looked(up: false, now: at(243)))
    XCTAssertTrue(rule.looked(up: false, now: at(248)))
  }

  func testNothingListeningIsAMiss() {
    XCTAssertFalse(Keeper.listening(1))
  }
}

final class HealthPageTests: XCTestCase {
  func testOnePlainSentence() {
    var h = MachineHealth(name: "M", heat: 54, diskFree: 8e9, diskTotal: 245e9)
    XCTAssertEqual(HealthWords.headline(h).title, "Your Mac is fine")
    XCTAssertEqual(HealthWords.headline(h).detail, "Cool, nothing stuck, only the storage is getting low")
    h.heat = 91
    h.apps = [.init(id: "1", name: "Chrome", cpu: 80)]
    XCTAssertEqual(HealthWords.headline(h).title, "Your Mac is hot: Chrome uses most")
    XCTAssertEqual(HealthWords.headline(nil).title, "No reading yet")
  }

  func testHistoryKeepsTenMinutesAndNothingEarlier() {
    let at = { (s: Double) in HealthSample(at: Date(timeIntervalSince1970: s)) }
    let kept = HealthWords.keep([at(0), at(500)], at(700))
    XCTAssertEqual(kept.map(\.at.timeIntervalSince1970), [500, 700])
  }

  func testTimeUntilAReset() {
    let now = Date(timeIntervalSince1970: 1000)
    XCTAssertEqual(HealthWords.until((1000 + 3600) * 1000, now: now), "1 h")
    XCTAssertEqual(HealthWords.until((1000 + 3 * 86400) * 1000, now: now), "3 days")
    XCTAssertEqual(HealthWords.until(nil, now: now), "")
  }
}

final class ReleaseTests: XCTestCase {
  private func at(_ s: Double) -> Date { Date(timeIntervalSince1970: s) }

  func testTheNewestIsTriedTwiceThenTheOneBefore() {
    var rule = KeeperRule()
    XCTAssertFalse(rule.looked(up: false, now: at(2)))
    XCTAssertTrue(rule.looked(up: false, now: at(6)))
    XCTAssertEqual(rule.copy, 0)
    XCTAssertTrue(rule.died(now: at(9)))
    XCTAssertEqual(rule.copy, 0)
    XCTAssertTrue(rule.died(now: at(12)))
    XCTAssertEqual(rule.copy, 1)
    XCTAssertTrue(rule.died(now: at(15)))
    XCTAssertTrue(rule.died(now: at(18)))
    XCTAssertEqual(rule.copy, 2)
    XCTAssertTrue(rule.died(now: at(21)))
    // Everything was tried: now the waits hold.
    XCTAssertFalse(rule.died(now: at(24)))
    _ = rule.looked(up: true, now: at(30))
    XCTAssertEqual(rule.copy, 0)
  }

  func testCopiesInOrderAndOnlyRealOnes() throws {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString).resolvingSymlinksInPath()
    defer { try? FileManager.default.removeItem(at: root) }
    for name in ["releases/a", "releases/b", "repo"] {
      try FileManager.default.createDirectory(at: root.appending(path: name + "/gateway"), withIntermediateDirectories: true)
      try Data().write(to: root.appending(path: name + "/gateway/server.mjs"))
    }
    let releases = root.appending(path: "releases")
    XCTAssertEqual(LocalCrew.folders(releases: releases, home: root.appending(path: "repo")).map(\.lastPathComponent), ["repo"])
    try FileManager.default.createSymbolicLink(atPath: releases.appending(path: "current").path, withDestinationPath: "b")
    try FileManager.default.createSymbolicLink(atPath: releases.appending(path: "previous").path, withDestinationPath: "a")
    XCTAssertEqual(LocalCrew.folders(releases: releases, home: root.appending(path: "repo")).map(\.lastPathComponent), ["b", "a", "repo"])
  }
}

@MainActor final class SettingsTests: XCTestCase {
  func testOldPagesOpenInTheWindowAndEscapeCloses() {
    let desk = Desk(demo: true)
    desk.open("0")
    for (panel, page) in [(Panel.accounts, SettingsPage.accounts), (.memory, .alfred), (.phone, .devices), (.stats, .mac)] {
      desk.panel = panel
      XCTAssertNil(desk.panel)
      XCTAssertEqual(desk.settings, page)
    }
    desk.back()
    XCTAssertNil(desk.settings)
    XCTAssertEqual(desk.selected?.id, "0")
  }

  func testSearchFindsPagesAndOnlyRealOnes() {
    XCTAssertEqual(SettingsPage.matching("qr").flatMap { $0 }, [.devices])
    XCTAssertFalse(SettingsPage.matching("").flatMap { $0 }.contains(.plugins))
    XCTAssertEqual(Profile.name("  Sam "), "Sam")
    XCTAssertEqual(Profile.initial("sam"), "S")
    XCTAssertFalse(Profile.name("").isEmpty)
  }

  func testTheNowMarkAndTheTightestLimit() {
    let now = Date(timeIntervalSince1970: 0)
    XCTAssertEqual(UsageWords.now(LimitWindow(name: "5h", used: 1, resetsAt: 9_000_000), at: now), 0.5)
    XCTAssertNil(UsageWords.now(LimitWindow(name: "month", used: 1, resetsAt: 9_000_000), at: now))
    XCTAssertEqual(UsageWords.tightest([ToolLimit(id: "a", windows: [.init(name: "5h", used: 3, resetsAt: nil), .init(name: "week", used: 79, resetsAt: nil)], state: "ok")])?.used, 79)
  }

  func testChatsElsewhereWearASign() {
    let desk = Desk(demo: true)
    desk.state.machines = [.init(name: "MacBook", connected: true), .init(name: "Studio", connected: false)]
    var a = desk.state.agents[0]
    XCTAssertNil(desk.elsewhere(a))
    a.machine = "Cloud"
    XCTAssertEqual(desk.elsewhere(a)?.icon, "cloud")
    a.machine = "Studio"
    XCTAssertEqual(desk.elsewhere(a)?.offline, true)
  }
}

@MainActor final class CopyTests: XCTestCase {
  func testTerminalLineQuotesEveryWord() {
    XCTAssertEqual(Ways.line(ChatWay(command: "claude", args: ["--resume", "a b"], cwd: "/x y")), "cd -- '/x y' && 'claude' '--resume' 'a b'")
    XCTAssertNil(Ways.line(ChatWay()))
  }
  func testEditPutsTheWordsBackAndTryAgainSendsThem() async {
    let desk = Desk(demo: true)
    desk.drafts["0"] = ""
    desk.again("Why?", in: desk.state.agents[0], send: false)
    XCTAssertEqual(desk.drafts["0"], "Why?")
    desk.again("Once more", in: desk.state.agents[0], send: true)
    await desk.outgoing.settle()
    XCTAssertEqual(desk.chats["0"]?.messages.last?.text, "Once more")
  }
  func testTheCardsButtonAlwaysDoesSomething() {
    let desk = Desk(demo: true)
    desk.open("0")
    XCTAssertTrue(ActivityCards.showing(desk.state.agents[0], desk).contains(.limits))
    desk.cardsFit = false
    desk.cardsButton()
    XCTAssertTrue(desk.cardsOver)
    desk.cardsFit = true
    desk.togglePanel()
    desk.cardsButton()
    XCTAssertFalse(desk.panelOpen)
    XCTAssertTrue(desk.activityOpen)
  }
}

@MainActor final class ForkTests: XCTestCase {
  func testForkOnlyWhereTheToolCan() {
    var a = Desk(demo: true).state.agents[0]
    XCTAssertFalse(Desk.canFork(a, last: true))
    a.canFork = "end"
    XCTAssertTrue(Desk.canFork(a, last: true))
    XCTAssertFalse(Desk.canFork(a, last: false))
    a.canFork = "any"
    XCTAssertTrue(Desk.canFork(a, last: false))
  }
  func testAForkOpensAndPointsBack() async {
    let desk = Desk(demo: true)
    desk.open("0")
    desk.fork(desk.state.agents[0])
    while desk.forking != nil { await Task.yield() }
    XCTAssertEqual(desk.selected?.forkedFrom, "0")
    XCTAssertEqual(desk.chats["0"]?.messages.count, desk.chats[desk.route.last!]?.messages.count)
  }
  func testPluginsOnlyWhenTheServerHasThem() {
    XCTAssertFalse(SettingsPage.matching("").flatMap { $0 }.contains(.plugins))
    XCTAssertTrue(SettingsPage.matching("", plugins: true).flatMap { $0 }.contains(.plugins))
  }
}
