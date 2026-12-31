import XCTest
@testable import Crew

@MainActor final class SkillsTests: XCTestCase {
  func testFilterMatchesNameSummaryAuthorAndRepo() {
    XCTAssertTrue(SkillsLogic.matches("", "writing-plans", "Turn a goal"))
    XCTAssertTrue(SkillsLogic.matches("  PLAN ", "writing-plans", "Turn a goal"))
    XCTAssertTrue(SkillsLogic.matches("obra", "writing-plans", "Jesse Vincent", "obra/superpowers"))
    XCTAssertFalse(SkillsLogic.matches("spreadsheet", "writing-plans", "Turn a goal"))
  }

  func testDefaultSelectionSkipsExistingDestinations() {
    let dests = [
      SkillDestination(id: "claude", name: "Claude", folder: "~/.claude/skills", target: "~/.claude/skills/x", exists: true),
      SkillDestination(id: "codex", name: "Codex", folder: "~/.codex/skills", target: "~/.codex/skills/x", exists: false),
      SkillDestination(id: "opencode", name: "OpenCode", folder: "~/.agents/skills", target: "~/.agents/skills/x", exists: false),
    ]
    XCTAssertEqual(SkillsLogic.defaultSelection(for: dests), Set(["codex", "opencode"]))
  }

  func testShownFilesIncludePathsAndChecksums() {
    let preview = SkillPreview(
      id: "writing-plans", name: "writing-plans", title: "Writing plans",
      summary: "Plan first", author: "Jesse Vincent", license: "MIT",
      repository: "obra/superpowers", commit: String(repeating: "a", count: 40),
      files: [SkillFilePreview(path: "SKILL.md", sha256: "abc123", text: "# Plan", size: 6, script: false)],
      destinations: [])
    XCTAssertEqual(SkillsLogic.shownFiles(for: preview), [["path": "SKILL.md", "sha256": "abc123"]])
  }

  func testDemoDataHasTenSkillsAndFourTools() {
    let data = SkillsDemo.initial()
    XCTAssertEqual(data.tools.map(\.id), ["claude", "codex", "opencode", "antigravity"])
    XCTAssertEqual(data.catalog.count, 10)
    XCTAssertEqual(data.links.map(\.id), ["docx", "pdf", "pptx", "xlsx"])
  }

  func testSettingsMatchingPlacesSkillsBesidePlugins() {
    let groups = SettingsPage.matching("", plugins: true, skills: true)
    let first = groups[0]
    guard let p = first.firstIndex(of: .plugins), let s = first.firstIndex(of: .skills) else {
      return XCTFail("Expected both plugins and skills in group 0")
    }
    XCTAssertEqual(s, p + 1)
    XCTAssertFalse(SettingsPage.matching("", plugins: false, skills: false)[0].contains(.skills))
  }
}
