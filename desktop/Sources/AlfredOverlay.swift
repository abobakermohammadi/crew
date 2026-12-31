import SwiftUI

struct AlfredReaction: Equatable {
  enum Kind: Int { case needs, offline, finished, limit }
  var chat: String
  var kind: Kind
  var text: String

  static func changes(from before: CrewState, to after: CrewState) -> [AlfredReaction] {
    guard !before.rev.isEmpty else { return [] }
    let old = Dictionary(before.agents.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    let oldNeeds = Set(before.approvals.compactMap(\.agentId) + before.agents.filter { $0.state == .waiting }.map(\.id))
    let needs = Set(after.approvals.compactMap(\.agentId) + after.agents.filter { $0.state == .waiting }.map(\.id))
    var events = [AlfredReaction]()
    for agent in after.agents where agent.parentId == nil && agent.archived != true && !agent.isChief {
      if needs.contains(agent.id) && !oldNeeds.contains(agent.id) {
        events.append(.init(chat: agent.id, kind: .needs, text: "\(agent.title) needs a yes from you."))
      } else if old[agent.id]?.state == .working && agent.state != .working && !needs.contains(agent.id) {
        events.append(.init(chat: agent.id, kind: .finished, text: "\(agent.title) is done."))
      }
    }
    let oldMachines = Dictionary(before.machines.map { ($0.name, $0.connected) }, uniquingKeysWith: { first, _ in first })
    for machine in after.machines where !machine.connected && oldMachines[machine.name] != false {
      events.append(.init(chat: "", kind: .offline, text: "\(machine.name) went offline."))
    }
    let agents = Set(after.agents.map(\.id))
    for approval in after.approvals where approval.agentId.map({ !agents.contains($0) && !oldNeeds.contains($0) }) == true {
      let name = approval.project.isEmpty ? "An agent" : approval.project
      events.append(.init(chat: approval.agentId ?? "", kind: .needs, text: "\(name) needs a yes from you."))
    }
    return events.sorted { $0.kind.rawValue < $1.kind.rawValue }
  }
}

@MainActor @Observable final class AlfredReactionQueue {
  private var events = [AlfredReaction]()
  private var keys = Set<String>()
  private var lastShown = Date.distantPast
  func nextEligibleDate(now: Date) -> Date? {
    guard !events.isEmpty else { return nil }
    let date = lastShown.addingTimeInterval(60)
    return date > now ? date : nil
  }
  func add(_ new: [AlfredReaction]) {
    for event in new {
      let key = "\(event.kind.rawValue):\(event.chat):\(event.text)"
      if keys.insert(key).inserted { events.append(event) }
    }
    events.sort { $0.kind.rawValue < $1.kind.rawValue }
  }
  func take(now: Date, typing: Bool, quiet: Bool, cardVisible: Bool) -> AlfredReaction? {
    guard !typing, !quiet, !cardVisible, now.timeIntervalSince(lastShown) >= 60, !events.isEmpty else { return nil }
    lastShown = now
    return events.removeFirst()
  }
  func quietToday() { events.removeAll(); keys.removeAll() }
}

enum AlfredCorner: String, CaseIterable {
  case tl, tr, bl, br
  static func valid(_ value: String?) -> String { allCases.first { $0.rawValue == value }?.rawValue ?? "br" }
  var alignment: Alignment {
    switch self { case .tl: .topLeading; case .tr: .topTrailing; case .bl: .bottomLeading; case .br: .bottomTrailing }
  }
  static func snap(_ point: CGPoint, size: CGSize, blocked: [CGRect]) -> AlfredCorner? {
    let corners: [(AlfredCorner, CGPoint)] = [(.tl, CGPoint(x: 34, y: 34)), (.tr, CGPoint(x: size.width - 34, y: 34)), (.bl, CGPoint(x: 34, y: size.height - 34)), (.br, CGPoint(x: size.width - 34, y: size.height - 34))]
    let free = corners.filter { corner, center in
      let box = CGRect(x: center.x - 24, y: center.y - 24, width: 48, height: 48)
      return !blocked.contains { $0.intersects(box) }
    }
    return free.min { hypot($0.1.x - point.x, $0.1.y - point.y) < hypot($1.1.x - point.x, $1.1.y - point.y) }?.0
  }
}

struct AlfredStartCard: Equatable {
  let label: String
  let title: String
  let prompt: String
}

struct AlfredStartCards: View {
  @Environment(Desk.self) private var d
  static func cards(needsOwner: Bool, hasLeads: Bool, hasLimits: Bool, hasProjects: Bool) -> [AlfredStartCard] {
    var result = [AlfredStartCard]()
    if needsOwner { result.append(.init(label: "Needs you", title: "What needs me?", prompt: "What needs my attention?")) }
    if hasLeads { result.append(.init(label: "Today", title: "What happened today?", prompt: "What happened today?")) }
    if hasLimits { result.append(.init(label: "Accounts", title: "Which account has room left?", prompt: "Which account has room left?")) }
    if hasProjects { result.append(.init(label: "Start", title: "Start something new", prompt: "Help me start something new.")) }
    return Array(result.prefix(4))
  }
  private var cards: [AlfredStartCard] {
    let leads = d.state.leads.filter { !$0.isChief && $0.archived != true }
    return Self.cards(needsOwner: d.needsOwner, hasLeads: !leads.isEmpty,
                      hasLimits: d.limits.contains { !$0.windows.isEmpty }, hasProjects: !d.projects.isEmpty)
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text("Start here").font(.ui(size: 12)).foregroundStyle(Theme.supporting)
      ForEach(Array(cards.enumerated()), id: \.offset) { _, card in
        Button {
          d.drafts["chief"] = card.prompt
          if let chief = d.chief { d.send(chief) }
        } label: {
          VStack(alignment: .leading, spacing: 4) {
            Text(card.label.uppercased()).font(.ui(size: 10, weight: .medium)).foregroundStyle(Theme.supporting)
            Text(card.title).font(.ui(size: 13, weight: .medium))
          }.frame(maxWidth: .infinity, alignment: .leading).padding(10).background(Theme.paper.opacity(0.045), in: RoundedRectangle(cornerRadius: 9))
        }.buttonStyle(.plain).accessibilityLabel(card.title)
      }
    }.frame(maxWidth: .infinity, alignment: .leading)
  }
}

