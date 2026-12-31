// Main room plan view and its dedicated second macOS window.
import SwiftUI

struct RoomPlanView: View {
  let session: RoomSession
  /// True inside the dedicated second window (shows the room title in its own top bar).
  var standaloneWindow = false
  /// Optional node id pre-opened in the right drawer (used by snapshots).
  var initialDrawerNodeID: String? = nil

  @State private var crewOpen = true
  @State private var selectedCrewID: String?
  @State private var selectedNodeID: String?
  @State private var drawerNodeID: String?
  @State private var logExpanded = false
  @State private var scale: CGFloat = 1
  @State private var offset: CGSize = .zero
  @State private var fitTrigger = 0
  @State private var going = false
  @State private var dragPreviews: [String: CGPoint] = [:]

  private var plan: RoomPlan? { session.room?.plan }
  private var room: Room? { session.room }

  private var rawNodes: [RoomPlanNode] {
    guard let plan else { return [] }
    return Array(plan.nodes.values).sorted { $0.id < $1.id }
  }

  private var rawEdges: [RoomPlanEdge] {
    guard let plan else { return [] }
    return Array(plan.edges.values).sorted { $0.id < $1.id }
  }

  private var positions: [String: CGPoint] {
    var base = RoomPlanLayout.positions(nodes: rawNodes, edges: rawEdges)
    for (id, point) in dragPreviews { base[id] = point }
    return base
  }

  private var orderedNodes: [RoomPlanNode] {
    RoomPlanLayout.orderedNodes(rawNodes, positions: positions)
  }

  private var routedEdges: [RoomPlanRoutedEdge] {
    RoomPlanLayout.routeEdges(edges: rawEdges, positions: positions)
  }

  private var buildingNode: RoomPlanNode? {
    rawNodes.first { $0.state == .building }
  }

  private var openQuestions: [RoomPlanQuestion] {
    guard let plan, plan.state != .go else { return [] }
    return plan.questions.values.sorted { $0.id < $1.id }
  }

  private var logEntries: [RoomPlanLogEntry] {
    var out: [RoomPlanLogEntry] = []
    if let plan {
      if let active = buildingNode {
        let who = memberName(active.owner)
        out.append(.init(
          id: "live-\(active.id)",
          round: "R\(max(1, room?.round ?? 1))",
          time: RoomPlanStyle.timeText(active.at),
          nodeId: active.id,
          nodeTitle: active.title,
          who: who.isEmpty ? active.by : who,
          change: active.why ?? active.text,
          state: active.state
        ))
      }
      for task in session.tasks.reversed() {
        let state: RoomPlanNodeState = task.state == "done" ? .works : task.state == "running" ? .building : .planned
        out.append(.init(
          id: "t-\(task.id)",
          round: "R\(max(1, task.round))",
          time: RoomPlanStyle.timeText(task.doneAt ?? task.startedAt),
          nodeId: nil,
          nodeTitle: task.title,
          who: memberName(task.member),
          change: task.title,
          state: state
        ))
      }
      if out.isEmpty {
        for (i, msg) in session.messages.reversed().enumerated() where msg.kind != "system" {
          out.append(.init(
            id: "m-\(msg.id)",
            round: "P\(max(1, session.messages.count - i))",
            time: RoomPlanStyle.timeText(msg.at),
            nodeId: nil,
            nodeTitle: msg.kind == "plan" ? "Plan rev \(plan.rev)" : "Update",
            who: memberName(msg.from),
            change: msg.text,
            state: .planned
          ))
        }
      }
    }
    return out
  }

