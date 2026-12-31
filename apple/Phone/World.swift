import SwiftUI

extension EnvironmentValues {
    /// Where a creature grows into its terminal from.
    @Entry var crewZoom: Namespace.ID? = nil
}

private struct ZoomSource: ViewModifier {
    var id: String
    @Environment(\.crewZoom) private var zoom
    func body(content: Content) -> some View {
        if let zoom { content.matchedTransitionSource(id: id, in: zoom) } else { content }
    }
}

extension View {
    func zoomSource(_ id: String) -> some View { modifier(ZoomSource(id: id)) }
}

/// The crew scene: one page per project. Swipe and the crew walks over; the stars lag behind.
struct CrewWorld: View {
    var projects: [(name: String, agents: [Agent])]
    var teams: [String: [Worker]]
    var runs: [String: PayoffRun]
    var skip: () -> Void
    var open: (Agent) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var page: String?

    private var sceneHeight: CGFloat {
        let most = projects.map { min($0.agents.count, TeamScene.limit) }.max() ?? 1
        return CGFloat(max(1, (most + 3) / 4)) * TeamScene.slotHeight
    }
    private var index: Int { projects.firstIndex { $0.name == page } ?? 0 }

    var body: some View {
        VStack(spacing: 4) {
            ScrollView(.horizontal) {
                LazyHStack(spacing: 0) {
                    ForEach(projects, id: \.name) { project in
                        VStack(spacing: 0) {
                            PixelSky().frame(height: 96)
                                .visualEffect { [reduceMotion] sky, proxy in
                                    sky.offset(x: reduceMotion ? 0 : -proxy.frame(in: .scrollView(axis: .horizontal)).minX * 0.5)
                                }
                            Spacer(minLength: 0)
                            TeamScene(leads: project.agents, teams: teams, runs: runs) { agent in
                                skip()
                                open(agent)
                            }
                        }
                        .frame(height: 96 + sceneHeight)
                        .containerRelativeFrame(.horizontal)
                        .clipped()
                        .id(project.name)
                    }
                }
                .scrollTargetLayout()
            }
            .scrollTargetBehavior(.paging)
            .scrollPosition(id: $page)
            .scrollIndicators(.hidden)
            .frame(height: 96 + sceneHeight)
            // A light tick per project, only for swipes.
            .sensoryFeedback(.selection, trigger: page) { old, _ in old != nil }
            if projects.indices.contains(index) {
                let shown = projects[index]
                HStack(spacing: 8) {
                    Text(shown.name).foregroundStyle(Theme.orange)
                    if projects.count > 1 { Text("‹ \(index + 1)/\(projects.count) ›").foregroundStyle(Theme.dim) }
                    if shown.agents.count > TeamScene.limit {
                        Text("+\(shown.agents.count - TeamScene.limit) below").foregroundStyle(Theme.dim)
                    }
                }
                .font(Theme.mono(.footnote))
                .accessibilityElement(children: .combine)
            }
        }
    }
}

/// A creature looks over the edge while you pull to refresh. It follows the finger, nothing else.
struct PullPeek: ViewModifier {
    @State private var pull: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content
            // Zero while scrolling normally, so this costs nothing then.
            .onScrollGeometryChange(for: CGFloat.self) {
                min(64, max(0, -($0.contentOffset.y + $0.contentInsets.top))).rounded()
            } action: { _, new in pull = new }
            .overlay(alignment: .top) {
                Creature(kind: .claude)
                    .frame(width: 56, height: 40)
                    .offset(y: reduceMotion ? 0 : min(0, pull * 0.8 - 40))
                    .frame(height: 40, alignment: .top)
                    .clipped()
                    .opacity(min(1, pull / 24))
                    .allowsHitTesting(false)
            }
    }
}

/// Follows the finger sideways and leaves with its speed; let go early and it springs back.
struct FlickAway: ViewModifier {
    var gone: () -> Void
    @State private var x: CGFloat = 0
    /// nil until the drag has shown which way it goes.
    @State private var sideways: Bool?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content
            .offset(x: reduceMotion ? 0 : x)
            .opacity(1 - min(0.8, abs(x) / 320))
            .simultaneousGesture(
                DragGesture(minimumDistance: 12)
                    .onChanged { drag in
                        if sideways == nil { sideways = abs(drag.translation.width) > abs(drag.translation.height) }
                        if sideways == true { x = drag.translation.width }
                    }
                    .onEnded { drag in
                        defer { sideways = nil }
                        guard sideways == true else { return }
                        let end = drag.predictedEndTranslation.width
                        if abs(end) > 180 {
                            withAnimation(.interpolatingSpring(duration: 0.25, bounce: 0,
                                                               initialVelocity: abs(drag.velocity.width / max(1, end)))) {
                                x = end > 0 ? 600 : -600
                            } completion: {
                                gone()
                                x = 0
                            }
                        } else {
                            withAnimation(.snappy(duration: 0.25)) { x = 0 }
                        }
                    }
            )
            .accessibilityAction(named: "Dismiss", gone)
    }
}

/// A sent line comes up from the prompt, once.
struct ShootUp: ViewModifier {
    /// True the first time only.
    var first: () -> Bool
    @State private var away = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content
            .offset(y: away && !reduceMotion ? 16 : 0)
            .onAppear {
                guard first() else { return }
                away = true
                Task { withAnimation(.snappy(duration: 0.25)) { away = false } }
            }
    }
}