struct AlfredWorkedLine: View {
  let steps: [ChatMessage]
  @State private var expanded = false
  private var seconds: Int {
    let times = steps.compactMap(\.at)
    guard let first = times.min(), let last = times.max() else { return 0 }
    return max(0, (last - first) / 1000)
  }
  static func summary(seconds: Int, steps: Int) -> String {
    "Worked for \(max(0, seconds))s, \(steps) \(steps == 1 ? "step" : "steps")"
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Button { expanded.toggle() } label: {
        HStack(spacing: 6) {
          AlfredWorkOrb()
          Text(Self.summary(seconds: seconds, steps: steps.count))
            .font(.ui(size: 11.5)).foregroundStyle(Theme.supporting)
          Image(systemName: "chevron.right").font(.system(size: 9)).rotationEffect(.degrees(expanded ? 90 : 0)).foregroundStyle(Theme.dim)
        }.contentShape(Rectangle())
      }.buttonStyle(.plain).accessibilityLabel("Worked for \(seconds) seconds, \(steps.count) steps. Show steps")
      if expanded {
        VStack(alignment: .leading, spacing: 8) { ForEach(steps) { Message(m: $0) } }
          .padding(.leading, 22)
      }
    }
  }
}

/// A tiny native marker for Alfred's completed work; no image or package dependency.
struct AlfredWorkOrb: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var turning = false
  var body: some View {
    ZStack {
      Circle().fill(LinearGradient(colors: [Theme.paper.opacity(0.2), Theme.raised], startPoint: .topLeading, endPoint: .bottomTrailing))
      Circle().strokeBorder(Theme.paper.opacity(0.22), lineWidth: 0.7)
      Circle().fill(Theme.paper.opacity(0.82)).frame(width: 3, height: 3).offset(x: 3.2, y: -2.7)
    }.frame(width: 15, height: 15).rotationEffect(.degrees(turning ? 360 : 0))
      .onAppear { guard !reduceMotion else { return }; withAnimation(.linear(duration: 7).repeatForever(autoreverses: false)) { turning = true } }
      .accessibilityHidden(true)
  }
}

struct AlfredOverlay: View {
  @Environment(Desk.self) private var d
  @State private var drag = CGSize.zero
  @State private var moving = false
  @State private var menu = false
  @State private var offerDesktop = false
  private var corner: AlfredCorner { AlfredCorner(rawValue: d.alfredCorner) ?? .br }
  private func blocked(in size: CGSize) -> [CGRect] {
    if d.selected?.isChief != true {
      let hasApproval = d.state.approvals.contains { $0.agentId == d.selected?.id || $0.id == d.selected?.approvalId }
      return [CGRect(x: 0, y: max(0, size.height - (hasApproval ? 280 : 150)), width: size.width, height: hasApproval ? 280 : 150)]
    }
    return []
  }

