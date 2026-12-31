import AppKit
import SwiftUI
import XCTest

@testable import Crew

final class DesktopTests: XCTestCase {
  @MainActor func testNavigation() async {
    let desk = Desk(demo: true)
    XCTAssertNil(desk.client)
    desk.open("0")
    desk.panel = .jump
    desk.open("chief")
    XCTAssertNil(desk.panel)
    XCTAssertTrue(desk.selected?.isChief == true)
    desk.back()
    XCTAssertEqual(desk.selected?.id, "0")
    desk.panel = .stats
    desk.back()
    XCTAssertEqual(desk.selected?.id, "0")
    desk.back()
    XCTAssertNil(desk.selected)
  }
  @MainActor func testProjectFallback() async {
    let desk = Desk(demo: true)
    desk.projects = []
    let folder = desk.folders.first { $0.name == "Fieldnotes" }!
    XCTAssertEqual(desk.sessions(folder).map(\.id), ["0", "2", "3"])
    XCTAssertNil(desk.project(desk.state.agents[0]))
  }
  @MainActor func testDraftIsolation() async {
    let desk = Desk(demo: true)
    desk.drafts = ["0": "First", "1": "Second"]
    desk.send(desk.state.agents[0])
    desk.open("1")
    await desk.outgoing.settle()
    XCTAssertEqual(desk.chats["0"]?.messages.last?.text, "First")
    XCTAssertEqual(desk.drafts["1"], "Second")
    XCTAssertEqual(desk.drafts["0"], "")
    XCTAssertNil(desk.client)
  }
  @MainActor func testReadOnly() async {
    let desk = Desk(demo: true)
    desk.state.agents[0].openOnMac = true
    desk.drafts["0"] = "Do not send"
    desk.send(desk.state.agents[0])
    XCTAssertTrue(desk.outgoing.messages.isEmpty)
    XCTAssertEqual(desk.drafts["0"], "Do not send")
  }
  @MainActor func testPickerHandoff() async {
    let desk = Desk(demo: true)
    let picker = PickerModel(agent: desk.state.agents[0])
    picker.use(Desk.tools)
    picker.select(effort: "low")
    XCTAssertFalse(picker.handsOff)
    picker.select(harness: "codex")
    XCTAssertTrue(picker.handsOff)
    XCTAssertTrue(picker.efforts.contains(picker.pick.effort ?? ""))
  }
  /// The owner's crash: picking a model without effort levels while the slider stands there.
  @MainActor func testModelWithoutEffortLevels() throws {
    let list = try JSONDecoder().decode([Harness].self, from: Data(#"[{"id":"antigravity","name":"Antigravity","ready":true,"modes":[],"models":[{"id":"neon","name":"Gemini Neon","efforts":["low","medium","high"],"effort":"high"},{"id":"boss","name":"Orchestrator (Neon)","efforts":[]}]}]"#.utf8))
    let picker = PickerModel()
    picker.use(list)
    picker.select(harness: "antigravity")
    picker.select(model: "neon")
    XCTAssertEqual(picker.efforts.count, 3)
    let view = NSHostingView(rootView: EffortSlider(picker: picker).frame(width: 340, height: 46))
    view.frame = NSRect(x: 0, y: 0, width: 340, height: 46)
    view.layoutSubtreeIfNeeded()
    picker.select(model: "boss")
    XCTAssertTrue(picker.efforts.isEmpty)
    XCTAssertNil(picker.pick.effort)
    view.layoutSubtreeIfNeeded()
    RunLoop.main.run(until: .now + 0.05)
    view.layoutSubtreeIfNeeded()
    picker.select(model: "neon")
    view.layoutSubtreeIfNeeded()
    XCTAssertEqual(picker.efforts.count, 3)
  }
  func testPairingValidation() throws {
    func link(_ scheme: String) -> String {
      let payload: [String: Any] = [
        "v": 1, "urls": [scheme + "://example.invalid"], "fp": String(repeating: "0", count: 64),
        "token": "fixture", "name": "Fixture",
      ]
      return "crew://pair?d="
        + (try! JSONSerialization.data(withJSONObject: payload)).base64EncodedString()
    }
    XCTAssertNil(Pairing(link: link("http")))
    XCTAssertNotNil(Pairing(link: link("https")))
  }
}

extension DesktopTests {
  func testAccountOffer() throws {
    let data = Data(#"{"error":"Out","code":"account_out","better":{"id":"a-1","label":"ali…@gmail.com","left":100}}"#.utf8)
    XCTAssertThrowsError(try GatewayClient.startResult(409, data)) {
      XCTAssertEqual(($0 as? AccountOffer)?.better.title, "Use ali…@gmail.com (100% left)")
    }
    XCTAssertThrowsError(try GatewayClient.startResult(403, data)) {
      XCTAssertFalse($0 is AccountOffer)
    }
    XCTAssertEqual(try GatewayClient.startResult(200, Data(#"{"job":"j1"}"#.utf8)), "j1")
  }
}

extension DesktopTests {
  @MainActor func testSessionSwitchAndPanels() async {
    let d = Desk(demo:true)
    d.open("0")
    d.inspector = .changes
    d.back()
    XCTAssertNil(d.inspector)
    XCTAssertEqual(d.selected?.id,"0")
    d.inspector = .tasks
    d.folded.insert("Atlas")
    d.switchChat(d.state.agents[1])
    XCTAssertNil(d.inspector)
    XCTAssertFalse(d.folded.contains("Atlas"))
    XCTAssertEqual(d.route,["1"])
    XCTAssertFalse(d.shortcuts.contains(where: \.isChief))
  }

  @MainActor func testFilesStayInChat() async throws {
    let d = Desk(demo:true)
    d.files["0"] = [Attachment(name:"one.txt",data:Data([65]))]
    d.files["1"] = [Attachment(name:"two.txt",data:Data([66]))]
    d.send(d.state.agents[0])
    await d.outgoing.settle()
    XCTAssertEqual(d.files["0"]?.count,0)
    XCTAssertEqual(d.files["1"]?.count,1)
    XCTAssertTrue(d.chats["0"]?.messages.last?.text.contains("one.txt") == true)
  }

  func testWebsiteInput() {
    XCTAssertEqual(WebAddress.parse("example.invalid")?.scheme,"https")
    XCTAssertNil(WebAddress.parse("file:///etc/hosts"))
    XCTAssertNil(WebAddress.parse("crew://pair"))
    XCTAssertNil(WebAddress.parse("https://person:secret@example.invalid"))
  }

  @MainActor func testShell() async throws {
    let shell = Shell()
    shell.start(in: FileManager.default.temporaryDirectory)
    defer { shell.close() }
    shell.write("test -t 0 && printf 'crew-%s\\n' ready; tput colors; exit\n")
    for _ in 0..<300 where shell.running { try await Task.sleep(for: .milliseconds(30)) }
    XCTAssertTrue(shell.text.contains("crew-ready"))
    XCTAssertTrue(shell.text.contains("256"))
    XCTAssertFalse(shell.running)
  }

  func testMarkdownBlocks() {
    let b = Markdown.parse("Hi **bro**\n- **crew** works\n  1. two\n\n| a | b |\n|---|:-:|\n| 1 | 2 |\n```\n- raw\n")
    XCTAssertEqual(b, [.text("Hi **bro**"), .item(0, "•", "**crew** works"), .item(1, "1.", "two"), .table([["a", "b"], ["1", "2"]]), .code("- raw\n")])
  }

  func testModelNames() {
    XCTAssertEqual(Desk.nice("claude-opus-5-6"), "Opus 5.6")
    XCTAssertEqual(Desk.nice("claude-haiku-5-5-20260901"), "Haiku 5.5")
    XCTAssertEqual(Desk.nice("gpt-6.3-astra"), "GPT-6.3 Astra")
    XCTAssertEqual(Desk.nice("Gemini Neon"), "Gemini Neon")
    XCTAssertNil(Desk.nice(nil))
  }
}
