import XCTest
@testable import Crew

@MainActor final class MentionTests: XCTestCase {
  private func file(_ path: String) -> MentionFile { MentionFile(path: path, kind: "file") }
  private func folder(_ path: String) -> MentionFile { MentionFile(path: path, kind: "folder") }

  private func sample() -> [MentionFile] {
    [
      file("src/main.js"),
      file("src/App.swift"),
      file("README.md"),
      file("docs/guide.md"),
      file("src/main.test.js"),
      folder("src"),
      folder("docs"),
    ]
  }

  func testAskIsTheLastAtSignBeforeAWord() {
    XCTAssertNil(MentionState.query(in: ""))
    XCTAssertNil(MentionState.query(in: "hello"))
    XCTAssertNil(MentionState.query(in: "me@example.com"))
    XCTAssertNil(MentionState.query(in: "a@b @c d"))
    XCTAssertEqual(MentionState.query(in: "@"), "")
    XCTAssertEqual(MentionState.query(in: "@src"), "src")
    XCTAssertEqual(MentionState.query(in: "@src/main.js"), "src/main.js")
    XCTAssertEqual(MentionState.query(in: "look at @sr"), "sr")
    XCTAssertEqual(MentionState.query(in: "line\n@sr"), "sr")
    XCTAssertEqual(MentionState.query(in: "hi (@sr"), "sr")
    XCTAssertNil(MentionState.query(in: "@src "))
    XCTAssertNil(MentionState.query(in: "hello @foo bar"))
    XCTAssertNil(MentionState.query(in: "x@"))
  }

