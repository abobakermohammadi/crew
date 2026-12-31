// Pure layout, orthogonal line routing, and safe-link helpers for the room plan canvas.
import CoreGraphics
import Foundation

struct RoomPlanEdgeSide: Equatable, Sendable {
  let exit: Side
  let entry: Side
  enum Side: Equatable, Sendable { case left, right, top, bottom }
}

struct RoomPlanRoutedEdge: Identifiable, Equatable, Sendable {
  let id: String
  let from: String
  let to: String
  let label: String?
  let points: [CGPoint]
  let entrySide: RoomPlanEdgeSide.Side
  let labelPoint: CGPoint?
}

enum RoomPlanLayout {
  static let nodeWidth: CGFloat = 194
  static let nodeHeight: CGFloat = 64
  static let nodeSize = CGSize(width: nodeWidth, height: nodeHeight)
  static let columnGap: CGFloat = 84
  static let rowGap: CGFloat = 48
  static let columnStep: CGFloat = nodeWidth + columnGap // 278
  static let rowStep: CGFloat = nodeHeight + rowGap // 112
  static let cornerRadius: CGFloat = 8
  static let minScale: CGFloat = 0.25
  static let maxScale: CGFloat = 2.0

  static func rect(at origin: CGPoint) -> CGRect {
    CGRect(origin: origin, size: nodeSize)
  }

  /// Pure, deterministic layout. Nodes that already have finite `x` and `y` keep them.
  /// Unplaced nodes are assigned columns by edge direction (breaking cycles deterministically)
  /// and placed without overlapping any existing or newly placed box.
  static func positions(nodes: [RoomPlanNode], edges: [RoomPlanEdge]) -> [String: CGPoint] {
    var out: [String: CGPoint] = [:]
    var occupied: [CGRect] = []
    let sortedNodes = nodes.sorted {
      if $0.id != $1.id { return $0.id < $1.id }
      return $0.title < $1.title
    }
    let knownIDs = Set(sortedNodes.map(\.id))

    for node in sortedNodes {
      if let x = node.x, let y = node.y, x.isFinite, y.isFinite {
        let p = CGPoint(x: x, y: y)
        out[node.id] = p
        occupied.append(rect(at: p))
      }
    }

    let unplaced = sortedNodes.filter { out[$0.id] == nil }
    if unplaced.isEmpty { return out }

    // Topological column assignment over all known nodes so unplaced nodes sit sensibly beside placed ones.
    let columns = assignColumns(nodes: sortedNodes, edges: edges.filter { knownIDs.contains($0.from) && knownIDs.contains($0.to) })

    var grouped: [Int: [RoomPlanNode]] = [:]
    for node in unplaced {
      grouped[columns[node.id] ?? 0, default: []].append(node)
    }

    for col in grouped.keys.sorted() {
      let colNodes = (grouped[col] ?? []).sorted { a, b in
        let ka = kindRank(a.kind), kb = kindRank(b.kind)
        if ka != kb { return ka < kb }
        if a.title != b.title { return a.title.localizedStandardCompare(b.title) == .orderedAscending }
        return a.id < b.id
      }
      var row = 0
      for node in colNodes {
        var candidate = CGPoint(x: CGFloat(col) * columnStep, y: CGFloat(row) * rowStep + 32)
        var box = rect(at: candidate).insetBy(dx: -8, dy: -8)
        while occupied.contains(where: { $0.intersects(box) }) {
          row += 1
          candidate = CGPoint(x: CGFloat(col) * columnStep, y: CGFloat(row) * rowStep + 32)
          box = rect(at: candidate).insetBy(dx: -8, dy: -8)
        }
        out[node.id] = candidate
        occupied.append(rect(at: candidate))
        row += 1
      }
    }
    return out
  }

