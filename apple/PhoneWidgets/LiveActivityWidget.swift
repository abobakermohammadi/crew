import ActivityKit
import SwiftUI
import WidgetKit

private let light = Ground.color(Ground.text), faint = Ground.color(Ground.text).opacity(0.65)

struct CrewLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: CrewActivityAttributes.self) { context in
            VStack(alignment: .leading, spacing: 6) {
                if let pending = context.state.pending {
                    ApprovalCard(pending: pending)
                } else {
                    HStack(alignment: .bottom, spacing: 12) {
                        Creature(kind: .claude, color: light).frame(width: 44, height: 36)
                        Counts(state: context.state)
                        Spacer(minLength: 0)
                    }
                    Rectangle().fill(Color.white.opacity(Ground.line)).frame(height: 1)
                }
                Footer(context: context)
            }
            .padding(12)
            // The fit of a command on the card is computed for this text size.
            .dynamicTypeSize(...DynamicTypeSize.large)
            .activityBackgroundTint(Ground.color(Ground.page))
            .activitySystemActionForegroundColor(light)
        } dynamicIsland: { context in
            let waiting = context.state.waiting
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Creature(kind: context.state.pending?.kind ?? .claude, color: light).frame(width: 36, height: 28)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Counts(state: context.state, short: true)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Group {
                        if let pending = context.state.pending {
                            ApprovalCard(pending: pending)
                        } else {
                            Text(context.state.note ?? "nothing needs you")
                                .font(.footnote).foregroundStyle(faint)
                        }
                    }
                    .dynamicTypeSize(...DynamicTypeSize.large)
                }
            } compactLeading: {
                Creature(kind: context.state.pending?.kind ?? .claude, color: light).frame(width: 24, height: 18)
                    .accessibilityLabel("Crew")
            } compactTrailing: {
                Text(waiting > 0 ? "!\(waiting)" : "●\(context.state.working)")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(light)
                    .accessibilityLabel(waiting > 0 ? "\(waiting) need\(waiting == 1 ? "s" : "") you" : "\(context.state.working) working")
            } minimal: {
                Creature(kind: context.state.pending?.kind ?? .claude,
                         color: light).frame(width: 22, height: 18)
                    .accessibilityLabel(waiting > 0 ? "Crew, \(waiting) need\(waiting == 1 ? "s" : "") you" : "Crew")
            }
            .keylineTint(light)
        }
    }
}

private struct Counts: View {
    var state: CrewActivityAttributes.ContentState
    var short = false
    var body: some View {
        HStack(spacing: 10) {
            Text(short ? "●\(state.working)" : "● \(state.working) working").foregroundStyle(light)
            Text(short ? "!\(state.waiting)" : "! \(state.waiting) waiting")
                .foregroundStyle(state.waiting > 0 ? light : faint)
        }
        .font(.footnote)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(state.working) working, \(state.waiting) waiting")
    }
}

private struct ApprovalCard: View {
    var pending: CrewActivityAttributes.Pending
    @Environment(\.redactionReasons) private var redaction

    var body: some View {
        // No saved command (the approval came by push) means nothing to judge, so no Allow.
        let command = ActivityCommand.load(pending.id)
        // A hidden command is an unseen one.
        let canAllow = redaction.isEmpty && pending.canAllow && command.map { ActivityCommand.fitsCard($0.detail) } == true
        ViewThatFits(in: .vertical) {
            if canAllow { card(command, canAllow: true).fixedSize(horizontal: false, vertical: true) }
            card(command, canAllow: false)
        }
    }

    private func card(_ command: ActivityCommand?, canAllow: Bool) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
                Text(pending.tool.prefix(1).uppercased() + pending.tool.dropFirst()).fontWeight(.semibold).foregroundStyle(light)
                Text(pending.project).foregroundStyle(faint).privacySensitive()
                Spacer(minLength: 0)
                Text(command?.title ?? "needs you").foregroundStyle(light).privacySensitive()
            }
            .font(.footnote)
            .lineLimit(1)
            Text(verbatim: command?.detail ?? "Open Crew to read it.")
                .font(Theme.mono(.caption))
                .foregroundStyle(light)
                .lineLimit(canAllow ? nil : 3)
                .fixedSize(horizontal: false, vertical: canAllow)
                .privacySensitive()
            HStack(spacing: 8) {
                if canAllow {
                    Button(intent: AllowApprovalIntent(approval: pending.id)) {
                        label("Allow", Ground.color(Ground.page), light)
                    }
                } else {
                    Link(destination: openURL) { label("Look first", Ground.color(Ground.page), light) }
                }
                Button(intent: DenyApprovalIntent(approval: pending.id)) {
                    label("Deny", light, Ground.color(Ground.raised))
                }
            }
            .buttonStyle(.plain)
        }
    }

    private var openURL: URL {
        var c = URLComponents()
        c.scheme = "crew"
        c.host = "approval"
        c.queryItems = [URLQueryItem(name: "id", value: pending.id)]
        return c.url ?? URL(filePath: "/")
    }

    private func label(_ text: String, _ color: Color, _ fill: Color) -> some View {
        Text(text)
            .font(.callout.weight(.semibold))
            .foregroundStyle(color)
            .frame(maxWidth: .infinity, minHeight: 40)
            .background(fill, in: Capsule())
            .contentShape(Rectangle())
    }
}

private struct Footer: View {
    var context: ActivityViewContext<CrewActivityAttributes>
    var body: some View {
        let at = Date(timeIntervalSince1970: Double(context.state.at) / 1000)
            .formatted(date: .omitted, time: .shortened)
        if let note = context.state.note {
            line(note, light)
        } else if context.isStale {
            line("Old, as of \(at). Open Crew.", light)
        } else if context.state.pending == nil {
            line("\(context.attributes.mac), as of \(at)", faint)
        }
    }
    private func line(_ text: String, _ color: Color) -> some View {
        Text(text).font(.footnote).foregroundStyle(color).lineLimit(1)
    }
}
