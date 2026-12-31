import XCTest
@testable import Crew

final class DiffColorsTests: XCTestCase {
  func testWordsThatChanged() {
    let r = CodeColors.changed("let a = first(x)", "let a = second(x)")
    XCTAssertEqual(r?.old, 8..<13)
    XCTAssertEqual(r?.new, 8..<14)
    XCTAssertNil(CodeColors.changed("completely different", "nothing alike here"))
    let marks = CodeColors.marks([.init(sign: "-", text: "x = 1"), .init(sign: "+", text: "x = 2"), .init(sign: " ", text: "y")])
    XCTAssertEqual(marks, [0: 4..<5, 1: 4..<5])
    XCTAssertTrue(CodeColors.spans("let n = 1 // note", file: "a.swift").map(\.1) == [.word, .number, .comment])
    XCTAssertTrue(CodeColors.spans("anything", file: "a.md").isEmpty)
  }
  func testTerminalLinks() {
    let folder = URL(fileURLWithPath: "/tmp/p")
    XCTAssertEqual(TerminalLinks.target("src/a.swift:12:3", folder: folder), .file(folder.appending(path: "src/a.swift").standardizedFileURL, line: 12))
    XCTAssertEqual(TerminalLinks.target("https://example.com/x.", folder: folder), .web(URL(string: "https://example.com/x")!))
    XCTAssertNil(TerminalLinks.target("ssh://host", folder: folder))
  }
}
