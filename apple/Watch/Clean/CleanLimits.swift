import SwiftUI

extension ToolLimit {
    var fullest: LimitWindow? { known ? windows.max { $0.used < $1.used } : nil }
    var displayName: String { id == "opencode" ? "OpenCode" : id.capitalized }
    var limitTint: Color {
        if state == "out" || state == "low" { return Clean.red }
        return Clean.tint((fullest?.used ?? 0) / 100)
    }
}

extension LimitWindow {
    var left: Double { min(100, max(0, 100 - used)) / 100 }
    var wholePercent: Int { Int(min(100, max(0, 100 - used))) }
    var leftLabel: String { "\((left * 100).formatted(.number.precision(.fractionLength(0...1))))% left" }
}

/// One dial per tool: what remains in its tightest window, with every window and reset below.
struct CleanLimits: View {
    var tools: [ToolLimit]

    var body: some View {
        VStack(spacing: 0) {
            ForEach(tools) { tool in
                let kind = AgentKind(rawValue: tool.id) ?? .other
                VStack(alignment: .leading, spacing: 4) {
                    VStack(spacing: 4) {
                        HStack(spacing: 6) {
                            Creature(kind: kind, color: Clean.cream).frame(width: 20, height: 16)
                            Text(tool.displayName).font(Face.font(.footnote, .semibold))
                        }
                        ZStack {
                            WatchDial(fraction: tool.fullest?.left, tint: tool.limitTint)
                            VStack(spacing: -4) {
                                Text(tool.fullest.map { "\($0.wholePercent)" } ?? "–")
                                    .font(Face.thin(36))
                                Text(tool.fullest == nil ? "not known" : "% left").font(Face.font(.footnote))
                            }
                            .foregroundStyle(tool.limitTint)
                        }
                        .frame(width: 112, height: 112)
                        if let window = tool.fullest {
                            Text([window.name, window.back].compactMap { $0 }.joined(separator: " · "))
                                .multilineTextAlignment(.center)
                        }
                    }
                    .frame(maxWidth: .infinity)
                    if tool.known {
                        ForEach(Array(tool.windows.enumerated()), id: \.offset) { _, window in
                            Hairline()
                            Text("\(window.name) · \(window.leftLabel)")
                            if let back = window.back { Text(back).foregroundStyle(WatchDetail()) }
                        }
                    } else {
                        Text(tool.why ?? "not known").foregroundStyle(WatchDetail())
                    }
                }
                .padding(.bottom, 4)
                .hairRow()
                .accessibilityElement(children: .combine)
            }
        }
        .font(Face.font(.caption2))
        .monospacedDigit()
    }
}

/// A tap advances the caption, keeping the tools in the same tracks.
struct LeftPage: View {
    let tools: [ToolLimit]
    var problem: String? = nil
    var retry: () -> Void = {}
    @State private var selected: String?

    var body: some View {
        let ordered = tools.sorted { rank($0) < rank($1) }
        let closest = ordered.max { ($0.fullest?.used ?? -1) < ($1.fullest?.used ?? -1) }
        let tool = ordered.first { $0.id == selected } ?? closest
        let index = ordered.firstIndex { $0.id == tool?.id } ?? 0
        let start = index / 3 * 3
        Button {
            if tool == nil { retry() }
            else if ordered.count > 1 { selected = ordered[(index + 1) % ordered.count].id }
            else { Router.shared.path.append(.machines) }
        } label: {
            VStack(spacing: 7) {
                GeometryReader { proxy in
                    let side = min(proxy.size.width, proxy.size.height, 174)
                    ZStack {
                        ForEach(0..<3, id: \.self) { track in
                            let i = start + track
                            let item = i < ordered.count ? ordered[i] : nil
                            WatchArc(fraction: item?.fullest?.left, tint: color(item), width: side * 0.091)
                                .padding(side * CGFloat(track) * 0.116)
                                .opacity(i == index ? 1 : 0.72)
                        }
                        if let tool {
                            Creature(kind: AgentKind(rawValue: tool.id) ?? .other, color: color(tool))
                                .frame(width: side * 0.2)
                        }
                    }
                    .frame(width: side, height: side)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
                if let tool {
                    let percent = tool.fullest.map { "\($0.wholePercent)%" } ?? "–"
                    let reading = Text("\(tool.displayName) \(percent)").foregroundStyle(color(tool))
                    Text("\(reading) \(tool.fullest == nil ? "" : "left")")
                        .font(Face.font(.body, .semibold))
                        .multilineTextAlignment(.center)
                } else {
                    Text(problem ?? "Asking your Mac…").multilineTextAlignment(.center)
                    if problem != nil { Text("Tap to try again").font(Face.font(.footnote)).foregroundStyle(WatchDetail()) }
                }
            }
        }
        .buttonStyle(.press)
        .accessibilityHint(ordered.count > 1 ? "Next tool" : "Shows all limits")
    }

    private func rank(_ tool: ToolLimit) -> Int {
        ["claude", "codex", "antigravity"].firstIndex(of: tool.id) ?? 3
    }

    private func color(_ tool: ToolLimit?) -> Color {
        Clean.accent(AgentKind(rawValue: tool?.id ?? "") ?? .other)
    }
}
