// Endless plan canvas: dotted ground, single-Canvas orthogonal rounded edges, and culled visible node boxes.
import AppKit
import SwiftUI

struct RoomPlanCanvas: View {
  let nodes: [RoomPlanNode]
  let orderedNodes: [RoomPlanNode]
  let positions: [String: CGPoint]
  let edges: [RoomPlanRoutedEdge]
  let buildingNodeID: String?
  let selectedCrewID: String?
  @Binding var selectedNodeID: String?
  @Binding var drawerNodeID: String?
  @Binding var scale: CGFloat
  @Binding var offset: CGSize
  let fitTrigger: Int
  let onOpenNode: (String) -> Void
  let onMoveNode: (String, CGPoint) -> Void
  let onDragPreview: (String, CGPoint?) -> Void
  let onZoomIn: () -> Void
  let onZoomOut: () -> Void
  let onFit: (CGSize) -> Void

  @Environment(\.accessibilityReduceMotion) private var still
  @State private var panStart: CGSize?
  @State private var draggingNodeID: String?
  @State private var nodeDragStart: CGPoint?
  @State private var viewportSize: CGSize = CGSize(width: 960, height: 600)
  @State private var didInitialFit = false
  @State private var lastPinch: CGFloat = 1
  @FocusState private var focusedNodeID: String?

  private var nodeByID: [String: RoomPlanNode] {
    Dictionary(uniqueKeysWithValues: nodes.map { ($0.id, $0) })
  }

  private var visibleRectInWorld: CGRect {
    let margin: CGFloat = 120
    let safeScale = max(scale, 0.1)
    return CGRect(
      x: -offset.width / safeScale - margin,
      y: -offset.height / safeScale - margin,
      width: viewportSize.width / safeScale + margin * 2,
      height: viewportSize.height / safeScale + margin * 2
    )
  }

  var body: some View {
    GeometryReader { geo in
      let visible = visibleRectInWorld
      let shownNodes = orderedNodes.filter { node in
        guard let p = positions[node.id] else { return false }
        return RoomPlanLayout.rect(at: p).intersects(visible)
      }

      ZStack(alignment: .topLeading) {
        // Dotted ground + all orthogonal rounded lines, arrows, and labels in ONE Canvas.
        Canvas { ctx, size in
          drawDots(in: &ctx, size: size)
          drawEdges(in: &ctx)
        }
        .contentShape(Rectangle())
        .gesture(panGesture)
        .onTapGesture {
          selectedNodeID = nil
        }

        // Only visible node boxes are materialized, keeping 120+ nodes smooth.
        ForEach(shownNodes) { node in
          if let p = positions[node.id] {
            nodeBox(node, worldOrigin: p)
          }
        }

        // Scroll & pinch capture scoped strictly to this canvas viewport.
        PlanScrollCapture(
          onPan: { dx, dy in
            offset = CGSize(width: offset.width + dx, height: offset.height + dy)
          },
          onZoom: { factor, point in
            zoom(by: factor, around: point)
          }
        )
        .allowsHitTesting(false)
      }
      .frame(width: geo.size.width, height: geo.size.height)
      .clipped()
      .background(RoomPlanStyle.bg)
      .gesture(pinchGesture(center: CGPoint(x: geo.size.width / 2, y: geo.size.height / 2)))
      .onAppear {
        viewportSize = geo.size
        if !didInitialFit && geo.size.width > 120 && geo.size.height > 120 {
          didInitialFit = true
          onFit(geo.size)
        }
      }
      .onChange(of: geo.size) { _, newSize in
        viewportSize = newSize
        if !didInitialFit && newSize.width > 120 && newSize.height > 120 {
          didInitialFit = true
          onFit(newSize)
        }
      }
      .onChange(of: fitTrigger) { _, _ in
        onFit(viewportSize)
      }
      .overlay(alignment: .bottomLeading) {
        zoomToolbar
          .padding(.leading, 16)
          .padding(.bottom, 14)
      }
      .overlay(alignment: .bottomTrailing) {
        if viewportSize.width >= 900 {
          Text("Drag to pan · Scroll to move · Pinch or ⌘+ / ⌘− to zoom · Double-click a node")
            .font(.ui(size: 11))
            .foregroundStyle(RoomPlanStyle.quiet.opacity(0.7))
            .padding(.trailing, 16)
            .padding(.bottom, 18)
            .allowsHitTesting(false)
        }
      }
      .accessibilityElement(children: .contain)
      .accessibilityLabel("Plan canvas, \(nodes.count) nodes, \(edges.count) links")
    }
  }

