import SwiftUI

// Plain content views: no store, no navigation, so they can be rendered anywhere.

extension Agent {
    /// Chief wears the house orange; everyone else their tool's colour.
    var color: Color { Face.loud(isChief ? Theme.orange : kind.color) }
}

/// A small pixel spark, once, each time `trigger` changes. Invisible at rest and with Reduce Motion.
struct Spark: View {
    var trigger: Int
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Canvas { ctx, size in
            for (x, y) in [(0.14, 0.3), (0.24, 0.05), (0.76, 0.02), (0.86, 0.34), (0.5, 0.0)] {
                ctx.fill(Path(CGRect(x: size.width * x, y: size.height * y, width: 4, height: 4)), with: .color(Theme.yellow))
            }
        }
        .keyframeAnimator(initialValue: 0.0, trigger: trigger) { [reduceMotion] view, t in
            view.opacity(reduceMotion ? 0 : t).scaleEffect(1.25 - t * 0.25)
        } keyframes: { _ in
            LinearKeyframe(1, duration: 0.15)
            LinearKeyframe(0, duration: 0.4)
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// Chief's page: an open line.
struct ChiefCard: View {
    var chief: Agent
    var news = false
    var animate = false
    var stale = false
    var open: () -> Void = {}
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Button(action: open) {
            VStack(spacing: 5) {
                LiveCreature(kind: .other, state: chief.state == .working ? .working : .done, animate: animate, stale: stale,
                             tint: Theme.orange, mark: news && !stale ? "!" : "")
                    .frame(minHeight: 34, maxHeight: 76)
                VStack(alignment: .leading, spacing: 1) {
                    Text("✻ Chief").font(Face.font(.headline, .bold)).foregroundStyle(stale ? Theme.dim : Theme.orange)
                    Text(line).font(Face.font(.footnote))
                        .foregroundStyle(stale ? Theme.dim : news ? Theme.yellow : .white)
                        .lineLimit(typeSize.isAccessibilitySize ? 2 : 3)
                        .minimumScaleFactor(0.8)
                }
                .box(stale ? Theme.dim.opacity(0.5) : Theme.orange, fill: .black.opacity(0.85))
                .layoutPriority(1)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.press)
        .accessibilityHint("Opens the conversation")
    }

    private var line: String {
        if chief.state == .working { return chief.doing.isEmpty ? "thinking…" : "\(chief.doing)…" }
        return news ? "has something for you" : "the line is open"
    }
}

struct AgentCard: View {
    var agent: Agent
    var animate = false
    var stale = false
    var team: TeamSummary? = nil
    var openTeam: () -> Void = {}
    var open: () -> Void = {}
    var hint = "Opens the chat"
    /// Changes once per real event: allowed and back to work, turn finished, team done.
    var payoff = 0
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(spacing: team == nil ? 5 : 3) {
            Button(action: open) {
            VStack(spacing: team == nil ? 5 : 3) {
            LiveCreature(kind: agent.kind, state: agent.state, animate: animate, stale: stale, minis: team?.minis ?? [])
                .payoffHop(trigger: payoff)
                .overlay { Spark(trigger: payoff) }
                .frame(minHeight: 34, maxHeight: team == nil ? 76 : 66)
            VStack(alignment: .leading, spacing: 1) {
                if team == nil {
                    HStack(spacing: 5) {
                        dot
                        Text(state)
                    }
                    .font(Face.font(.footnote, .semibold))
                    .foregroundStyle(tint)
                    Text(doing)
                        .font(Face.font(.footnote))
                        .foregroundStyle(stale ? Theme.dim : .white)
                        .lineLimit(typeSize.isAccessibilitySize ? 1 : 2)
                } else {
                    // A team page needs the room for its crew: state and task share a line.
                    HStack(spacing: 5) {
                        dot.foregroundStyle(tint)
                        Text(agent.state == .working && !stale ? doing : "\(state) · \(doing)")
                            .foregroundStyle(stale ? Theme.dim : .white)
                            .lineLimit(1)
                    }
                    .font(Face.font(.footnote))
                }
            }
            .terminalBox(agent.tool, trailing: agent.project, color: stale ? Theme.dim.opacity(0.5) : Theme.orange,
                         padding: 7, titleColor: stale ? Theme.dim : agent.color)
            // The words win; the creature takes what is left.
            .layoutPriority(1)
            }
            .contentShape(Rectangle())
            }
            .buttonStyle(.press)
            .layoutPriority(1)
            .accessibilityHint(hint)
            if let team {
                Button(action: openTeam) {
                    Text("\(team.line) ›")
                        .font(Face.font(.caption2, .bold))
                        .foregroundStyle(stale ? Theme.dim : team.color)
                        .lineLimit(1)
                        .minimumScaleFactor(0.6)
                        .frame(maxWidth: .infinity, minHeight: 28)
                        .background(Theme.panel, in: RoundedRectangle(cornerRadius: 9))
                        .contentShape(Rectangle().inset(by: -6))
                }
                .buttonStyle(.press)
                .layoutPriority(2)
                .accessibilityLabel("Team: \(team.line)")
                .accessibilityHint("Shows the workers")
            }
        }
    }

    private var state: String { stale ? "was \(agent.state.label)" : agent.state.label }
    private var tint: Color { stale ? Theme.dim : agent.state.color }
    private var doing: String { agent.doing.isEmpty ? agent.title : agent.doing }
    private var dot: some View { Circle().frame(width: 7, height: 7).accessibilityHidden(true) }
}

struct ApprovalCard: View {
    var approval: Approval
    var agent: Agent?

