import XCTest
@testable import Crew

final class RoomPlanTests: XCTestCase {
  // MARK: - Layout

  func testLayout120NodesHasNoOverlapsAndIsDeterministic() {
    var nodes: [RoomPlanNode] = []
    for i in 0..<120 {
      let kind: RoomPlanNodeKind = i == 0 ? .goal : i % 7 == 0 ? .service : i % 5 == 0 ? .screen : .data
      nodes.append(RoomPlanNode(id: String(format: "n%03d", i), kind: kind, title: "Node \(i)"))
    }
    var edges: [RoomPlanEdge] = []
    for i in 0..<119 {
      edges.append(RoomPlanEdge(id: "e\(i)", from: nodes[i % 120].id, to: nodes[(i + 1 + (i % 5)) % 120].id, label: i % 4 == 0 ? "step" : nil))
    }
    for i in 0..<81 {
      let from = nodes[i].id
      let to = nodes[min(119, i + 7 + (i % 4))].id
      if from != to {
        edges.append(RoomPlanEdge(id: "x\(i)", from: from, to: to, label: "link"))
      }
    }

    let first = RoomPlanLayout.positions(nodes: nodes, edges: edges)
    let second = RoomPlanLayout.positions(nodes: nodes.reversed(), edges: edges.reversed())

    XCTAssertEqual(first.count, 120)
    XCTAssertEqual(first, second, "Layout must be pure and independent of input order")

    let ids = Array(first.keys).sorted()
    for i in 0..<ids.count {
      let ri = RoomPlanLayout.rect(at: first[ids[i]]!)
      for j in (i + 1)..<ids.count {
        let rj = RoomPlanLayout.rect(at: first[ids[j]]!)
        XCTAssertFalse(ri.intersects(rj), "\(ids[i]) overlaps \(ids[j])")
      }
    }

    let orderedFirst = RoomPlanLayout.orderedNodes(nodes, positions: first).map(\.id)
    let orderedSecond = RoomPlanLayout.orderedNodes(nodes.reversed(), positions: second).map(\.id)
    XCTAssertEqual(orderedFirst, orderedSecond)
    XCTAssertEqual(orderedFirst.count, 120)
  }

  func testLayoutPreservesExplicitCoordinatesAndAvoidsThem() {
    let fixed = RoomPlanNode(id: "a", kind: .goal, title: "Fixed", x: 0, y: 32)
    let free = RoomPlanNode(id: "b", kind: .screen, title: "Free")
    let positions = RoomPlanLayout.positions(nodes: [fixed, free], edges: [])
    XCTAssertEqual(positions["a"], CGPoint(x: 0, y: 32))
    let ra = RoomPlanLayout.rect(at: positions["a"]!)
    let rb = RoomPlanLayout.rect(at: positions["b"]!)
    XCTAssertFalse(ra.intersects(rb))
  }

  func testLayoutHandlesCycles() {
    let nodes = [
      RoomPlanNode(id: "a", title: "A"),
      RoomPlanNode(id: "b", title: "B"),
      RoomPlanNode(id: "c", title: "C"),
    ]
    let edges = [
      RoomPlanEdge(id: "e1", from: "a", to: "b"),
      RoomPlanEdge(id: "e2", from: "b", to: "c"),
      RoomPlanEdge(id: "e3", from: "c", to: "a"),
    ]
    let pos = RoomPlanLayout.positions(nodes: nodes, edges: edges)
    XCTAssertEqual(pos.count, 3)
  }

  // MARK: - Line routing

  func testRouteEdgesAreOrthogonalAndAvoidObstacleBoxes() {
    let nodes = [
      RoomPlanNode(id: "a", title: "Start", x: 0, y: 32),
      RoomPlanNode(id: "mid", title: "Blocker", x: 278, y: 32),
      RoomPlanNode(id: "b", title: "End", x: 556, y: 32),
    ]
    let edges = [
      RoomPlanEdge(id: "skip", from: "a", to: "b", label: "jumps"),
    ]
    let pos = RoomPlanLayout.positions(nodes: nodes, edges: edges)
    let routed = RoomPlanLayout.routeEdges(edges: edges, positions: pos)
    XCTAssertEqual(routed.count, 1)
    let edge = routed[0]
    XCTAssertGreaterThanOrEqual(edge.points.count, 2)

    for i in 0..<(edge.points.count - 1) {
      let p = edge.points[i], q = edge.points[i + 1]
      let orthogonal = abs(p.x - q.x) < 0.5 || abs(p.y - q.y) < 0.5
      XCTAssertTrue(orthogonal, "Segment \(p) -> \(q) is not orthogonal")
    }

    let blocker = RoomPlanLayout.rect(at: pos["mid"]!)
    XCTAssertFalse(RoomPlanLayout.pathHitsAny(edge.points, obstacles: [blocker], padding: 0), "Edge must not run through blocker box")

    if let lp = edge.labelPoint {
      let allRects = pos.values.map { RoomPlanLayout.rect(at: $0) }
      XCTAssertFalse(allRects.contains { $0.contains(lp) }, "Label point must not sit inside a node box")
    } else {
      XCTFail("Expected labelPoint for labeled edge")
    }
  }