  /// Assigns a 0-based column index to every node following edge direction.
  /// Cycles are broken deterministically by picking the remaining node with lowest in-degree, then smallest id.
  static func assignColumns(nodes: [RoomPlanNode], edges: [RoomPlanEdge]) -> [String: Int] {
    let ids = nodes.map(\.id).sorted()
    let idSet = Set(ids)
    var incoming: [String: Set<String>] = Dictionary(uniqueKeysWithValues: ids.map { ($0, []) })
    var outgoing: [String: Set<String>] = Dictionary(uniqueKeysWithValues: ids.map { ($0, []) })

    for edge in edges where edge.from != edge.to && idSet.contains(edge.from) && idSet.contains(edge.to) {
      incoming[edge.to, default: []].insert(edge.from)
      outgoing[edge.from, default: []].insert(edge.to)
    }

    var indegree: [String: Int] = Dictionary(uniqueKeysWithValues: ids.map { ($0, incoming[$0]?.count ?? 0) })
    var layer: [String: Int] = Dictionary(uniqueKeysWithValues: ids.map { ($0, 0) })
    var remaining = Set(ids)

    while !remaining.isEmpty {
      let ready = remaining.filter { (indegree[$0] ?? 0) == 0 }.sorted()
      let pick: String
      if let first = ready.first {
        pick = first
      } else {
        // Cycle: choose node with smallest remaining in-degree, then smallest id.
        pick = remaining.min { a, b in
          let da = indegree[a] ?? 0, db = indegree[b] ?? 0
          return da != db ? da < db : a < b
        }!
      }
      remaining.remove(pick)
      let currentLayer = layer[pick] ?? 0
      for next in (outgoing[pick] ?? []).sorted() where remaining.contains(next) {
        if currentLayer + 1 > (layer[next] ?? 0) {
          layer[next] = currentLayer + 1
        }
        indegree[next] = max(0, (indegree[next] ?? 1) - 1)
      }
    }
    return layer
  }

  /// Stable reading order for keyboard and VoiceOver navigation (left-to-right, top-to-bottom).
  static func orderedNodes(_ nodes: [RoomPlanNode], positions: [String: CGPoint]) -> [RoomPlanNode] {
    nodes.sorted { a, b in
      let pa = positions[a.id] ?? .zero
      let pb = positions[b.id] ?? .zero
      if abs(pa.x - pb.x) > 1 { return pa.x < pb.x }
      if abs(pa.y - pb.y) > 1 { return pa.y < pb.y }
      return a.id < b.id
    }
  }

  /// World bounding box of all positioned nodes.
  static func bounds(positions: [String: CGPoint]) -> CGRect {
    guard let first = positions.values.first else {
      return CGRect(x: 0, y: 0, width: nodeWidth, height: nodeHeight)
    }
    var r = rect(at: first)
    for p in positions.values { r = r.union(rect(at: p)) }
    return r
  }

  /// Compute offset and scale to fit `bounds` cleanly inside `viewport`.
  static func fit(bounds: CGRect, viewport: CGSize, padding: CGFloat = 48) -> (offset: CGSize, scale: CGFloat) {
    guard bounds.width > 0, bounds.height > 0, viewport.width > padding * 2, viewport.height > padding * 2 else {
      return (.zero, 1)
    }
    let sx = (viewport.width - padding * 2) / bounds.width
    let sy = (viewport.height - padding * 2) / bounds.height
    let scale = min(max(min(sx, sy), minScale), 1.15)
    let ox = (viewport.width - bounds.width * scale) / 2 - bounds.minX * scale
    let oy = (viewport.height - bounds.height * scale) / 2 - bounds.minY * scale
    return (CGSize(width: ox, height: oy), scale)
  }