  // MARK: - Single-Canvas Drawing

  private func drawDots(in ctx: inout GraphicsContext, size: CGSize) {
    let step = max(12, 24 * scale)
    let startX = offset.width.truncatingRemainder(dividingBy: step)
    let startY = offset.height.truncatingRemainder(dividingBy: step)
    let radius: CGFloat = max(0.7, min(1.3, 1.0 * scale))
    var dots = Path()
    var y = startY < 0 ? startY + step : startY
    while y <= size.height {
      var x = startX < 0 ? startX + step : startX
      while x <= size.width {
        dots.addEllipse(in: CGRect(x: x - radius, y: y - radius, width: radius * 2, height: radius * 2))
        x += step
      }
      y += step
    }
    ctx.fill(dots, with: .color(RoomPlanStyle.dot))
  }

  private func drawEdges(in ctx: inout GraphicsContext) {
    let byID = nodeByID
    let activeID = buildingNodeID
    var layer = ctx
    layer.translateBy(x: offset.width, y: offset.height)
    layer.scaleBy(x: scale, y: scale)

    for edge in edges {
      guard edge.points.count >= 2 else { continue }
      let isBuilding = activeID != nil && (edge.from == activeID || edge.to == activeID)
      let isHi = !isBuilding && selectedNodeID != nil && (edge.from == selectedNodeID || edge.to == selectedNodeID)
      let isDim: Bool = {
        if let crew = selectedCrewID {
          let a = byID[edge.from], b = byID[edge.to]
          return !(a?.owner == crew && b?.owner == crew)
        }
        if selectedNodeID != nil && !isHi { return true }
        return false
      }()

      let strokeColor: Color = isBuilding ? RoomPlanStyle.buildingLine : isHi ? RoomPlanStyle.edgeHi : RoomPlanStyle.edge
      let arrowColor: Color = isBuilding ? RoomPlanStyle.building : isHi ? RoomPlanStyle.edgeHi : RoomPlanStyle.edge
      let labelColor: Color = isBuilding ? RoomPlanStyle.building : isHi ? RoomPlanStyle.ink : RoomPlanStyle.quiet
      let opacity: Double = isDim ? 0.22 : 1.0
      let lineWidth: CGFloat = isBuilding ? 1.75 : isHi ? 1.5 : 1.25

      var path = Path()
      for step in RoomPlanLayout.roundedPointsPath(points: edge.points, radius: RoomPlanLayout.cornerRadius) {
        switch step.kind {
        case .move: path.move(to: step.point)
        case .line: path.addLine(to: step.point)
        case .quad:
          if let ctrl = step.control { path.addQuadCurve(to: step.point, control: ctrl) }
          else { path.addLine(to: step.point) }
        }
      }

      var eCtx = layer
      eCtx.opacity = opacity
      eCtx.stroke(path, with: .color(strokeColor), style: StrokeStyle(lineWidth: lineWidth, lineCap: .round, lineJoin: .round))

      if let end = edge.points.last {
        eCtx.fill(arrowPath(at: end, side: edge.entrySide), with: .color(arrowColor))
      }

      if let label = edge.label, let lp = edge.labelPoint {
        let w = max(28, CGFloat(label.count) * 6.4 + 10)
        let h: CGFloat = 16
        let bgRect = CGRect(x: lp.x - w / 2, y: lp.y - h / 2, width: w, height: h)
        eCtx.fill(Path(roundedRect: bgRect, cornerRadius: 4), with: .color(RoomPlanStyle.bg))
        let text = Text(verbatim: label)
          .font(.system(size: 10.5, weight: .medium))
          .foregroundStyle(labelColor)
        eCtx.draw(eCtx.resolve(text), at: lp, anchor: .center)
      }
    }
  }

