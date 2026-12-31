import XCTest
@testable import Crew

@MainActor final class WaitingRowTests: XCTestCase {
  func testSendNowUsesTheServerItemAlone() throws {
    let request = QueueSend(agent: "chat", id: "queued-id", interrupt: false)
    let data = try JSONEncoder().encode(request)
    let json = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    XCTAssertEqual(Set(json.keys), ["agent", "id", "now", "interrupt"])
    XCTAssertEqual(json["id"] as? String, "queued-id")
    XCTAssertEqual(json["now"] as? Bool, true)
    XCTAssertEqual(json["interrupt"] as? Bool, false)
  }

  func testQueueReplyAndSnapshotCoalesceByIDAndKeepCaptionlessAttachments() async throws {
    let d = Desk(demo: true)
    let a = d.state.agents[0]
    let file = Attachment(name: "pic.png", data: Data([1]))
    let message = OutgoingMessage(chat: a.id, text: "", files: [file])
    d.showWaiting(message)
    d.showWaiting(message)
    let q = try XCTUnwrap(d.chats[a.id]?.queued?.first)
    XCTAssertEqual(d.chats[a.id]?.queued?.count, 1)
    XCTAssertEqual(q.localFiles, [file])
    XCTAssertEqual(q.text, "")
    let originals = try await q.originals { _ in XCTFail("Still local"); return Data() }
    d.drafts[a.id] = "keep"
    d.restore(q, originals: originals, in: a)
    XCTAssertEqual(d.drafts[a.id], "keep")
    XCTAssertEqual(d.files[a.id], [file])
    d.showWaiting(OutgoingMessage(chat: a.id, text: "", files: [file]))
    XCTAssertEqual(d.chats[a.id]?.queued?.count, 2)
    XCTAssertFalse(String(decoding: try JSONEncoder().encode(q), as: UTF8.self).contains("localFiles"))
  }

  func testChangeAfterRelaunchRestoresFilesInOrderAndKeepsTheDraft() async throws {
    let json = #"{"id":"server-id","text":"look","at":123,"files":2,"names":["pic.png","notes.txt"],"images":[{"name":"pic.png","id":"p-1"}]}"#
    let q = try JSONDecoder().decode(QueuedMessage.self, from: Data(json.utf8))
    XCTAssertEqual(q.images?.first?.id, "p-1")
    let files = try await q.originals { Data([UInt8($0)]) }
    let d = Desk(demo: true)
    let a = d.state.agents[0]
    d.drafts[a.id] = "also"
    d.restore(q, originals: files, in: a)
    XCTAssertEqual(d.drafts[a.id], "also\nlook")
    XCTAssertEqual(d.files[a.id]?.map(\.name), ["pic.png", "notes.txt"])
    XCTAssertEqual(d.files[a.id]?.map(\.data), [Data([0]), Data([1])])
  }

  func testOfflineSendNowLeavesTheRowAndCurrentDraftAlone() async throws {
    let d = Desk(demo: true)
    let a = d.state.agents[0]
    d.drafts[a.id] = "keep"
    d.showWaiting(.init(chat: a.id, text: "waiting"))
    let q = try XCTUnwrap(d.chats[a.id]?.queued?.first)
    do { try await d.sendNow(q, in: a); XCTFail("No client") } catch {}
    XCTAssertEqual(d.drafts[a.id], "keep")
    XCTAssertEqual(d.chats[a.id]?.queued, [q])
  }
}
