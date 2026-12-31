// Crew panel (with Face creatures), node detail drawer, open questions strip, and folded rounds log dock.
import SwiftUI

/// Left crew list using the real Face creatures tinted with each tool's colour.
struct RoomPlanCrewPanel: View {
  let members: [RoomMember]
  let nodes: [RoomPlanNode]
  let edgeCount: Int
  @Binding var selectedCrewID: String?

  private var visibleMembers: [RoomMember] {
    members.filter { $0.role != "owner" }
  }

  private func nodeCount(for memberID: String) -> Int {
    nodes.filter { $0.owner == memberID }.count
  }

  private func isBuilding(for memberID: String) -> Bool {
    nodes.contains { $0.owner == memberID && $0.state == .building }
  }

  var body: some View {
    let newCount = nodes.filter(\.isNew).count
    VStack(alignment: .leading, spacing: 0) {
      HStack {
        Text("Crew")
          .font(.system(size: 12, weight: .medium))
          .foregroundStyle(RoomPlanStyle.quiet)
        Spacer()
        Text("\(visibleMembers.count) members")
          .font(.system(size: 11.5))
          .foregroundStyle(RoomPlanStyle.quiet)
      }
      .padding(.horizontal, 6)
      .padding(.bottom, 10)

      ScrollView {
        VStack(alignment: .leading, spacing: 2) {
          ForEach(visibleMembers) { member in
            crewRow(member)
          }
        }
      }
      .scrollIndicators(.never)

      VStack(alignment: .leading, spacing: 7) {
        Text("\(nodes.count) nodes · \(edgeCount) links" + (newCount > 0 ? " · \(newCount) new" : ""))
          .font(.system(size: 11))
          .foregroundStyle(RoomPlanStyle.quiet)
          .monospacedDigit()

        LazyVGrid(columns: [GridItem(.adaptive(minimum: 68), spacing: 8)], alignment: .leading, spacing: 5) {
          legendItem("Planned") { Circle().strokeBorder(RoomPlanStyle.ink.opacity(0.44), lineWidth: 1.3).frame(width: 8, height: 8) }
          legendItem("Building") { Circle().fill(RoomPlanStyle.building).frame(width: 8, height: 8) }
          legendItem("Works") { Image(systemName: "checkmark").font(.system(size: 8.5, weight: .bold)).foregroundStyle(RoomPlanStyle.ink) }
          legendItem("Needs you") {
            Text("!").font(.system(size: 8.5, weight: .bold)).foregroundStyle(RoomPlanStyle.ink)
              .frame(width: 12, height: 12)
              .overlay(RoundedRectangle(cornerRadius: 2.5).strokeBorder(RoomPlanStyle.ink, lineWidth: 1.2))
          }
          legendItem("New") { Circle().fill(RoomPlanStyle.ink).frame(width: 6, height: 6) }
        }
      }
      .padding(.horizontal, 6)
      .padding(.top, 10)
      .overlay(alignment: .top) { Rectangle().fill(RoomPlanStyle.line).frame(height: 1) }
    }
    .padding(.horizontal, 14)
    .padding(.top, 16)
    .padding(.bottom, 14)
    .frame(width: 242)
    .frame(maxHeight: .infinity, alignment: .top)
    .background(RoomPlanStyle.panel)
    .overlay(alignment: .trailing) { Rectangle().fill(RoomPlanStyle.line).frame(width: 1) }
  }