  /// Orthogonal routing for all edges, avoiding box interiors for both lines and labels.
  static func routeEdges(edges: [RoomPlanEdge], positions: [String: CGPoint]) -> [RoomPlanRoutedEdge] {
    let allRects: [(id: String, rect: CGRect)] = positions.map { ($0.key, rect(at: $0.value)) }
    return edges.sorted { $0.id < $1.id }.compactMap { edge in
      guard let fromPos = positions[edge.from], let toPos = positions[edge.to], edge.from != edge.to else { return nil }
      let fromRect = rect(at: fromPos)
      let toRect = rect(at: toPos)
      let sides = chooseSides(from: fromRect, to: toRect)
      let obstacles = allRects.filter { $0.id != edge.from && $0.id != edge.to }.map { $0.rect }

      var pts = basicOrthogonal(from: fromRect, to: toRect, sides: sides)
      if pathHitsAny(pts, obstacles: obstacles, padding: 8) {
        pts = detourOrthogonal(from: fromRect, to: toRect, sides: sides, obstacles: obstacles)
      }
      pts = simplify(pts)
      let label = edge.label.flatMap { trimmed($0) }
      let labelPoint = label.map { pickLabelPoint(text: $0, points: pts, obstacles: allRects.map(\.rect)) }
      return RoomPlanRoutedEdge(
        id: edge.id, from: edge.from, to: edge.to, label: label,
        points: pts, entrySide: sides.entry, labelPoint: labelPoint
      )
    }
  }

  /// Builds a rounded-corner SVG-like Path from orthogonal waypoints.
  static func roundedPointsPath(points: [CGPoint], radius: CGFloat = cornerRadius) -> [(kind: PathStep, point: CGPoint, control: CGPoint?)] {
    guard points.count >= 2 else { return [] }
    var steps: [(PathStep, CGPoint, CGPoint?)] = [(.move, points[0], nil)]
    if points.count == 2 {
      steps.append((.line, points[1], nil))
      return steps
    }
    for i in 1..<(points.count - 1) {
      let prev = points[i - 1], curr = points[i], next = points[i + 1]
      let v1 = CGPoint(x: curr.x - prev.x, y: curr.y - prev.y)
      let v2 = CGPoint(x: next.x - curr.x, y: next.y - curr.y)
      let l1 = hypot(v1.x, v1.y), l2 = hypot(v2.x, v2.y)
      if l1 < 1 || l2 < 1 {
        steps.append((.line, curr, nil))
        continue
      }
      let r = min(radius, l1 / 2, l2 / 2)
      let p1 = CGPoint(x: curr.x - (v1.x / l1) * r, y: curr.y - (v1.y / l1) * r)
      let p2 = CGPoint(x: curr.x + (v2.x / l2) * r, y: curr.y + (v2.y / l2) * r)
      steps.append((.line, p1, nil))
      steps.append((.quad, p2, curr))
    }
    steps.append((.line, points[points.count - 1], nil))
    return steps
  }

  enum PathStep: Equatable, Sendable { case move, line, quad }

  /// Only http/https URLs with a non-empty host are ever opened. Returns `(url, host)`.
  static func safeURL(_ raw: String?) -> (url: URL, host: String)? {
    guard let raw else { return nil }
    let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !s.isEmpty,
          let url = URL(string: s),
          let scheme = url.scheme?.lowercased(),
          scheme == "http" || scheme == "https",
          let host = url.host,
          !host.isEmpty else {
      return nil
    }
    return (url, host)
  }

  static func trimmed(_ s: String) -> String? {
    let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
    return t.isEmpty ? nil : t
  }

  /// Checks whether any polyline segment intersects the interior of any obstacle rect.
  static func pathHitsAny(_ points: [CGPoint], obstacles: [CGRect], padding: CGFloat) -> Bool {
    guard points.count >= 2 else { return false }
    for i in 0..<(points.count - 1) {
      let a = points[i], b = points[i + 1]
      for obs in obstacles {
        if segmentIntersectsRect(a, b, obs.insetBy(dx: -padding, dy: -padding)) {
          return true
        }
      }
    }
    return false
  }