  var body: some View {
    if let plan, let room {
      VStack(spacing: 0) {
        topBar(plan: plan, room: room)

        if let error = session.planError, !error.isEmpty {
          HStack(spacing: 8) {
            Image(systemName: "exclamationmark.triangle")
              .foregroundStyle(RoomPlanStyle.ink)
            Text(verbatim: error)
              .font(.system(size: 12.5, weight: .medium))
              .foregroundStyle(RoomPlanStyle.ink)
            Spacer()
            Button("Dismiss") { session.planError = nil }
              .buttonStyle(.plain)
              .font(.system(size: 12))
              .foregroundStyle(RoomPlanStyle.quiet)
          }
          .padding(.horizontal, 18)
          .padding(.vertical, 8)
          .background(RoomPlanStyle.raised)
          .overlay(alignment: .bottom) { Rectangle().fill(RoomPlanStyle.line).frame(height: 1) }
        }

        if plan.state == .draft {
          HStack(spacing: 8) {
            Circle().strokeBorder(RoomPlanStyle.quiet, lineWidth: 1.3).frame(width: 7, height: 7)
            Text("They are planning. Nothing is built yet.")
              .font(.system(size: 12.5))
              .foregroundStyle(RoomPlanStyle.quiet)
            Spacer()
          }
          .padding(.horizontal, 18)
          .padding(.vertical, 8)
          .background(RoomPlanStyle.panel)
          .overlay(alignment: .bottom) { Rectangle().fill(RoomPlanStyle.line).frame(height: 1) }
        } else if !openQuestions.isEmpty && plan.state == .ready {
          RoomPlanQuestionsStrip(questions: openQuestions) { qId, answer in
            Task { await session.changePlan(.answer(qId, answer: answer)) }
          }
        }

        HStack(spacing: 0) {
          if crewOpen {
            RoomPlanCrewPanel(
              members: room.members,
              nodes: rawNodes,
              edgeCount: rawEdges.count,
              selectedCrewID: $selectedCrewID
            )
          }

          ZStack(alignment: .top) {
            RoomPlanCanvas(
              nodes: rawNodes,
              orderedNodes: orderedNodes,
              positions: positions,
              edges: routedEdges,
              buildingNodeID: buildingNode?.id,
              selectedCrewID: selectedCrewID,
              selectedNodeID: $selectedNodeID,
              drawerNodeID: $drawerNodeID,
              scale: $scale,
              offset: $offset,
              fitTrigger: fitTrigger,
              onOpenNode: { id in
                selectedNodeID = id
                drawerNodeID = id
              },
              onMoveNode: { id, point in
                Task { await session.changePlan(.move(id, x: Double(point.x), y: Double(point.y))) }
              },
              onDragPreview: { id, point in
                if let point { dragPreviews[id] = point }
                else { dragPreviews.removeValue(forKey: id) }
              },
              onZoomIn: { scale = min(RoomPlanLayout.maxScale, scale * 1.18) },
              onZoomOut: { scale = max(RoomPlanLayout.minScale, scale / 1.18) },
              onFit: { size in applyFit(size) }
            )

            if let active = buildingNode {
              HStack(spacing: 8) {
                Circle().fill(RoomPlanStyle.building).frame(width: 7, height: 7)
                Text(verbatim: "\(memberName(active.owner)): \(active.title)" + (active.why.map { " — \($0)" } ?? ""))
                  .font(.system(size: 12))
                  .foregroundStyle(RoomPlanStyle.ink)
                  .lineLimit(1)
              }
              .padding(.horizontal, 12)
              .frame(height: 28)
              .background(RoomPlanStyle.panel.opacity(0.94), in: Capsule())
              .overlay(Capsule().strokeBorder(RoomPlanStyle.lineStrong, lineWidth: 1))
              .padding(.top, 12)
              .allowsHitTesting(false)
            }
          }
          .frame(maxWidth: .infinity, maxHeight: .infinity)

          if let drawerNodeID, let node = plan.nodes[drawerNodeID] {
            let incoming = rawEdges
              .filter { $0.to == node.id }
              .map { ($0, plan.nodes[$0.from]?.title ?? $0.from) }
            let outgoing = rawEdges
              .filter { $0.from == node.id }
              .map { ($0, plan.nodes[$0.to]?.title ?? $0.to) }
            RoomPlanDetailDrawer(
              node: node,
              ownerName: memberName(node.owner),
              incoming: incoming,
              outgoing: outgoing,
              onClose: { self.drawerNodeID = nil },
              onSelectNode: { target in
                selectedNodeID = target
                self.drawerNodeID = target
              },
              onSaveNote: { text in
                Task { await session.changePlan(.note(node.id, text: text)) }
              }
            )
          }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)

        RoomPlanLogDock(entries: logEntries, expanded: $logExpanded) { nodeID in
          selectedNodeID = nodeID
          drawerNodeID = nodeID
        }
      }
      .background(RoomPlanStyle.bg)
      .foregroundStyle(RoomPlanStyle.ink)
      .focusedSceneValue(\.roomPlanZoom, RoomPlanZoomActions(
        zoomIn: { scale = min(RoomPlanLayout.maxScale, scale * 1.18) },
        zoomOut: { scale = max(RoomPlanLayout.minScale, scale / 1.18) },
        fit: { fitTrigger += 1 }
      ))
      .onAppear {
        if let initialDrawerNodeID, plan.nodes[initialDrawerNodeID] != nil {
          selectedNodeID = initialDrawerNodeID
          drawerNodeID = initialDrawerNodeID
        }
      }
    } else {
      EmptyView()
    }
  }