  private func crewRow(_ member: RoomMember) -> some View {
    let selected = selectedCrewID == member.id
    let active = isBuilding(for: member.id)
    let count = nodeCount(for: member.id)

    return Button {
      selectedCrewID = selected ? nil : member.id
    } label: {
      HStack(alignment: .top, spacing: 10) {
        Face(kind: member.kind, color: RoomBoardPane.Stage.own(member.kind))
          .frame(width: 24, height: 18)
          .padding(3)
          .background(RoomPlanStyle.surface, in: RoundedRectangle(cornerRadius: 8))
          .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(active ? RoomPlanStyle.building : RoomPlanStyle.lineStrong, lineWidth: 1))
          .overlay(alignment: .bottomTrailing) {
            if active {
              Circle()
                .fill(RoomPlanStyle.building)
                .frame(width: 8, height: 8)
                .overlay(Circle().strokeBorder(RoomPlanStyle.panel, lineWidth: 1.5))
                .offset(x: 2, y: 2)
            }
          }

        VStack(alignment: .leading, spacing: 2) {
          HStack(alignment: .firstTextBaseline) {
            Text(verbatim: member.name)
              .font(.system(size: 12.5, weight: .semibold))
              .foregroundStyle(RoomPlanStyle.ink)
              .lineLimit(1)
            Spacer(minLength: 4)
            Text("\(count)")
              .font(.system(size: 11))
              .foregroundStyle(RoomPlanStyle.quiet)
              .monospacedDigit()
          }
          Text(verbatim: member.roleName)
            .font(.system(size: 11))
            .foregroundStyle(RoomPlanStyle.quiet)
            .lineLimit(1)
          if !member.job.isEmpty {
            Text(verbatim: member.job)
              .font(.system(size: 11.5))
              .foregroundStyle(RoomPlanStyle.ink.opacity(0.78))
              .fixedSize(horizontal: false, vertical: true)
              .padding(.top, 1)
          }
        }
      }
      .padding(.horizontal, 8)
      .padding(.vertical, 8)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(selected ? RoomPlanStyle.raised : .clear, in: RoundedRectangle(cornerRadius: 8))
      .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(selected ? RoomPlanStyle.line : .clear, lineWidth: 1))
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(selected ? .isSelected : [])
    .accessibilityLabel("\(member.name), \(member.roleName), \(count) nodes" + (active ? ", building now" : ""))
  }

  private func legendItem<Icon: View>(_ label: String, @ViewBuilder icon: () -> Icon) -> some View {
    HStack(spacing: 5) {
      icon()
      Text(label)
        .font(.system(size: 11))
        .foregroundStyle(RoomPlanStyle.quiet)
        .lineLimit(1)
    }
  }
}

/// Right detail drawer opened on double-click or Return. Plain text only; http/https links show host only.
struct RoomPlanDetailDrawer: View {
  let node: RoomPlanNode
  let ownerName: String
  let incoming: [(edge: RoomPlanEdge, fromTitle: String)]
  let outgoing: [(edge: RoomPlanEdge, toTitle: String)]
  let onClose: () -> Void
  let onSelectNode: (String) -> Void
  let onSaveNote: (String) -> Void

  @State private var noteDraft = ""
  @State private var editingNote = false
  @Environment(\.openURL) private var openURL

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(alignment: .top, spacing: 10) {
        VStack(alignment: .leading, spacing: 6) {
          HStack(spacing: 6) {
            RoomPlanStyle.serviceMark(for: node)
            Text(verbatim: node.kind.label)
              .font(.system(size: 11))
              .foregroundStyle(RoomPlanStyle.quiet)
            stateBadge
            if node.isNew {
              Text("New since Go")
                .font(.system(size: 10.5, weight: .medium))
                .foregroundStyle(RoomPlanStyle.ink)
                .padding(.horizontal, 7)
                .frame(height: 19)
                .background(RoomPlanStyle.raised, in: Capsule())
                .overlay(Capsule().strokeBorder(RoomPlanStyle.lineStrong, lineWidth: 1))
            }
          }
          Text(verbatim: node.title.isEmpty ? "Untitled" : node.title)
            .font(.system(size: 17, weight: .semibold))
            .foregroundStyle(RoomPlanStyle.ink)
            .textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
        }
        Spacer(minLength: 4)
        Button(action: onClose) {
          Image(systemName: "xmark")
            .font(.system(size: 12, weight: .medium))
            .foregroundStyle(RoomPlanStyle.quiet)
            .frame(width: 26, height: 26)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .keyboardShortcut(.escape, modifiers: [])
        .accessibilityLabel("Close details")
        .help("Close (Esc)")
      }
      .padding(.horizontal, 18)
      .padding(.vertical, 16)
      .overlay(alignment: .bottom) { Rectangle().fill(RoomPlanStyle.line).frame(height: 1) }

      ScrollView {
        VStack(alignment: .leading, spacing: 18) {
          if !node.text.isEmpty {
            Text(verbatim: node.text)
              .font(.system(size: 13))
              .foregroundStyle(RoomPlanStyle.ink.opacity(0.92))
              .textSelection(.enabled)
              .fixedSize(horizontal: false, vertical: true)
              .lineSpacing(3)
          }

          if node.isNew, let why = node.why, !why.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
              Text(verbatim: "New since Go" + whoWhenSuffix)
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(RoomPlanStyle.ink)
              Text(verbatim: why)
                .font(.system(size: 12))
                .foregroundStyle(RoomPlanStyle.quiet)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoomPlanStyle.surface, in: RoundedRectangle(cornerRadius: 9))
            .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(RoomPlanStyle.lineStrong, lineWidth: 1))
          }