  /// Axis-aligned segment vs rectangle interior intersection test.
  static func segmentIntersectsRect(_ a: CGPoint, _ b: CGPoint, _ r: CGRect) -> Bool {
    let minX = min(a.x, b.x), maxX = max(a.x, b.x)
    let minY = min(a.y, b.y), maxY = max(a.y, b.y)
    if abs(a.y - b.y) < 0.5 {
      // Horizontal segment
      let y = a.y
      return y > r.minY && y < r.maxY && maxX > r.minX && minX < r.maxX
    } else if abs(a.x - b.x) < 0.5 {
      // Vertical segment
      let x = a.x
      return x > r.minX && x < r.maxX && maxY > r.minY && minY < r.maxY
    } else {
      // Fallback bounding-box check
      let seg = CGRect(x: minX, y: minY, width: maxX - minX, height: maxY - minY)
      return seg.intersects(r)
    }
  }

  private static func kindRank(_ kind: RoomPlanNodeKind) -> Int {
    switch kind {
    case .goal: 0
    case .person: 1
    case .screen: 2
    case .flow: 3
    case .service: 4
    case .data: 5
    case .reuse: 6
    case .skill: 7
    case .risk: 8
    case .needsYou: 9
    case .money: 10
    case .plain: 11
    }
  }

  private static func anchor(_ r: CGRect, _ side: RoomPlanEdgeSide.Side) -> CGPoint {
    switch side {
    case .left: CGPoint(x: r.minX, y: r.midY)
    case .right: CGPoint(x: r.maxX, y: r.midY)
    case .top: CGPoint(x: r.midX, y: r.minY)
    case .bottom: CGPoint(x: r.midX, y: r.maxY)
    }
  }

  private static func chooseSides(from a: CGRect, to b: CGRect) -> RoomPlanEdgeSide {
    let dx = b.midX - a.midX
    let dy = b.midY - a.midY
    if abs(dx) < nodeWidth * 0.45 {
      return dy >= 0 ? .init(exit: .bottom, entry: .top) : .init(exit: .top, entry: .bottom)
    }
    if dx > 0 {
      return .init(exit: .right, entry: .left)
    }
    return dy >= 0 ? .init(exit: .bottom, entry: .top) : .init(exit: .top, entry: .bottom)
  }

  private static func basicOrthogonal(from a: CGRect, to b: CGRect, sides: RoomPlanEdgeSide) -> [CGPoint] {
    let s = anchor(a, sides.exit)
    let e = anchor(b, sides.entry)
    switch (sides.exit, sides.entry) {
    case (.right, .left), (.left, .right):
      if abs(s.y - e.y) < 1 { return [s, e] }
      let mx = (s.x + e.x) / 2
      return [s, CGPoint(x: mx, y: s.y), CGPoint(x: mx, y: e.y), e]
    case (.bottom, .top), (.top, .bottom):
      if abs(s.x - e.x) < 1 { return [s, e] }
      let my = (s.y + e.y) / 2
      return [s, CGPoint(x: s.x, y: my), CGPoint(x: e.x, y: my), e]
    case (.right, .top), (.right, .bottom):
      return [s, CGPoint(x: e.x, y: s.y), e]
    default:
      return [s, CGPoint(x: s.x, y: e.y), e]
    }
  }