  private func arrowPath(at end: CGPoint, side: RoomPlanEdgeSide.Side) -> Path {
    let s: CGFloat = 3.8
    var p = Path()
    p.move(to: end)
    switch side {
    case .left:
      p.addLine(to: CGPoint(x: end.x - s * 1.3, y: end.y - s))
      p.addLine(to: CGPoint(x: end.x - s * 1.3, y: end.y + s))
    case .right:
      p.addLine(to: CGPoint(x: end.x + s * 1.3, y: end.y - s))
      p.addLine(to: CGPoint(x: end.x + s * 1.3, y: end.y + s))
    case .top:
      p.addLine(to: CGPoint(x: end.x - s, y: end.y - s * 1.3))
      p.addLine(to: CGPoint(x: end.x + s, y: end.y - s * 1.3))
    case .bottom:
      p.addLine(to: CGPoint(x: end.x - s, y: end.y + s * 1.3))
      p.addLine(to: CGPoint(x: end.x + s, y: end.y + s * 1.3))
    }
    p.closeSubpath()
    return p
  }

  // MARK: - Node Boxes

  private func isNodeHighlighted(_ node: RoomPlanNode) -> Bool {
    if let crew = selectedCrewID { return node.owner == crew }
    if let sel = selectedNodeID {
      if node.id == sel { return true }
      return edges.contains { ($0.from == sel && $0.to == node.id) || ($0.to == sel && $0.from == node.id) }
    }
    return true
  }