          detailsSection
          noteSection

          if !incoming.isEmpty || !outgoing.isEmpty {
            connectionsSection
          }
        }
        .padding(18)
      }
      .scrollIndicators(.never)
    }
    .frame(width: 320)
    .frame(maxHeight: .infinity, alignment: .top)
    .background(RoomPlanStyle.panel)
    .overlay(alignment: .leading) { Rectangle().fill(RoomPlanStyle.line).frame(width: 1) }
    .onAppear { noteDraft = node.text }
    .onChange(of: node.id) { _, _ in
      noteDraft = node.text
      editingNote = false
    }
  }

  private var whoWhenSuffix: String {
    let time = RoomPlanStyle.timeText(node.at)
    var bits: [String] = []
    if !node.by.isEmpty { bits.append("Added by \(node.by)") }
    if !time.isEmpty { bits.append("at \(time)") }
    return bits.isEmpty ? "" : ". " + bits.joined(separator: " ") + " —"
  }

  private var stateBadge: some View {
    HStack(spacing: 5) {
      if node.state == .building {
        Circle().fill(RoomPlanStyle.building).frame(width: 6, height: 6)
      } else {
        RoomPlanStateSign(state: node.state).scaleEffect(0.85)
      }
      Text(node.state.label)
        .font(.system(size: 10.5, weight: .medium))
        .foregroundStyle(node.state == .building ? RoomPlanStyle.building : RoomPlanStyle.ink)
    }
    .padding(.horizontal, 7)
    .frame(height: 19)
    .background(node.state == .building ? RoomPlanStyle.buildingSoft : RoomPlanStyle.surface, in: Capsule())
    .overlay(Capsule().strokeBorder(node.state == .building ? RoomPlanStyle.buildingLine : RoomPlanStyle.line, lineWidth: 1))
  }

  private var detailsSection: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text("Details")
        .font(.system(size: 11.5, weight: .medium))
        .foregroundStyle(RoomPlanStyle.quiet)
        .padding(.bottom, 8)
        .accessibilityAddTraits(.isHeader)

      if !ownerName.isEmpty {
        detailRow("Owner", value: ownerName, link: nil)
      }
      let time = RoomPlanStyle.timeText(node.at)
      if !node.by.isEmpty || !time.isEmpty {
        detailRow("Updated", value: [node.by, time].filter { !$0.isEmpty }.joined(separator: " · "), link: nil)
      }
      ForEach(Array(node.items.enumerated()), id: \.offset) { _, item in
        detailRow(item.k, value: item.v, link: RoomPlanLayout.safeURL(item.link))
      }
    }
  }

  private func detailRow(_ key: String, value: String, link: (url: URL, host: String)?) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 12) {
      Text(verbatim: key)
        .font(.system(size: 12))
        .foregroundStyle(RoomPlanStyle.quiet)
        .frame(width: 78, alignment: .leading)
      VStack(alignment: .leading, spacing: 3) {
        Text(verbatim: value)
          .font(.system(size: 12.5))
          .foregroundStyle(RoomPlanStyle.ink)
          .textSelection(.enabled)
          .fixedSize(horizontal: false, vertical: true)
        if let link {
          Button {
            openURL(link.url)
          } label: {
            Label(link.host, systemImage: "arrow.up.right")
              .font(.system(size: 11.5))
              .foregroundStyle(RoomPlanStyle.quiet)
          }
          .buttonStyle(.plain)
          .help(link.url.absoluteString)
          .accessibilityLabel("Open \(link.host) in browser")
        }
      }
      Spacer(minLength: 0)
    }
    .padding(.vertical, 7)
    .overlay(alignment: .top) { Rectangle().fill(RoomPlanStyle.line).frame(height: 1) }
  }

  private var noteSection: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack {
        Text("Your note")
          .font(.system(size: 11.5, weight: .medium))
          .foregroundStyle(RoomPlanStyle.quiet)
        Spacer()
        Button(editingNote ? "Cancel" : "Edit") {
          if editingNote {
            noteDraft = node.text
            editingNote = false
          } else {
            noteDraft = node.text
            editingNote = true
          }
        }
        .font(.system(size: 11.5))
        .foregroundStyle(RoomPlanStyle.quiet)
        .buttonStyle(.plain)
      }
      if editingNote {
        TextEditor(text: $noteDraft)
          .font(.system(size: 12.5))
          .foregroundStyle(RoomPlanStyle.ink)
          .scrollContentBackground(.hidden)
          .padding(8)
          .frame(minHeight: 72, maxHeight: 140)
          .background(RoomPlanStyle.surface, in: RoundedRectangle(cornerRadius: 8))
          .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(RoomPlanStyle.lineStrong, lineWidth: 1))
        HStack {
          Spacer()
          Button("Save note") {
            let trimmed = noteDraft.trimmingCharacters(in: .whitespacesAndNewlines)
            onSaveNote(trimmed)
            editingNote = false
          }
          .buttonStyle(.plain)
          .font(.system(size: 12, weight: .semibold))
          .foregroundStyle(Theme.onPaper)
          .padding(.horizontal, 12)
          .frame(height: 26)
          .background(RoomPlanStyle.ink, in: Capsule())
        }
      }
    }
  }

  private var connectionsSection: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text("Connections")
        .font(.system(size: 11.5, weight: .medium))
        .foregroundStyle(RoomPlanStyle.quiet)
        .padding(.bottom, 8)
        .accessibilityAddTraits(.isHeader)

      ForEach(incoming, id: \.edge.id) { item in
        connectionRow(prefix: "← from", title: item.fromTitle, label: item.edge.label, targetID: item.edge.from)
      }
      ForEach(outgoing, id: \.edge.id) { item in
        connectionRow(prefix: "→ to", title: item.toTitle, label: item.edge.label, targetID: item.edge.to)
      }
    }
  }

  private func connectionRow(prefix: String, title: String, label: String?, targetID: String) -> some View {
    Button {
      onSelectNode(targetID)
    } label: {
      HStack(spacing: 8) {
        Text(verbatim: "\(prefix) \(title)")
          .font(.system(size: 12.5))
          .foregroundStyle(RoomPlanStyle.ink)
          .lineLimit(1)
        Spacer(minLength: 4)
        if let label, !label.isEmpty {
          Text(verbatim: label)
            .font(.system(size: 11.5))
            .foregroundStyle(RoomPlanStyle.quiet)
        }
      }
      .padding(.vertical, 7)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .overlay(alignment: .top) { Rectangle().fill(RoomPlanStyle.line).frame(height: 1) }
  }
}