  // MARK: - Safe URLs

  func testSafeURLAllowsOnlyHTTPAndHTTPS() {
    XCTAssertEqual(RoomPlanLayout.safeURL("https://github.com/example/repo")?.host, "github.com")
    XCTAssertEqual(RoomPlanLayout.safeURL("http://localhost:3000/page")?.host, "localhost")
    XCTAssertNil(RoomPlanLayout.safeURL("javascript:alert(1)"))
    XCTAssertNil(RoomPlanLayout.safeURL("file:///etc/passwd"))
    XCTAssertNil(RoomPlanLayout.safeURL("mailto:a@b.com"))
    XCTAssertNil(RoomPlanLayout.safeURL("not a url"))
    XCTAssertNil(RoomPlanLayout.safeURL(nil))
  }

  // MARK: - Tolerant decoding

  func testOldRoomWithoutPlanDecodesWithNilPlan() throws {
    let json = #"{"id":"r1","title":"Old room","state":"running","round":3}"#
    let room = try JSONDecoder().decode(Room.self, from: Data(json.utf8))
    XCTAssertEqual(room.id, "r1")
    XCTAssertNil(room.plan)
  }

  func testOddAndPartialPlanDecodesWithDefaults() throws {
    let json = """
    {
      "rev": 7,
      "state": "mystery-state",
      "days": 99,
      "nodes": {
        "n1": { "kind": "quantum-widget", "state": "floating", "title": "Thing", "items": [{ "k": "a" }, "bad"] },
        "bad": 123
      },
      "edges": {
        "e1": { "from": "n1", "to": "n1" },
        "bad": null
      },
      "questions": {
        "q1": { "text": "Keep local?", "suggest": "Yes" }
      }
    }
    """
    let plan = try JSONDecoder().decode(RoomPlan.self, from: Data(json.utf8))
    XCTAssertEqual(plan.rev, "7")
    XCTAssertEqual(plan.state, .draft)
    XCTAssertEqual(plan.days, 7)
    XCTAssertEqual(plan.nodes.count, 1)
    let n1 = try XCTUnwrap(plan.nodes["n1"])
    XCTAssertEqual(n1.id, "n1")
    XCTAssertEqual(n1.kind, .plain)
    XCTAssertEqual(n1.state, .planned)
    XCTAssertEqual(n1.items.count, 1)
    XCTAssertEqual(n1.items[0].k, "a")
    XCTAssertEqual(n1.items[0].v, "")
    XCTAssertEqual(plan.edges.count, 1)
    XCTAssertEqual(plan.edges["e1"]?.id, "e1")
    XCTAssertEqual(plan.questions["q1"]?.id, "q1")
    XCTAssertEqual(plan.questions["q1"]?.suggest, "Yes")
  }

  func testPlanDecodesNodesFromArrayAndDaysClampsLow() throws {
    let json = """
    {
      "rev": "rev-9",
      "state": "ready",
      "days": 0,
      "nodes": [
        { "id": "a", "kind": "service", "title": "Supabase", "state": "needs-you", "x": 12, "y": 34 }
      ]
    }
    """
    let plan = try JSONDecoder().decode(RoomPlan.self, from: Data(json.utf8))
    XCTAssertEqual(plan.rev, "rev-9")
    XCTAssertEqual(plan.state, .ready)
    XCTAssertEqual(plan.days, 1)
    XCTAssertEqual(plan.nodes["a"]?.kind, .service)
    XCTAssertEqual(plan.nodes["a"]?.state, .needsYou)
    XCTAssertEqual(plan.nodes["a"]?.x, 12)
  }