  private func nodeBox(_ node: RoomPlanNode, worldOrigin p: CGPoint) -> some View {
    let isSelected = selectedNodeID == node.id || drawerNodeID == node.id
    let isBuilding = node.state == .building
    let isNeedsYou = node.state == .needsYou
    let isDim = (selectedCrewID != nil || selectedNodeID != nil) && !isNodeHighlighted(node) && !isBuilding
    let isFlow = node.kind == .flow
    let screenX = p.x * scale + offset.width + (RoomPlanLayout.nodeWidth * scale) / 2
    let screenY = p.y * scale + offset.height + (RoomPlanLayout.nodeHeight * scale) / 2

    let fill: Color = isBuilding
      ? RoomPlanStyle.buildingFill
      : isSelected
        ? RoomPlanStyle.raised
        : RoomPlanStyle.surface
    let border: Color = isBuilding
      ? RoomPlanStyle.building
      : isSelected || isNeedsYou
        ? RoomPlanStyle.ink.opacity(0.36)
        : isFlow
          ? RoomPlanStyle.ink.opacity(0.22)
          : RoomPlanStyle.line

    return VStack(alignment: .leading, spacing: 3) {
      HStack(spacing: 6) {
        RoomPlanStyle.serviceMark(for: node)
        Text(verbatim: RoomPlanStyle.kindLine(node))
          .font(.system(size: 10.5))
          .foregroundStyle(RoomPlanStyle.quiet)
          .lineLimit(1)
        Spacer(minLength: 4)
        RoomPlanStateSign(state: node.state)
      }
      Text(verbatim: node.title.isEmpty ? "Untitled" : node.title)
        .font(.system(size: 13, weight: .semibold))
        .foregroundStyle(RoomPlanStyle.ink)
        .lineLimit(1)
    }
    .padding(.horizontal, 13)
    .padding(.vertical, 10)
    .frame(width: RoomPlanLayout.nodeWidth, height: RoomPlanLayout.nodeHeight, alignment: .leading)
    .background(RoomPlanStyle.bg, in: RoundedRectangle(cornerRadius: 10))
    .background(fill, in: RoundedRectangle(cornerRadius: 10))
    .overlay {
      if isFlow && !isBuilding && !isSelected {
        RoundedRectangle(cornerRadius: 10)
          .strokeBorder(border, style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
      } else {
        RoundedRectangle(cornerRadius: 10)
          .strokeBorder(border, lineWidth: isBuilding ? 1.25 : 1)
      }
    }
    .overlay(alignment: .topTrailing) {
      if node.isNew {
        Circle()
          .fill(RoomPlanStyle.ink)
          .frame(width: 8, height: 8)
          .overlay(Circle().strokeBorder(RoomPlanStyle.bg, lineWidth: 2))
          .offset(x: 3.5, y: -3.5)
          .accessibilityHidden(true)
      }
    }
    .opacity(isDim ? 0.32 : (node.state == .dropped ? 0.55 : 1))
    .shadow(color: draggingNodeID == node.id ? .black.opacity(0.45) : .clear, radius: 14, y: 6)
    .scaleEffect(scale)
    .position(x: screenX, y: screenY)
    .contentShape(Rectangle())
    .focusable()
    .focused($focusedNodeID, equals: node.id)
    .onKeyPress(.return) {
      selectedNodeID = node.id
      onOpenNode(node.id)
      return .handled
    }
    .onTapGesture(count: 2) {
      selectedNodeID = node.id
      onOpenNode(node.id)
    }
    .onTapGesture(count: 1) {
      selectedNodeID = node.id
    }
    .gesture(nodeDragGesture(for: node, startOrigin: p))
    .help(node.isNew ? "\(node.title) — new since Go (double-click to open)" : "\(node.title) (double-click to open)")
    .accessibilityElement(children: .ignore)
    .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
    .accessibilityLabel("\(node.title), \(RoomPlanStyle.kindLine(node)), \(node.state.label)")
    .accessibilityHint("Press Return or double-click for details")
    .accessibilityAction(named: "Open details") {
      selectedNodeID = node.id
      onOpenNode(node.id)
    }
    .animation(still ? nil : .easeOut(duration: 0.14), value: isSelected)
  }

  // MARK: - Gestures & Zoom

  private var panGesture: some Gesture {
    DragGesture(minimumDistance: 2)
      .onChanged { value in
        if panStart == nil { panStart = offset }
        guard let base = panStart else { return }
        offset = CGSize(width: base.width + value.translation.width, height: base.height + value.translation.height)
      }
      .onEnded { _ in
        panStart = nil
      }
  }

  private func nodeDragGesture(for node: RoomPlanNode, startOrigin: CGPoint) -> some Gesture {
    DragGesture(minimumDistance: 4)
      .onChanged { value in
        if draggingNodeID != node.id {
          draggingNodeID = node.id
          nodeDragStart = startOrigin
          selectedNodeID = node.id
        }
        guard let base = nodeDragStart else { return }
        let safeScale = max(scale, 0.1)
        let moved = CGPoint(
          x: (base.x + value.translation.width / safeScale).rounded(),
          y: (base.y + value.translation.height / safeScale).rounded()
        )
        onDragPreview(node.id, moved)
      }
      .onEnded { value in
        guard let base = nodeDragStart else {
          draggingNodeID = nil
          return
        }
        let safeScale = max(scale, 0.1)
        let moved = CGPoint(
          x: (base.x + value.translation.width / safeScale).rounded(),
          y: (base.y + value.translation.height / safeScale).rounded()
        )
        draggingNodeID = nil
        nodeDragStart = nil
        onDragPreview(node.id, nil)
        if hypot(moved.x - base.x, moved.y - base.y) >= 2 {
          onMoveNode(node.id, moved)
        }
      }
  }

  private func pinchGesture(center: CGPoint) -> some Gesture {
    MagnifyGesture()
      .onChanged { value in
        let delta = value.magnification / max(lastPinch, 0.01)
        lastPinch = value.magnification
        zoom(by: delta, around: center)
      }
      .onEnded { _ in
        lastPinch = 1
      }
  }

  private func zoom(by factor: CGFloat, around anchor: CGPoint) {
    let next = min(RoomPlanLayout.maxScale, max(RoomPlanLayout.minScale, scale * factor))
    let ratio = next / max(scale, 0.01)
    offset = CGSize(
      width: anchor.x - (anchor.x - offset.width) * ratio,
      height: anchor.y - (anchor.y - offset.height) * ratio
    )
    scale = next
  }

  private var zoomToolbar: some View {
    HStack(spacing: 2) {
      Button(action: onZoomOut) {
        Text("−")
          .font(.system(size: 13))
          .frame(width: 26, height: 26)
          .contentShape(Rectangle())
      }
      .accessibilityLabel("Zoom out")
      .help("Zoom out (⌘−)")

      Button {
        let center = CGPoint(x: viewportSize.width / 2, y: viewportSize.height / 2)
        zoom(by: 1.0 / max(scale, 0.01), around: center)
      } label: {
        Text("\(Int((scale * 100).rounded()))%")
          .font(.system(size: 12))
          .monospacedDigit()
          .frame(minWidth: 44, minHeight: 26)
          .contentShape(Rectangle())
      }
      .accessibilityLabel("Zoom level \(Int((scale * 100).rounded())) percent. Click for 100 percent.")
      .help("Reset to 100%")

      Button(action: onZoomIn) {
        Text("+")
          .font(.system(size: 13))
          .frame(width: 26, height: 26)
          .contentShape(Rectangle())
      }
      .accessibilityLabel("Zoom in")
      .help("Zoom in (⌘+)")

      Rectangle().fill(RoomPlanStyle.line).frame(width: 1, height: 14).padding(.horizontal, 2)

      Button { onFit(viewportSize) } label: {
        Text("Fit")
          .font(.system(size: 12))
          .padding(.horizontal, 8)
          .frame(height: 26)
          .contentShape(Rectangle())
      }
      .accessibilityLabel("Fit plan to window")
      .help("Fit (⌘0)")
    }
    .foregroundStyle(RoomPlanStyle.quiet)
    .buttonStyle(.plain)
    .padding(3)
    .background(RoomPlanStyle.panel.opacity(0.94), in: RoundedRectangle(cornerRadius: 9))
    .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(RoomPlanStyle.line, lineWidth: 1))
  }
}

