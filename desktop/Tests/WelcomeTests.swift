import XCTest
@testable import Crew

final class WelcomeTests: XCTestCase {
  private func helloJSONData() throws -> Data {
    let url = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .appendingPathComponent("web/hello.json")
    return try Data(contentsOf: url)
  }

  func testTopicsPerDeviceFromSingleJSON() throws {
    let data = try helloJSONData()

    let mac = try XCTUnwrap(WelcomeRule.decodeTopicsJSON(data, device: "mac"))
    let win = try XCTUnwrap(WelcomeRule.decodeTopicsJSON(data, device: "windows"))
    let pc = try XCTUnwrap(WelcomeRule.decodeTopicsJSON(data, device: "pc"))
    let iphone = try XCTUnwrap(WelcomeRule.decodeTopicsJSON(data, device: "iphone"))
    let mini = try XCTUnwrap(WelcomeRule.decodeTopicsJSON(data, device: "mini"))

    XCTAssertEqual(mac.topics.map(\.id), ["chats", "rooms", "safety", "accounts", "connectors", "devices", "telegram", "sharing", "limits"])
    XCTAssertTrue(win.topics.contains { $0.id == "rooms" })
    XCTAssertTrue(iphone.topics.contains { $0.id == "rooms" })
    XCTAssertFalse(pc.topics.contains { $0.id == "rooms" })
    XCTAssertFalse(mini.topics.contains { $0.id == "sharing" })

    // On PC alone (and non-Mac), never promise rooms or the agents' browser.
    for topic in pc.topics {
      XCTAssertNotEqual(topic.target, "browser")
      for s in topic.sentences {
        XCTAssertFalse(s.localizedCaseInsensitiveContains("built-in browser"), s)
      }
    }
    XCTAssertFalse(mac.topics.flatMap(\.sentences).isEmpty)
  }

  func testTalkProgressionReducedMotionAndTapReveal() throws {
    let data = try helloJSONData()
    let mac = try XCTUnwrap(WelcomeRule.decodeTopicsJSON(data, device: "mac"))

    var timed = WelcomeTalk()
    timed.start(mac, reducedMotion: false)
    XCTAssertEqual(timed.stage, .intro)
    XCTAssertTrue(timed.typing)
    XCTAssertEqual(timed.entries.count, 1) // the greeting is there at once
    XCTAssertFalse(timed.pending.isEmpty)

    XCTAssertTrue(timed.revealNext())
    XCTAssertEqual(timed.entries.count, 2)
    timed.revealAll()
    XCTAssertFalse(timed.typing)
    XCTAssertTrue(timed.pending.isEmpty)
    XCTAssertEqual(timed.entries.count, 1 + mac.intro.count)

    var reduced = WelcomeTalk()
    reduced.start(mac, reducedMotion: true)
    XCTAssertFalse(reduced.typing)
    XCTAssertEqual(reduced.entries.count, 1 + mac.intro.count)

    reduced.submitName("  Sam\n  ", toolsSummary: "I found Codex.", reducedMotion: true)
    XCTAssertEqual(reduced.stage, .tools)
    XCTAssertEqual(reduced.name, "Sam")

    reduced.goTopics(mac.promptTopic, reducedMotion: true)
    XCTAssertEqual(reduced.stage, .topics)

    let first = try XCTUnwrap(mac.topics.first)
    reduced.pickTopic(first, reducedMotion: true)
    XCTAssertEqual(reduced.askedTopics, [first.id])

    reduced.finishPrompt(mac.doneChoice, reducedMotion: true)
    XCTAssertEqual(reduced.stage, .closing)
  }

  func testToolSummaryAndHelpers() {
    let tools = [
      WelcomeTool(id: "codex", name: "Codex", installed: true, signedIn: true, ready: true),
      WelcomeTool(id: "claude", name: "Claude Code", installed: true, signedIn: true, ready: true),
      WelcomeTool(id: "antigravity", name: "Antigravity", installed: false, signedIn: false, ready: false),
    ]
    let line = WelcomeRule.summarizeTools(tools)
    XCTAssertEqual(line, "I found Codex and Claude. Antigravity is missing, want it?")

    XCTAssertEqual(WelcomeRule.cleanName("  Sam   Lee\n "), "Sam Lee")
    XCTAssertTrue(WelcomeRule.isTourCommand("/tour"))
    XCTAssertTrue(WelcomeRule.isTourCommand("  /TOUR  "))
    XCTAssertFalse(WelcomeRule.isTourCommand("hello"))
  }
}