  /// Routes around obstacles through a clean horizontal corridor between rows or outside the box span.
  private static func detourOrthogonal(from a: CGRect, to b: CGRect, sides: RoomPlanEdgeSide, obstacles: [CGRect]) -> [CGPoint] {
    let s = anchor(a, sides.exit)
    let e = anchor(b, sides.entry)
    let stub: CGFloat = 24

    let sOut: CGPoint = {
      switch sides.exit {
      case .right: CGPoint(x: s.x + stub, y: s.y)
      case .left: CGPoint(x: s.x - stub, y: s.y)
      case .bottom: CGPoint(x: s.x, y: s.y + stub)
      case .top: CGPoint(x: s.x, y: s.y - stub)
      }
    }()
    let eOut: CGPoint = {
      switch sides.entry {
      case .right: CGPoint(x: e.x + stub, y: e.y)
      case .left: CGPoint(x: e.x - stub, y: e.y)
      case .bottom: CGPoint(x: e.x, y: e.y + stub)
      case .top: CGPoint(x: e.x, y: e.y - stub)
      }
    }()

    // Candidate horizontal Y corridors: halfway, row gaps above/below a & b, and top/bottom outside all boxes.
    let minAllY = (obstacles + [a, b]).map(\.minY).min() ?? min(a.minY, b.minY)
    let maxAllY = (obstacles + [a, b]).map(\.maxY).max() ?? max(a.maxY, b.maxY)
    let candidatesY: [CGFloat] = [
      (sOut.y + eOut.y) / 2,
      a.maxY + 24, a.minY - 24,
      b.maxY + 24, b.minY - 24,
      minAllY - 32, maxAllY + 32,
    ]

    for y in candidatesY {
      let pts = [s, sOut, CGPoint(x: sOut.x, y: y), CGPoint(x: eOut.x, y: y), eOut, e]
      if !pathHitsAny(pts, obstacles: obstacles, padding: 6) {
        return pts
      }
    }

    // Fallback: route along a clear vertical gutter to the right of all obstacles.
    let maxAllX = (obstacles + [a, b]).map(\.maxX).max() ?? max(a.maxX, b.maxX)
    let xRight = maxAllX + 32
    let yBottom = maxAllY + 32
    return [s, sOut, CGPoint(x: sOut.x, y: yBottom), CGPoint(x: xRight, y: yBottom), CGPoint(x: xRight, y: eOut.y), eOut, e]
  }

  private static func simplify(_ points: [CGPoint]) -> [CGPoint] {
    var dedup: [CGPoint] = []
    for p in points {
      if let last = dedup.last, hypot(last.x - p.x, last.y - p.y) < 0.5 { continue }
      dedup.append(p)
    }
    guard dedup.count > 2 else { return dedup }
    var out: [CGPoint] = [dedup[0]]
    for i in 1..<(dedup.count - 1) {
      let a = out.last!, b = dedup[i], c = dedup[i + 1]
      let collinear = (abs(a.x - b.x) < 0.5 && abs(b.x - c.x) < 0.5) || (abs(a.y - b.y) < 0.5 && abs(b.y - c.y) < 0.5)
      if !collinear { out.append(b) }
    }
    out.append(dedup[dedup.count - 1])
    return out
  }

  private static func pickLabelPoint(text: String, points: [CGPoint], obstacles: [CGRect]) -> CGPoint {
    let labelW = max(28, CGFloat(text.count) * 6.4 + 12)
    let labelH: CGFloat = 18

    let segments = (0..<max(0, points.count - 1)).map { i in
      (a: points[i], b: points[i + 1], len: hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y))
    }.sorted { $0.len > $1.len }

    for seg in segments {
      let fractions: [CGFloat] = [0.5, 0.35, 0.65, 0.25, 0.75]
      for f in fractions {
        let p = CGPoint(x: seg.a.x + (seg.b.x - seg.a.x) * f, y: seg.a.y + (seg.b.y - seg.a.y) * f)
        let box = CGRect(x: p.x - labelW / 2, y: p.y - labelH / 2, width: labelW, height: labelH)
        if !obstacles.contains(where: { $0.intersects(box) }) {
          return p
        }
      }
    }
    // Last resort: place above midpoint of the longest segment.
    if let best = segments.first {
      let mid = CGPoint(x: (best.a.x + best.b.x) / 2, y: (best.a.y + best.b.y) / 2)
      return CGPoint(x: mid.x, y: mid.y - 20)
    }
    return points.first ?? .zero
  }
}
