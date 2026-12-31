import SwiftUI
import WatchKit

struct NowPage: View {
    let work: WatchWork
    let needs: Int

    var body: some View {
        GeometryReader { proxy in
            let side = min(proxy.size.width, proxy.size.height)
            Button { Router.shared.path.append(.machines) } label: {
                ZStack {
                    WatchDial(fraction: work.known > 0 ? Double(work.working) / Double(work.known) : nil)
                    VStack(spacing: 0) {
                        if work.working > 0 {
                            Text("\(work.working)").font(.system(size: max(32, side * 0.4), weight: .light))
                                .monospacedDigit().lineLimit(1).minimumScaleFactor(0.55)
                            Text("working").foregroundStyle(WatchDetail())
                        } else {
                            Creature(kind: .claude, color: Clean.dim, asleep: true)
                                .frame(width: side * 0.23).padding(.bottom, 6)
                            Text("All quiet").fontWeight(.semibold)
                        }
                    }
                    .multilineTextAlignment(.center)
                    .frame(width: side * 0.72)
                }
                .frame(width: side, height: side)
            }
            .buttonStyle(.press)
            .accessibilityLabel(sentence)
            .accessibilityHint("Shows machines and limits")
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private var sentence: String {
        let count = work.working == 0 ? "All quiet." : "\(work.working) working."
        return count + (needs > 0 ? " \(needs) \(needs == 1 ? "needs" : "need") you." : "")
    }
}

struct WhoPage: View {
    let running: [Agent]
    @Environment(\.dynamicTypeSize) private var type

    var body: some View {
        if running.isEmpty {
            Button("See projects") { Router.shared.path.append(.projects) }.buttonStyle(.block)
        } else {
            GeometryReader { proxy in
                let size = min(54, max(40, proxy.size.height / 3 - 8))
                ScrollView {
                    LazyVStack(spacing: 6) {
                        ForEach(running) { agent in
                            row(agent, size: size)
                        }
                    }
                }
            }
        }
    }

    private func row(_ agent: Agent, size: CGFloat) -> some View {
        let name = agent.isChief ? "Alfred" : agent.project.isEmpty ? agent.tool : agent.project
        let detail = agent.doing.isEmpty ? agent.title : agent.doing
        let team = agent.team
        let share = team.flatMap { $0.total > 0 ? Double($0.working) / Double($0.total) : nil }
        return Button { Router.shared.path.append(.chat(agent.id)) } label: {
            HStack(spacing: 9) {
                ZStack {
                    WatchArc(fraction: share ?? 1, tint: Clean.accent(agent.kind), width: size * 0.09)
                    Creature(kind: agent.kind, color: Clean.cream).frame(width: size * 0.54)
                }.frame(width: size, height: size)
                VStack(alignment: .leading, spacing: 1) {
                    Text(name.split(whereSeparator: \.isWhitespace).prefix(2).joined(separator: " "))
                        .font(Face.font(.headline, .semibold))
                    Text(verbatim: detail).font(Face.font(.footnote)).foregroundStyle(WatchDetail())
                }
                .lineLimit(type >= .xxLarge ? 2 : 1)
                Spacer(minLength: 0)
            }
        }
        .buttonStyle(.press)
        .zoomSource(agent.id)
        .accessibilityLabel([name, agent.isChief ? "" : agent.tool, detail].filter { !$0.isEmpty }.joined(separator: ". "))
        .accessibilityHint("Opens the chat and helpers")
    }
}

struct WatchFinish: Identifiable {
    let id = UUID()
    let name: String
    let duration: String
    var chat: String?

    var caption: String {
        if duration.isEmpty { return "Finished" }
        return duration.hasPrefix("at least") ? "Took \(duration)" : "Finished in \(duration)"
    }

    static func latest(old: [Agent], new: [Agent], since: [String: Date]) -> Self? {
        let events = CrewPayoff.between(old: old, new: new)
        guard let item = new.first(where: { events[$0.id] == .finished || events[$0.id] == .teamDone }) else { return nil }
        // The live interval is a lower bound. Don't count time offline or with the wrist down.
        guard let start = since[item.id] else { return nil }
        let seconds = max(0, Int(Date.now.timeIntervalSince(start)))
        let elapsed = seconds < 60 ? "\(seconds) sec" : "\(seconds / 60) min"
        return Self(name: item.isChief ? "Alfred" : item.title.isEmpty ? item.project : item.title,
                    duration: seconds > 0 ? "at least \(elapsed)" : "", chat: item.id)
    }
}

struct DonePage: View {
    let finish: WatchFinish
    let selected: Bool
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Binding var played: UUID?

    private var still: Bool {
        reduced || !selected || played == finish.id || ProcessInfo.processInfo.isLowPowerModeEnabled
    }

    var body: some View {
        Button { Router.shared.path.append(finish.chat.map(Route.chat) ?? .projects) } label: {
            VStack(spacing: 3) {
                ZStack {
                    Canvas { ctx, size in
                        let r = max(0, min(size.width, size.height) / 2 - 2)
                        let colors = [Clean.cream, Clean.orange, Clean.blue, Clean.green]
                        for i in 0..<40 {
                            let angle = Double(i) * .pi / 20
                            func point(_ scale: Double) -> CGPoint {
                                CGPoint(x: size.width/2 + r * cos(angle) * scale, y: size.height/2 + r * sin(angle) * scale)
                            }
                            var tick = Path()
                            tick.move(to: point(0.68))
                            tick.addLine(to: point([1, 0.82, 0.75, 0.85][i % 4]))
                            ctx.stroke(tick, with: .color(colors[i % 4]), style: StrokeStyle(lineWidth: 3, lineCap: .round))
                        }
                    }
                    .scaleEffect(still ? 1 : 0.52)
                    Image(systemName: "checkmark").resizable().scaledToFit().bold()
                        .containerRelativeFrame(.horizontal) { width, _ in min(36, width * 0.2) }
                }
                .frame(maxHeight: 136)
                Text(finish.name).font(Face.font(.headline, .semibold)).lineLimit(2)
                    .opacity(still ? 1 : 0)
                Text(finish.caption)
                    .font(Face.font(.footnote)).foregroundStyle(WatchDetail())
                    .opacity(still ? 1 : 0)
            }
            .multilineTextAlignment(.center)
        }
        .buttonStyle(.press)
        .accessibilityLabel("\(finish.name). \(finish.caption).")
        .accessibilityHint(finish.chat == nil ? "Opens projects" : "Opens the chat")
        .onChange(of: selected ? finish.id : nil, initial: true) {
            guard selected, played != finish.id else { return }
            WKInterfaceDevice.current().play(.click)
            withAnimation(reduced || ProcessInfo.processInfo.isLowPowerModeEnabled ? nil : .spring(duration: 0.42, bounce: 0.22)) {
                played = finish.id
            }
        }
    }
}
