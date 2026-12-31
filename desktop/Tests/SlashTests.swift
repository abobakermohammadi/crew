import XCTest
@testable import Crew

@MainActor final class SlashTests: XCTestCase {
  private func command(_ name: String, _ about: String = "", hint: String? = nil, source: String = "built in") -> SlashCommand {
    SlashCommand(name: name, about: about, hint: hint, source: source)
  }

  private func sample() -> [SlashCommand] {
    [
      command("compact", "Shorten the chat so far and go on with a summary", hint: "[what to keep]"),
      command("context", "Show what fills the context"),
      command("goal", "Keep working until the goal is met", hint: "<what must be true>"),
      command("polish", "Make it shine", source: "skill"),
      command("ship", "Ship it", hint: "[tag]", source: "project"),
    ]
  }

  func testTypingFiltersByNameThenHelp() {
    let all = sample()
    XCTAssertEqual(SlashState.filter(all, ""), all)
    XCTAssertEqual(SlashState.filter(all, "go").map(\.name), ["goal"])
    XCTAssertEqual(SlashState.filter(all, "CO").map(\.name), ["compact", "context"])
    XCTAssertEqual(SlashState.filter(all, "shi").map(\.name), ["ship"])
    XCTAssertEqual(SlashState.filter(all, "summary").map(\.name), ["compact"])
    XCTAssertEqual(SlashState.filter(all, "zzz"), [])
  }

  func testSlashOnlyAsFirstCharacterAndBeforeArguments() {
    var state = SlashState(all: sample(), text: "/")
    XCTAssertEqual(state.results.map(\.name), ["compact", "context", "goal", "polish", "ship"])
    XCTAssertTrue(state.visible)
    state.type("/go")
    XCTAssertEqual(state.results.map(\.name), ["goal"])
    state.type("/goal tests pass")
    XCTAssertNil(state.query)
    XCTAssertFalse(state.visible)
    state.type("hello /goal")
    XCTAssertNil(state.query)
    state.type("/")
    XCTAssertTrue(state.visible)
    XCTAssertEqual(state.selected, 0)
  }

  func testGroupsOnlyWhenMoreThanOneSource() {
    let built = [command("compact", "Shorten"), command("context", "Show")]
    let one = SlashState(all: built, text: "/")
    XCTAssertEqual(one.sections.count, 1)
    XCTAssertNil(one.sections.first?.title)
    var mixed = SlashState(all: built + [
      command("ship", "Ship it", source: "project"),
      command("polish", "Make it shine", source: "skill"),
    ], text: "/")
    XCTAssertEqual(mixed.sections.map(\.title), ["Built in", "Project", "Skills"])
    XCTAssertEqual(mixed.sections.map { $0.commands.map(\.name) }, [["compact", "context"], ["ship"], ["polish"]])
    mixed.type("/shi")
    XCTAssertNil(mixed.sections.first?.title)
  }

  func testArrowsWrapAndTypingResetsThePick() {
    var state = SlashState(all: sample(), text: "/")
    let count = state.results.count
    XCTAssertEqual(state.selected, 0)
    XCTAssertEqual(state.key(.down), .moved)
    XCTAssertEqual(state.selected, 1)
    XCTAssertEqual(state.key(.up), .moved)
    XCTAssertEqual(state.selected, 0)
    XCTAssertEqual(state.key(.up), .moved)
    XCTAssertEqual(state.selected, count - 1)
    XCTAssertEqual(state.key(.down), .moved)
    XCTAssertEqual(state.selected, 0)
    state.key(.down)
    state.type("/g")
    XCTAssertEqual(state.selected, 0)
  }

  func testReturnAndTabTakeTheHighlightedCommand() {
    let all = sample()
    var state = SlashState(all: all, text: "/")
    state.key(.down)
    let second = state.results[1]
    XCTAssertEqual(state.key(.enter), .take(second))
    XCTAssertTrue(state.closed)
    XCTAssertFalse(state.visible)
    var other = SlashState(all: all, text: "/context")
    XCTAssertEqual(other.key(.tab), .take(all[1]))
    XCTAssertTrue(other.closed)
  }