  func testPlanChangeEncodesExpectedDoFields() throws {
    let encoded = try JSONEncoder().encode(RoomPlanChange.move("n1", x: 100, y: 200))
    let dict = try XCTUnwrap(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
    XCTAssertEqual(dict["do"] as? String, "move")
    XCTAssertEqual(dict["id"] as? String, "n1")
    XCTAssertEqual(dict["x"] as? Double, 100)
    XCTAssertEqual(dict["y"] as? Double, 200)
  }

  // MARK: - Gateway contract fixture

  func testGatewayRoomPlanFixtureDecodesAllNodesLinesQuestionsAndStates() throws {
    let fixtureURL = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent()
      .appendingPathComponent("Fixtures/room-plan.json")
    let data = try Data(contentsOf: fixtureURL)
    let update = try JSONDecoder().decode(RoomUpdate.self, from: data)

    XCTAssertFalse(update.rev.isEmpty)
    XCTAssertEqual(update.room.title, "Contract Room")
    XCTAssertEqual(update.room.state, .running)

    let plan = try XCTUnwrap(update.room.plan)
    XCTAssertEqual(plan.rev, update.rev)
    XCTAssertEqual(plan.state, .go)
    XCTAssertEqual(plan.days, 3)
    XCTAssertNotNil(plan.goAt)
    XCTAssertNotNil(plan.goRev)

    // Every node kind and node id from the engine plan
    let expectedNodes: [String: RoomPlanNodeKind] = [
      "goal": .goal,
      "area-scout": .person,
      "home": .screen,
      "api": .service,
      "store": .data,
      "sync": .flow,
      "cost": .money,
      "lib": .reuse,
      "skill-clarity": .skill,
      "sec": .risk,
      "deploy": .needsYou,
      "cache": .data,
      "wish-c2": .flow,
      "wish-c3": .flow,
    ]
    for (id, kind) in expectedNodes {
      let node = try XCTUnwrap(plan.nodes[id], "Missing node \(id)")
      XCTAssertEqual(node.id, id)
      XCTAssertEqual(node.kind, kind)
      XCTAssertFalse(node.title.isEmpty)
    }
    XCTAssertEqual(plan.nodes["home"]?.x, 320)
    XCTAssertEqual(plan.nodes["home"]?.y, 120)
    XCTAssertEqual(plan.nodes["api"]?.text, "Local gateway API endpoints")
    XCTAssertEqual(plan.nodes["cache"]?.isNew, true)
    XCTAssertEqual(plan.nodes["cache"]?.why, "Avoid repeated reads")
    XCTAssertEqual(plan.nodes["skill-clarity"]?.items.first?.link, "https://example.org/skills")

    // Every state
    let states = Set(plan.nodes.values.map(\.state))
    XCTAssertTrue(states.contains(.planned))
    XCTAssertTrue(states.contains(.building))
    XCTAssertTrue(states.contains(.works))
    XCTAssertTrue(states.contains(.needsYou))
    XCTAssertTrue(states.contains(.dropped))

    // Every line (edge)
    let expectedEdges: [(String, String, String, String)] = [
      ("e1", "goal", "home", "shows"),
      ("e2", "home", "api", "calls"),
      ("e3", "api", "store", "writes"),
      ("e4", "sync", "lib", "uses"),
      ("e5", "sec", "deploy", "gates"),
    ]
    XCTAssertEqual(plan.edges.count, expectedEdges.count)
    for (id, from, to, label) in expectedEdges {
      let edge = try XCTUnwrap(plan.edges[id], "Missing edge \(id)")
      XCTAssertEqual(edge.id, id)
      XCTAssertEqual(edge.from, from)
      XCTAssertEqual(edge.to, to)
      XCTAssertEqual(edge.label, label)
    }

    // Every question
    let q1 = try XCTUnwrap(plan.questions["q1"])
    XCTAssertEqual(q1.text, "Which theme?")
    XCTAssertEqual(q1.suggest, "Dark")
    XCTAssertEqual(q1.answer, "Midnight")
    let q2 = try XCTUnwrap(plan.questions["q2"])
    XCTAssertEqual(q2.text, "Keep local?")
    XCTAssertEqual(q2.suggest, "Yes")
    XCTAssertEqual(q2.answer, "Yes")

    // Layout and edge routing handle the decoded fixture cleanly
    let nodes = Array(plan.nodes.values)
    let edges = Array(plan.edges.values)
    let positions = RoomPlanLayout.positions(nodes: nodes, edges: edges)
    XCTAssertEqual(positions.count, nodes.count)
    let routed = RoomPlanLayout.routeEdges(edges: edges, positions: positions)
    XCTAssertEqual(routed.count, edges.count)
  }
}