  func testQuotedAskHoldsSpacesUntilItsClosingQuote() {
    XCTAssertEqual(MentionState.query(in: #"see @"my f"#), "my f")
    XCTAssertEqual(MentionState.query(in: #"see @"docs/my guide.md"#), "docs/my guide.md")
    XCTAssertNil(MentionState.query(in: #"@"docs/my guide.md""#))
    XCTAssertEqual(MentionState.query(in: #"@"docs/my guide.md" @re"#), "re")
    XCTAssertNil(MentionState.query(in: #"@"docs/my guide.md" and more"#))
    XCTAssertEqual(MentionState.query(in: #"hi @"#), "")
  }

  func testFilterRewardsNameThenPathAndKeepsRecentOrderOnTies() {
    let all = sample()
    XCTAssertEqual(MentionState.filter(all, "").map(\.path), all.map(\.path))
    XCTAssertEqual(MentionState.filter(all, "  ").map(\.path), all.map(\.path))
    XCTAssertEqual(MentionState.filter(all, "ma").map(\.path), ["src/main.js", "src/main.test.js"])
    XCTAssertEqual(MentionState.filter(all, "README").map(\.path), ["README.md"])
    XCTAssertEqual(MentionState.filter(all, "src").map(\.path), ["src", "src/main.js", "src/App.swift", "src/main.test.js"])
    XCTAssertEqual(MentionState.filter(all, "guide").map(\.path), ["docs/guide.md"])
    XCTAssertEqual(MentionState.filter(all, "guide.md").map(\.path), ["docs/guide.md"])
    XCTAssertEqual(MentionState.filter(all, "docs/gu").map(\.path), ["docs/guide.md"])
    XCTAssertEqual(MentionState.filter(all, "zzz"), [])
  }

  func testFuzzyMatchesLettersInOrder() {
    let all = sample()
    XCTAssertEqual(MentionState.filter(all, "sm").map(\.path), ["src/main.js", "src/main.test.js", "docs/guide.md"])
    XCTAssertEqual(MentionState.filter(all, "mj").map(\.path), ["src/main.js", "src/main.test.js"])
    XCTAssertEqual(MentionState.filter(all, "appsw").map(\.path), ["src/App.swift"])
    XCTAssertEqual(MentionState.filter(all, "mjs").map(\.path), ["src/main.js", "src/main.test.js"])
    XCTAssertEqual(MentionState.filter(all, "qzx"), [])
  }

  func testAtMostEightRowsAndArrowsWrap() {
    let many = (0..<12).map { file("f\($0).txt") }
    var state = MentionState(all: many, text: "@")
    XCTAssertTrue(state.visible)
    XCTAssertEqual(state.results.count, MentionState.maxVisible)
    let list = state.results
    XCTAssertEqual(state.height, MentionState.pad * 2 + MentionState.rowHeight * CGFloat(list.count))
    XCTAssertEqual(state.key(.up), .moved)
    XCTAssertEqual(state.selected, list.count - 1)
    XCTAssertEqual(state.key(.down), .moved)
    XCTAssertEqual(state.selected, 0)
    XCTAssertEqual(state.key(.down), .moved)
    XCTAssertEqual(state.selected, 1)
    state.type("@f11")
    XCTAssertEqual(state.selected, 0)
    XCTAssertEqual(state.results.map(\.path), ["f11.txt"])
  }

  func testReturnAndTabTakeThePickButNeverWithoutRows() {
    let all = sample()
    var state = MentionState(all: all, text: "@")
    state.key(.down)
    let picked = state.results[1]
    XCTAssertEqual(state.key(.enter), .take(picked))
    XCTAssertTrue(state.closed)
    XCTAssertFalse(state.visible)

    var other = MentionState(all: all, text: "@gu")
    XCTAssertEqual(other.key(.tab), .take(file("docs/guide.md")))
    XCTAssertEqual(other.stateDescription, "closed")

    var empty = MentionState(all: [], text: "@")
    XCTAssertFalse(empty.visible)
    XCTAssertEqual(empty.key(.enter), .ignored)
    XCTAssertEqual(empty.key(.enter), .ignored)
    XCTAssertEqual(empty.key(.escape), .ignored)
    XCTAssertFalse(empty.closed)

    var gone = MentionState(all: all, text: "@zzz")
    XCTAssertFalse(gone.visible)
    XCTAssertEqual(gone.key(.escape), .ignored)
  }

  func testEscapeClosesAndTypingAgainReopensOnlyAfterTheAskEnds() {
    var state = MentionState(all: sample(), text: "@")
    XCTAssertEqual(state.key(.escape), .closed)
    XCTAssertFalse(state.visible)
    state.type("@s")
    XCTAssertFalse(state.visible)
    state.type("@s ")
    state.type("@s")
    XCTAssertTrue(state.visible)
    state.type("mail me@x.com")
    XCTAssertFalse(state.visible)
    state.type("mail me@x.com @s")
    XCTAssertTrue(state.visible)
  }

  func testChoosingPutsThePathInAsOneWordAndQuotesSpaces() {
    var state = MentionState(all: sample(), text: "look at @sr")
    XCTAssertEqual(state.key(.enter), .take(folder("src")))
    let first = MentionState.inserting(file("src/main.js"), in: "look at @sr")
    XCTAssertEqual(first, "look at @src/main.js ")

    XCTAssertEqual(MentionState.inserting(folder("src"), in: "look at @sr"), "look at @src/ ")
    XCTAssertEqual(MentionState.inserting(file("docs/my guide.md"), in: "see @m"), #"see @"docs/my guide.md" "#)
    XCTAssertEqual(MentionState.inserting(file("docs/my guide.md"), in: #"see @"my g"#), #"see @"docs/my guide.md" "#)
    XCTAssertEqual(MentionState.inserting(file("README.md"), in: "@src/main.js and @re"), "@src/main.js and @README.md ")
    XCTAssertEqual(MentionState.inserting(file("src/App.swift"), in: "mail me@x.com @ap"), "mail me@x.com @src/App.swift ")
    XCTAssertEqual(MentionState.inserting(folder("my folder"), in: "@my"), #"@"my folder/" "#)
    XCTAssertEqual(MentionState.inserting(file("src/main.js"), in: "@"), "@src/main.js ")
  }

  func testAfterAChosenQuotedWordTheAskIsOver() {
    let rest = MentionState.inserting(file("docs/my guide.md"), in: "@my")
    XCTAssertEqual(rest, #"@"docs/my guide.md" "#)
    XCTAssertNil(MentionState.query(in: rest))
    var state = MentionState(all: [file("docs/my guide.md"), file("README.md")], text: "@my")
    let picked = state.results.first { $0.path == "docs/my guide.md" }
    XCTAssertNotNil(picked)
    state.type(rest)
    XCTAssertFalse(state.visible)
  }

  func testShorterNamesComeFirstAndAFolderBeatsItsFiles() {
    let shorter = [file("src/notebook.md"), file("notes.md"), folder("src/notes")]
    XCTAssertEqual(MentionState.filter(shorter, "not").map(\.path), ["src/notes", "notes.md", "src/notebook.md"])
    let mixed = [file("src/apple.md"), folder("src/app"), file("App.swift")]
    XCTAssertEqual(MentionState.filter(mixed, "app").map(\.path), ["src/app", "src/apple.md", "App.swift"])
  }
}

private extension MentionState {
  var stateDescription: String { closed ? "closed" : "open" }
}