    var position: String?

    private var who: String? {
        guard let agent else { return nil }
        return agent.isChief ? "Alfred" : agent.tool.prefix(1).uppercased() + agent.tool.dropFirst()
    }

    /// Six words at most, from what the request is.
    private var question: (text: String, says: Bool) {
        let title = approval.title.trimmingCharacters(in: .whitespacesAndNewlines)
        if approval.questions?.isEmpty == false { return ("What do you prefer?", false) }
        return switch title {
        case "Bash", "shell", "exec_command": ("Run this command?", true)
        case "Edit", "MultiEdit", "Write", "Update", "apply_patch": ("Change this file?", true)
        case "Read": ("Read this file?", true)
        case "WebFetch", "WebSearch": ("Use the web?", true)
        default: title.hasSuffix("?") && title.split(whereSeparator: \.isWhitespace).count <= 6 ? (title, true) : ("Allow this?", false)
        }
    }

    var body: some View {
        VStack(alignment: Face.clean ? .center : .leading, spacing: 3) {
            if Face.clean {
                Creature(kind: agent?.kind ?? .claude, color: Clean.ink).frame(width: 24, height: 18)
                    .frame(width: 40, height: 40).background(Clean.cream, in: Circle())
                    .accessibilityHidden(true)
                Text(question.text).font(Face.font(.headline, .semibold)).multilineTextAlignment(.center)
                    .accessibilityAddTraits(.isHeader)
                Text([who, approval.project, position].compactMap { $0 }.joined(separator: ", "))
                    .font(Face.font(.footnote)).foregroundStyle(Face.dim).multilineTextAlignment(.center)
                // What the question doesn't say already.
                if !question.says { title.font(Face.font(.footnote)).multilineTextAlignment(.center) }
            } else {
                HStack(spacing: 8) {
                    Creature(kind: agent?.kind ?? .claude, color: agent?.color).frame(width: 36, height: 26)
                    VStack(alignment: .leading, spacing: 0) {
                        Text(agent?.tool ?? "Chat").font(Face.font(.footnote, .bold)).foregroundStyle(agent?.color ?? Theme.orange)
                        Text(approval.project).font(Face.font(.caption2)).foregroundStyle(Theme.dim)
                    }
                    .lineLimit(1)
                }
                .accessibilityElement(children: .combine)
                title.font(Face.font(.footnote, .semibold)).foregroundStyle(Theme.yellow)
            }
            if let note = approval.note, !note.isEmpty {
                Text(note).font(Face.font(.caption2)).foregroundStyle(Face.dim)
                    .multilineTextAlignment(Face.clean ? .center : .leading).fixedSize(horizontal: false, vertical: true)
            }
            if approval.truncated {
                Text("Command cut off.")
                    .font(Face.font(.footnote, .bold))
                    .foregroundStyle(Face.red)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: Face.clean ? .center : .leading)
    }

    private var title: some View {
        Text(approval.title).fixedSize(horizontal: false, vertical: true)
    }
}

/// What an agent needs your hands for. Its words, quoted; nothing here opens anything.
struct HandsBox: View {
    var hands: Hands

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text("! needs your hands").font(Face.font(.footnote, .bold)).foregroundStyle(Face.loud(Theme.yellow))
            Text([hands.worker, hands.project].compactMap { $0 }.joined(separator: " · "))
                .font(Face.font(.caption2)).foregroundStyle(Face.dim)
            if !hands.reason.isEmpty {
                Text(verbatim: "“\(hands.reason)”").font(Face.font(.footnote))
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let app = hands.app { Text("└ app: \(app)").font(Face.font(.caption2)).foregroundStyle(Face.dim) }
            if let host = hands.url.flatMap({ URL(string: $0)?.host() }) {
                Text("└ mentions: \(host)").font(Face.font(.caption2)).foregroundStyle(Face.dim)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .box(Theme.yellow)
        .accessibilityElement(children: .combine)
    }
}

/// Who a draft goes to and what it says, shown before anything is sent.
struct DraftCard: View {
    var to: Agent?
    var text: String

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Creature(kind: to?.kind ?? .other, color: to?.color ?? Face.loud(Theme.dim)).frame(width: 36, height: 26)
                VStack(alignment: .leading, spacing: 0) {
                    Text(to.map { "to \($0.isChief && Face.clean ? "Alfred" : $0.tool)" } ?? "to nobody yet")
                        .font(Face.font(.footnote, .bold)).foregroundStyle(to?.color ?? Face.loud(Theme.yellow))
                    if to?.isChief != true {
                        Text(to?.project ?? "Pick a chat").font(Face.font(.caption2)).foregroundStyle(Face.dim)
                    }
                }
                .lineLimit(1)
            }
            .accessibilityElement(children: .combine)
            Text(verbatim: text)
                .font(Face.font(.footnote))
                .fixedSize(horizontal: false, vertical: true)
                .box()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