/// Local scroll-wheel monitor scoped strictly to the canvas viewport bounds.
private struct PlanScrollCapture: NSViewRepresentable {
  let onPan: (CGFloat, CGFloat) -> Void
  let onZoom: (CGFloat, CGPoint) -> Void

  func makeNSView(context: Context) -> ScrollMonitorView {
    let view = ScrollMonitorView()
    view.onPan = onPan
    view.onZoom = onZoom
    return view
  }

  func updateNSView(_ view: ScrollMonitorView, context: Context) {
    view.onPan = onPan
    view.onZoom = onZoom
  }

  final class ScrollMonitorView: NSView {
    var onPan: ((CGFloat, CGFloat) -> Void)?
    var onZoom: ((CGFloat, CGPoint) -> Void)?
    private nonisolated(unsafe) var monitor: Any?

    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      removeMonitor()
      guard window != nil else { return }
      monitor = NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { [weak self] event in
        guard let self, let win = self.window, event.window === win else { return event }
        let loc = self.convert(event.locationInWindow, from: nil)
        guard self.bounds.contains(loc) else { return event }
        let dy = event.hasPreciseScrollingDeltas ? event.scrollingDeltaY : event.scrollingDeltaY * 12
        let dx = event.hasPreciseScrollingDeltas ? event.scrollingDeltaX : event.scrollingDeltaX * 12
        if event.modifierFlags.contains(.command) || event.modifierFlags.contains(.control) {
          let factor = max(0.8, min(1.25, 1 + dy * 0.008))
          // Convert AppKit bottom-left Y to SwiftUI top-left Y.
          let swiftPoint = CGPoint(x: loc.x, y: self.bounds.height - loc.y)
          Task { @MainActor in self.onZoom?(factor, swiftPoint) }
        } else {
          Task { @MainActor in self.onPan?(dx, dy) }
        }
        return nil
      }
    }

    private func removeMonitor() {
      if let monitor { NSEvent.removeMonitor(monitor) }
      self.monitor = nil
    }

    deinit {
      if let monitor { NSEvent.removeMonitor(monitor) }
    }
  }
}