/// Open questions strip shown before Go: accept the suggested answer or type your own.
struct RoomPlanQuestionsStrip: View {
  let questions: [RoomPlanQuestion]
  let onAnswer: (String, String) -> Void

  @State private var editingID: String?
  @State private var draft = ""

  var body: some View {
    if !questions.isEmpty {
      VStack(alignment: .leading, spacing: 8) {
        ForEach(questions) { q in
          let answered = (q.answer ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
          HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(verbatim: q.text)
              .font(.system(size: 12.5, weight: .medium))
              .foregroundStyle(RoomPlanStyle.ink)
              .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 8)
            if editingID == q.id {
              TextField("Your answer", text: $draft)
                .textFieldStyle(.plain)
                .font(.system(size: 12))
                .foregroundStyle(RoomPlanStyle.ink)
                .padding(.horizontal, 8)
                .frame(width: 220, height: 24)
                .background(RoomPlanStyle.surface, in: RoundedRectangle(cornerRadius: 6))
                .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(RoomPlanStyle.lineStrong, lineWidth: 1))
                .onSubmit {
                  let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
                  if !text.isEmpty { onAnswer(q.id, text) }
                  editingID = nil
                }
              Button("Save") {
                let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
                if !text.isEmpty { onAnswer(q.id, text) }
                editingID = nil
              }
              .buttonStyle(.plain)
              .font(.system(size: 11.5, weight: .semibold))
              .foregroundStyle(Theme.onPaper)
              .padding(.horizontal, 9)
              .frame(height: 22)
              .background(RoomPlanStyle.ink, in: Capsule())
              Button("Cancel") { editingID = nil }
                .buttonStyle(.plain)
                .font(.system(size: 11.5))
                .foregroundStyle(RoomPlanStyle.quiet)
            } else if !answered.isEmpty {
              Text(verbatim: answered)
                .font(.system(size: 11.5))
                .foregroundStyle(RoomPlanStyle.quiet)
                .lineLimit(1)
              Button("Change") {
                draft = answered
                editingID = q.id
              }
              .buttonStyle(.plain)
              .font(.system(size: 11.5))
              .foregroundStyle(RoomPlanStyle.ink)
            } else {
              Text(verbatim: "Suggested: \(q.suggest)")
                .font(.system(size: 11.5))
                .foregroundStyle(RoomPlanStyle.quiet)
                .lineLimit(1)
              Button("Accept") {
                onAnswer(q.id, q.suggest)
              }
              .buttonStyle(.plain)
              .font(.system(size: 11.5, weight: .semibold))
              .foregroundStyle(Theme.onPaper)
              .padding(.horizontal, 10)
              .frame(height: 22)
              .background(RoomPlanStyle.ink, in: Capsule())
              Button("Change") {
                draft = q.suggest
                editingID = q.id
              }
              .buttonStyle(.plain)
              .font(.system(size: 11.5))
              .foregroundStyle(RoomPlanStyle.ink)
              .padding(.horizontal, 9)
              .frame(height: 22)
              .background(RoomPlanStyle.surface, in: Capsule())
              .overlay(Capsule().strokeBorder(RoomPlanStyle.lineStrong, lineWidth: 1))
            }
          }
        }
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 9)
      .background(RoomPlanStyle.panel)
      .overlay(alignment: .bottom) { Rectangle().fill(RoomPlanStyle.line).frame(height: 1) }
    }
  }
}