  func testEscapeClosesUntilSlashIsTypedAgain() {
    var state = SlashState(all: sample(), text: "/")
    XCTAssertEqual(state.key(.escape), .closed)
    XCTAssertFalse(state.visible)
    XCTAssertEqual(state.key(.down), .ignored)
    state.type("/g")
    XCTAssertFalse(state.visible)
    state.type("")
    state.type("/")
    XCTAssertTrue(state.visible)
  }

  func testNoCommandsShowsNothingAndKeysPassThrough() {
    var empty = SlashState(all: [], text: "/")
    XCTAssertFalse(empty.visible)
    XCTAssertTrue(empty.sections.isEmpty)
    XCTAssertEqual(empty.key(.enter), .ignored)
    XCTAssertEqual(empty.key(.escape), .ignored)
    var none = SlashState(all: sample(), text: "/zzz")
    XCTAssertFalse(none.visible)
    XCTAssertEqual(none.key(.tab), .ignored)
  }

  func testNeedsWordsFillsTheFieldTheRestSends() {
    let goal = command("goal", "Keep working until the goal is met", hint: "<what must be true>")
    let compact = command("compact", "Shorten", hint: "[what to keep]")
    let context = command("context", "Show what fills the context")
    let ship = command("ship", "Ship it", hint: "tag", source: "project")
    XCTAssertTrue(SlashState.needsWords(goal))
    XCTAssertTrue(SlashState.needsWords(ship))
    XCTAssertTrue(SlashState.needsWords(command("mix", "", hint: "[pr] <title>")))
    XCTAssertFalse(SlashState.needsWords(compact))
    XCTAssertFalse(SlashState.needsWords(context))
    XCTAssertEqual(SlashState.filled(goal), "/goal ")
    XCTAssertEqual(SlashState.sent(context), "/context")

    let model = SlashModel()
    var field = "", sends = 0
    model.choose(goal, write: { field = $0 }, send: { sends += 1 })
    XCTAssertEqual(field, "/goal ")
    XCTAssertEqual(sends, 0)
    model.choose(context, write: { field = $0 }, send: { sends += 1 })
    XCTAssertEqual(field, "/context")
    XCTAssertEqual(sends, 1)
  }

  func testKeysGoThroughTheModelAndCloseTheList() {
    let all = sample()
    let model = SlashModel()
    model.state.all = all
    model.sync("/")
    var field = "", sends = 0
    let write: (String) -> Void = { field = $0 }, send: () -> Void = { sends += 1 }
    XCTAssertTrue(model.key(.down, text: "/", write: write, send: send))
    XCTAssertEqual(model.state.results[model.state.selected].name, "context")
    XCTAssertTrue(model.key(.enter, text: "/", write: write, send: send))
    XCTAssertEqual(field, "/context")
    XCTAssertEqual(sends, 1)
    XCTAssertFalse(model.visible)
    XCTAssertFalse(model.key(.escape, text: "/", write: write, send: send))
  }

  func testAtMostEightRowsAreVisible() {
    let many = (0..<12).map { command(String(format: "cmd%02d", $0), "Help") }
    let state = SlashState(all: many, text: "/")
    XCTAssertEqual(state.results.count, 12)
    XCTAssertEqual(state.height, 12 + 8 * 34)
    XCTAssertEqual(SlashState(all: Array(many.prefix(3)), text: "/").height, 12 + 3 * 34)
  }

    func testArrowsFollowTheGroupsOnTheScreen() {
        var state = SlashState()
        state.all = [SlashCommand(name: "a", about: "", source: "user"), SlashCommand(name: "b", about: "", source: "skill"), SlashCommand(name: "c", about: "", source: "user")]
        state.type("/")
        XCTAssertEqual(state.sections.map { $0.commands.map(\.name) }, [["a", "c"], ["b"]])
        XCTAssertEqual(state.results.map(\.name), ["a", "c", "b"])
        _ = state.key(.down)
        XCTAssertEqual(state.results[state.selected].name, "c")
    }
}