  private func topBar(plan: RoomPlan, room: Room) -> some View {
    HStack(spacing: 12) {
      Button {
        crewOpen.toggle()
      } label: {
        Image(systemName: "sidebar.left")
          .font(.system(size: 13))
          .foregroundStyle(crewOpen ? RoomPlanStyle.ink : RoomPlanStyle.quiet)
          .frame(width: 28, height: 28)
          .background(crewOpen ? RoomPlanStyle.raised : .clear, in: RoundedRectangle(cornerRadius: 7))
          .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(crewOpen ? RoomPlanStyle.line : .clear, lineWidth: 1))
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .help("Toggle crew panel")
      .accessibilityLabel(crewOpen ? "Hide crew panel" : "Show crew panel")

      if standaloneWindow {
        Text(verbatim: room.title)
          .font(.system(size: 15.5, weight: .semibold))
          .foregroundStyle(RoomPlanStyle.ink)
          .lineLimit(1)
        Rectangle().fill(RoomPlanStyle.lineStrong).frame(width: 1, height: 16)
      }

      // State pill
      HStack(spacing: 7) {
        Circle()
          .fill(plan.state == .go ? RoomPlanStyle.building : .clear)
          .overlay(Circle().strokeBorder(plan.state == .go ? RoomPlanStyle.building : RoomPlanStyle.quiet, lineWidth: 1.4))
          .frame(width: 6.5, height: 6.5)
        Text(statePillTitle(plan: plan, room: room))
          .font(.system(size: 12, weight: .medium))
          .foregroundStyle(RoomPlanStyle.ink)
      }
      .padding(.horizontal, 10)
      .frame(height: 24)
      .background(RoomPlanStyle.surface, in: Capsule())
      .overlay(Capsule().strokeBorder(RoomPlanStyle.line, lineWidth: 1))

      // Days 1 to 7 budget stepper
      HStack(spacing: 6) {
        Text("Days")
          .font(.system(size: 12))
          .foregroundStyle(RoomPlanStyle.quiet)
        Button {
          Task { await session.changePlan(.days(plan.days - 1)) }
        } label: {
          Text("−")
            .font(.system(size: 12.5))
            .frame(width: 18, height: 18)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(plan.days <= 1)
        .accessibilityLabel("Decrease days")

        Text("\(plan.days)")
          .font(.system(size: 12, weight: .medium))
          .monospacedDigit()
          .foregroundStyle(RoomPlanStyle.ink)

        Button {
          Task { await session.changePlan(.days(plan.days + 1)) }
        } label: {
          Text("+")
            .font(.system(size: 12.5))
            .frame(width: 18, height: 18)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(plan.days >= 7)
        .accessibilityLabel("Increase days")
      }
      .padding(.leading, 10)
      .padding(.trailing, 4)
      .frame(height: 24)
      .overlay(Capsule().strokeBorder(RoomPlanStyle.line, lineWidth: 1))

      if !plan.rev.isEmpty {
        Text("rev \(plan.rev)")
          .font(.system(size: 11.5))
          .monospacedDigit()
          .foregroundStyle(RoomPlanStyle.quiet)
      }

      Spacer(minLength: 12)

      // Go button ONLY in state ready, with its one line under it.
      if plan.state == .ready {
        VStack(alignment: .trailing, spacing: 4) {
          Button {
            guard !going else { return }
            going = true
            let rev = session.planRev
            Task {
              _ = await session.go(rev: rev)
              going = false
            }
          } label: {
            Text(going ? "Starting…" : "Go")
              .font(.system(size: 13, weight: .semibold))
              .foregroundStyle(Theme.onPaper)
              .frame(minWidth: 84, minHeight: 30)
              .padding(.horizontal, 18)
              .background(RoomPlanStyle.ink, in: RoundedRectangle(cornerRadius: 8))
          }
          .buttonStyle(.plain)
          .disabled(going)
          .accessibilityLabel("Go. Accept plan revision \(session.planRev)")

          Text("Works alone for up to \(plan.days) \(plan.days == 1 ? "day" : "days"). Never pays, publishes or signs up.")
            .font(.system(size: 10.5))
            .foregroundStyle(RoomPlanStyle.quiet)
            .lineLimit(1)
        }
      } else if plan.state == .go {
        VStack(alignment: .trailing, spacing: 4) {
          Text("Running…")
            .font(.system(size: 12.5, weight: .medium))
            .foregroundStyle(RoomPlanStyle.ink)
            .padding(.horizontal, 18)
            .frame(minWidth: 84, minHeight: 30)
            .background(RoomPlanStyle.surface, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(RoomPlanStyle.lineStrong, lineWidth: 1))

          Text("Works alone for up to \(plan.days) \(plan.days == 1 ? "day" : "days"). Never pays, publishes or signs up.")
            .font(.system(size: 10.5))
            .foregroundStyle(RoomPlanStyle.quiet)
            .lineLimit(1)
        }
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 8)
    .frame(minHeight: 60)
    .background(RoomPlanStyle.panel)
    .overlay(alignment: .bottom) { Rectangle().fill(RoomPlanStyle.line).frame(height: 1) }
  }

  private func statePillTitle(plan: RoomPlan, room: Room) -> String {
    switch plan.state {
    case .draft: "Planning"
    case .ready: "Plan ready"
    case .go: room.round > 0 ? "Building · R\(room.round)" : "Building"
    }
  }

  private func memberName(_ id: String) -> String {
    if id.isEmpty { return "" }
    return room?.members.first { $0.id == id }?.name ?? id.capitalized
  }

  private func applyFit(_ viewport: CGSize) {
    let bounds = RoomPlanLayout.bounds(positions: positions)
    let result = RoomPlanLayout.fit(bounds: bounds, viewport: viewport, padding: 48)
    scale = result.scale
    offset = result.offset
  }
}

/// Real second macOS window hosting a room's plan canvas (can go full screen).
struct RoomPlanWindowView: View {
  @Environment(Desk.self) private var desk
  let roomId: String

  var body: some View {
    let session = RoomsModel.shared.session(roomId)
    Group {
      if session.room?.plan != nil {
        RoomPlanView(session: session, standaloneWindow: true)
      } else {
        Text("No plan available for this room.")
          .foregroundStyle(Theme.dim)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .background(RoomPlanStyle.bg)
      }
    }
    .onAppear {
      desk.roomsReady()
      if desk.demo {
        RoomsModel.shared.seed()
      }
    }
    .whileSeen("plan-window:" + roomId) {
      await session.watch()
    }
  }
}
