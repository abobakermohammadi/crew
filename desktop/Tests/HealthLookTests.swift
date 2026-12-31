import XCTest
import AppKit
@testable import Crew

final class HealthLookTests: XCTestCase {
  func testGauges() {
    var h = MachineHealth(name: "Studio", platform: "windows", heat: 54, memUsed: 24, memTotal: 32, diskFree: 5, diskTotal: 100)
    XCTAssertEqual(h.device, .windows)
    XCTAssertEqual(h.memoryPercent, 75)
    XCTAssertEqual(h.storagePercent, 95)
    XCTAssertTrue(h.lowSpace)
    XCTAssertFalse(h.hot)
    h.thermal = "serious"
    XCTAssertTrue(h.hot)
    h.memTotal = 0
    h.diskFree = nil
    XCTAssertNil(h.memoryPercent)
    XCTAssertNil(h.storagePercent)
    XCTAssertFalse(h.lowSpace)
  }

  func testWarningsAndLimits() {
    XCTAssertEqual(StuckProcess(id: "1", name: "scrape.py", minutes: 1860).sentence, "scrape.py has been stuck for 31 hours")
    XCTAssertEqual(StuckProcess(id: "2", name: "App", minutes: 60).sentence, "App has been stuck for 1 hour")
    let tool = ToolLimit(id: "claude", windows: ["week", "5h", "5h · Opus"].map {
      LimitWindow(name: $0, used: 50, resetsAt: nil)
    }, state: "ok")
    XCTAssertEqual(tool.otherWindows.map(\.name), ["5h · Opus"])
  }

  @MainActor func testOfflineCannotCloseEvenWithCachedReading() async {
    let d = Desk(demo: true)
    let pc = d.hosts.first { $0.device == .windows }!
    XCTAssertTrue(d.canClose(pc.name, "w3"))
    XCTAssertTrue(pc.isAgent("w3"))
    XCTAssertFalse(d.canClose("MacBook", "w3"))
    d.state.machines = [.init(name: pc.name, connected: false, note: nil)]
    XCTAssertFalse(d.canClose(pc.name, "w3"))
    d.state.machines = []
    d.recordHealth(d.hosts.filter { $0.device == .mac })
    XCTAssertEqual(d.lastWindows?.cpu, pc.cpu)
    XCTAssertFalse(d.canClose(pc.name, "w3"))
    XCTAssertNil(pc.summary.apps)
    XCTAssertNil(pc.summary.stuck)
    XCTAssertTrue(d.canClose("MacBook", "x3"))
    d.connection = "Retrying"
    XCTAssertFalse(d.canClose("MacBook", "x3"))
  }

  @MainActor func testCompletionClearsOnOpen() async {
    let d = Desk(demo: true)
    var next = d.state.agents
    next[0].state = .done
    next[1].state = .idle
    d.finished.update(from: [], to: next, open: nil)
    XCTAssertTrue(d.finished.ids.isEmpty)
    d.finished.update(from: d.state.agents, to: next, open: "1")
    XCTAssertEqual(d.finished.ids, ["0"])
    d.open("0")
    XCTAssertTrue(d.finished.ids.isEmpty)
  }

  @MainActor func testHealthSnapshots() async throws {
    guard let path = ProcessInfo.processInfo.environment["CREW_HEALTH_SHOTS"] else { throw XCTSkip("Optional offscreen snapshots") }
    _ = NSApplication.shared
    let dir = URL(fileURLWithPath: path, isDirectory: true)
    // SwiftPM tests have no asset catalog. Keep named images alive through the render.
    let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("docs/refs/alfred-source/Alfred.assets")
    let images = try ["AlfredBody", "AlfredEyeL", "AlfredEyeR"].map { name in
      let url = root.appendingPathComponent("\(name).imageset/\(name).png")
      let image = try XCTUnwrap(NSImage(contentsOf: url))
      image.setName(name)
      return image
    }
    try withExtendedLifetime(images) { try Snapshots.write(dir, healthOnly: true) }
    for name in Snapshots.healthShots {
      XCTAssertNotNil(NSImage(contentsOf: dir.appendingPathComponent(name + ".png")))
    }
  }
}

final class HealthLogicTests: XCTestCase {
  func testPlatformPicksTheDrawing() {
    XCTAssertEqual(MachineHealth(name: "A", platform: "win32").device, .windows)
    XCTAssertEqual(MachineHealth(name: "A", platform: "Windows").device, .windows)
    XCTAssertEqual(MachineHealth(name: "A", platform: "darwin").device, .mac)
    XCTAssertEqual(MachineHealth(name: "A").device, .mac)
  }

  func testHeatAndStorageEdges() {
    XCTAssertFalse(MachineHealth(name: "A", heat: 84.9).hot)
    XCTAssertTrue(MachineHealth(name: "A", heat: 85).hot)
    XCTAssertTrue(MachineHealth(name: "A", thermal: "Critical").hot)
    XCTAssertFalse(MachineHealth(name: "A", thermal: "fair").hot)
    XCTAssertFalse(MachineHealth(name: "A", diskFree: 6, diskTotal: 100).lowSpace)
    XCTAssertTrue(MachineHealth(name: "A", diskFree: 0, diskTotal: 100).lowSpace)
    XCTAssertNil(MachineHealth(name: "A", diskFree: 200, diskTotal: 100).storagePercent)
    XCTAssertNil(MachineHealth(name: "A", memUsed: -1, memTotal: 8).memoryPercent)
  }

  func testStuckWordsAndToolOrder() {
    XCTAssertEqual(StuckProcess(id: "1", name: "a").sentence, "a is stuck")
    XCTAssertEqual(StuckProcess(id: "1", name: "a", minutes: 1).sentence, "a has been stuck for 1 minute")
    XCTAssertEqual(StuckProcess(id: "1", name: "a", minutes: 59).sentence, "a has been stuck for 59 minutes")
    let tools = ToolUse.all([ToolLimit(id: "Codex", windows: [.init(name: "5h", used: 20), .init(name: "week", used: 70)], state: "ok")])
    XCTAssertEqual(tools.map(\.id), ["claude", "codex", "antigravity"])
    XCTAssertEqual(tools.map(\.worst), [nil, 70, nil])
  }
}