/// Bottom collapsible rounds log dock, folded at first.
struct RoomPlanLogDock: View {
  let entries: [RoomPlanLogEntry]
  @Binding var expanded: Bool
  let onSelectNode: (String) -> Void

  @Environment(\.accessibilityReduceMotion) private var still

  var body: some View {
    VStack(spacing: 0) {
      Button {
        withAnimation(still ? nil : .easeInOut(duration: 0.18)) {
          expanded.toggle()
        }
      } label: {
        HStack(spacing: 10) {
          Text("Rounds log")
            .font(.system(size: 12, weight: .medium))
            .foregroundStyle(RoomPlanStyle.ink)
          Text("\(entries.count) \(entries.count == 1 ? "entry" : "entries")")
            .font(.system(size: 11.5))
            .foregroundStyle(RoomPlanStyle.quiet)
            .monospacedDigit()
          if let latest = entries.first {
            Rectangle().fill(RoomPlanStyle.lineStrong).frame(width: 1, height: 12)
            Text(verbatim: "\(latest.round) · \(latest.nodeTitle) — \(latest.change)")
              .font(.system(size: 11.5))
              .foregroundStyle(RoomPlanStyle.quiet)
              .lineLimit(1)
          }
          Spacer()
          Image(systemName: "chevron.up")
            .font(.system(size: 11, weight: .medium))
            .foregroundStyle(RoomPlanStyle.quiet)
            .rotationEffect(.degrees(expanded ? 180 : 0))
        }
        .padding(.horizontal, 18)
        .frame(height: 36)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Rounds log, \(entries.count) entries, " + (expanded ? "expanded" : "collapsed"))

      if expanded {
        Rectangle().fill(RoomPlanStyle.line).frame(height: 1)
        ScrollView {
          VStack(spacing: 0) {
            HStack(spacing: 12) {
              Text("Round").frame(width: 54, alignment: .leading)
              Text("Time").frame(width: 52, alignment: .leading)
              Text("Node").frame(width: 148, alignment: .leading)
              Text("Who").frame(width: 82, alignment: .leading)
              Text("Change").frame(maxWidth: .infinity, alignment: .leading)
              Text("State").frame(width: 104, alignment: .leading)
            }
            .font(.system(size: 11, weight: .medium))
            .foregroundStyle(RoomPlanStyle.quiet)
            .padding(.horizontal, 18)
            .padding(.vertical, 8)
            .overlay(alignment: .bottom) { Rectangle().fill(RoomPlanStyle.line).frame(height: 1) }

            ForEach(entries) { entry in
              Button {
                if let nodeId = entry.nodeId { onSelectNode(nodeId) }
              } label: {
                HStack(spacing: 12) {
                  Text(verbatim: entry.round).foregroundStyle(RoomPlanStyle.quiet).monospacedDigit().frame(width: 54, alignment: .leading)
                  Text(verbatim: entry.time).foregroundStyle(RoomPlanStyle.quiet).monospacedDigit().frame(width: 52, alignment: .leading)
                  Text(verbatim: entry.nodeTitle).foregroundStyle(RoomPlanStyle.ink).lineLimit(1).frame(width: 148, alignment: .leading)
                  Text(verbatim: entry.who).foregroundStyle(RoomPlanStyle.quiet).lineLimit(1).frame(width: 82, alignment: .leading)
                  Text(verbatim: entry.change).foregroundStyle(RoomPlanStyle.ink).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                  HStack(spacing: 6) {
                    RoomPlanStateSign(state: entry.state).scaleEffect(0.85)
                    Text(entry.state.label)
                      .foregroundStyle(entry.state == .building ? RoomPlanStyle.building : entry.state == .works || entry.state == .needsYou ? RoomPlanStyle.ink : RoomPlanStyle.quiet)
                  }
                  .frame(width: 104, alignment: .leading)
                }
                .font(.system(size: 12))
                .padding(.horizontal, 18)
                .padding(.vertical, 7)
                .contentShape(Rectangle())
              }
              .buttonStyle(.plain)
              .overlay(alignment: .bottom) { Rectangle().fill(RoomPlanStyle.line.opacity(0.6)).frame(height: 1) }
            }
          }
        }
        .frame(height: 184)
      }
    }
    .background(RoomPlanStyle.panel)
    .overlay(alignment: .top) { Rectangle().fill(RoomPlanStyle.line).frame(height: 1) }
  }
}
