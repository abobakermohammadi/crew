import SwiftUI

/// Who a session called for help: one quiet line each, hanging from the chat on a thin branch.
struct Branches: View {
    var workers: [Agent]
    var open: (String) -> Void
    @Environment(\.dynamicTypeSize) private var type
    @State private var all = false
    /// Busy ones first when the list appeared, then held: a row never moves because it finished.
    @State private var order: [String] = []
    @Environment(\.accessibilityReduceMotion) private var still

    private static func busy(_ a: Agent) -> Bool { [.working, .waiting, .failed].contains(a.state) }
    private var busyFirst: [Agent] { workers.filter(Self.busy) + workers.filter { !Self.busy($0) } }
    private var sorted: [Agent] {
        if order.isEmpty { return busyFirst }
        let at = Dictionary(order.enumerated().map { ($0.element, $0.offset) }, uniquingKeysWith: { a, _ in a })
        return workers.enumerated().sorted { (at[$0.element.id] ?? order.count + $0.offset) < (at[$1.element.id] ?? order.count + $1.offset) }.map(\.element)
    }
    /// The first five, and anyone further down who is still at it or needs you.
    private var shown: [Agent] {
        all ? sorted : sorted.enumerated().filter { $0.offset < 5 || Self.busy($0.element) }.map(\.element)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(shown) { w in
                Button { open(w.id) } label: {
                    HStack(spacing: 12) {
                        Path { p in
                            p.move(to: .init(x: 1, y: 0))
                            p.addQuadCurve(to: .init(x: 16, y: 12), control: .init(x: 1, y: 12))
                        }
                        .stroke(Dial.ink.opacity(0.28), style: .init(lineWidth: 1.3, lineCap: .round))
                        .frame(width: 16, height: 22)
                        Text(w.title).lineLimit(type.isAccessibilitySize ? nil : 1).foregroundStyle(Clean.dim)
                        mark(w.state)
                            .frame(width: 26)
                            .animation(still ? nil : Clean.ink, value: w.state)
                        Spacer(minLength: 0)
                    }
                    .font(Dial.text(.subheadline))
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
                .accessibilityElement(children: .ignore)
                .accessibilityAddTraits(.isButton)
                .accessibilityLabel("\(w.title), \(w.state.label)")
            }
            if all || workers.count > shown.count {
                Button { all.toggle() } label: {
                    Text(all ? "Show less" : "\(workers.count - shown.count) more")
                        .font(Dial.text(.subheadline)).foregroundStyle(Clean.dim).cleanTarget()
                }
                .buttonStyle(PressStyle())
                .padding(.leading, 28)
            }
        }
        .onChange(of: workers.map(\.id), initial: true) {
            if order.isEmpty { order = busyFirst.map(\.id) }
            else { order += workers.map(\.id).filter { !order.contains($0) } }
        }
    }

    @ViewBuilder private func mark(_ state: AgentState) -> some View {
        switch state {
        case .working: Dots()
        case .waiting: Circle().fill(Dial.ink).frame(width: 7, height: 7)
        case .failed: Image(systemName: "exclamationmark").foregroundStyle(Dial.red)
        case .done: Image(systemName: "checkmark").font(.system(size: 12, weight: .semibold)).foregroundStyle(Dial.ink).transition(.opacity)
        case .idle: EmptyView()
        }
    }
}

/// Four small dots that fill one after the other.
struct Dots: View {
    var body: some View { WorkingMark(style: .dots) }
}