  var body: some View {
    GeometryReader { geo in
      let openCorners = blocked(in: geo.size)
      let origin = CGPoint(x: (corner == .tl || corner == .bl) ? 34 : geo.size.width - 34,
                           y: (corner == .tl || corner == .tr) ? 34 : geo.size.height - 34)
      let snappedCorner = AlfredCorner.snap(origin, size: geo.size, blocked: openCorners)
      let place = snappedCorner ?? corner
      ZStack(alignment: place.alignment) {
        if let bubble = d.alfredBubble {
          Button {
            d.alfredBubble = nil
            if !bubble.chat.isEmpty { d.open(bubble.chat) }
            else if let chief = d.chief { d.open(chief.id) }
          } label: {
            Text(bubble.text).font(.ui(size: 12.5)).padding(.horizontal, 12).padding(.vertical, 9)
              .background(Theme.raised, in: RoundedRectangle(cornerRadius: 12)).overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.cardLine))
          }.buttonStyle(.plain).accessibilityLabel("Open chat: \(bubble.text)")
            .frame(maxWidth: 250).offset(x: place == .tl || place == .bl ? 12 : -12, y: place == .tl || place == .tr ? 62 : -62)
        }
        if menu {
          VStack(alignment: .leading, spacing: 2) {
            Button("Open Alfred chat") { menu = false; if let chief = d.chief { d.open(chief.id) } }
            Button(d.alfredQuietToday ? "Resume Alfred" : "Quiet for today") { if d.alfredQuietToday { d.store?.removeObject(forKey: "alfredQuietDay") } else { d.quietAlfredToday() }; menu = false }
          }.buttonStyle(.plain).font(.ui(size: 12)).padding(7).background(Theme.raised, in: RoundedRectangle(cornerRadius: 10)).overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.cardLine))
            .offset(x: place == .tl || place == .bl ? 8 : -8, y: place == .tl || place == .tr ? 58 : -58)
        }
        if d.alfredFloatingOpen, let chief = d.chief {
          VStack(spacing: 0) {
            HStack(spacing: 8) {
              Bot(size: 24, pose: d.alfredPose ?? .idle)
              Text("Alfred").font(.ui(size: 13, weight: .semibold))
              Spacer()
              Button("Open big") { d.alfredFloatingOpen = false; d.open(chief.id) }
              Button("Close") { d.alfredFloatingOpen = false }
            }.padding(.horizontal, 12).frame(height: 42)
            Conversation(a: chief).frame(height: min(440, max(300, geo.size.height - 90)))
          }.frame(width: min(390, geo.size.width - 28)).background(Look.page, in: RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Theme.cardLine)).shadow(color: .black.opacity(0.42), radius: 22, y: 8)
            .padding(.horizontal, 12).padding(.vertical, 62)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: place.alignment)
            .accessibilityElement(children: .contain).accessibilityLabel("Alfred chat")
        }
        Button {
          if !moving {
            d.alfredFloatingOpen.toggle()
            if d.store?.object(forKey: "alfredDesktopOffered") == nil {
              d.store?.set(true, forKey: "alfredDesktopOffered")
              offerDesktop = true
            }
          }
        } label: {
          Bot(size: 44, pose: d.alfredPose ?? .idle).frame(width: 48, height: 48).contentShape(Circle())
        }.buttonStyle(.plain).accessibilityLabel("Open Alfred chat").accessibilityHint("Drag to move Alfred to another corner")
          .simultaneousGesture(DragGesture(minimumDistance: 6).onChanged { value in moving = true; drag = value.translation }
            .onEnded { value in
              let end = CGPoint(x: origin.x + value.predictedEndTranslation.width, y: origin.y + value.predictedEndTranslation.height)
              if let snapped = AlfredCorner.snap(end, size: geo.size, blocked: openCorners) {
                d.alfredCorner = snapped.rawValue
              }
              drag = .zero
              DispatchQueue.main.async { moving = false }
            })
          .offset(drag).overlay(alignment: place == .tl || place == .bl ? .topTrailing : .topLeading) {
            Button { menu.toggle() } label: { Image(systemName: "ellipsis").font(.system(size: 10, weight: .bold)).frame(width: 20, height: 20).background(Theme.raised, in: Circle()) }
              .buttonStyle(.plain).accessibilityLabel("Alfred menu").offset(x: place == .tl || place == .bl ? 7 : -7, y: -3)
          }
          .padding(10).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: place.alignment)
      }
      .opacity(snappedCorner == nil ? 0 : 1).allowsHitTesting(snappedCorner != nil)
      .onChange(of: snappedCorner) { _, value in if let value { d.alfredCorner = value.rawValue } }
    }.alert("Take me out of the window?", isPresented: $offerDesktop) {
      Button("On the whole screen") { d.alfredHome = .desktop; d.alfredFloatingOpen = false }
      Button("Keep me inside Crew", role: .cancel) {}
    }.allowsHitTesting(true)
  }
}
