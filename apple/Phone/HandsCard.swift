import SwiftUI

/// What "open my Mac" asks for.
struct ScreenRequest: Identifiable {
    let id = UUID()
    var machine: String
    var reason: String?
}

/// An agent needs the person to do something. Its words are quoted as its own; its link is never opened.
struct HandsCard: View {
    var hands: Hands
    var model = AppModel.shared
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        let agent = model.agent(hands.agentId)
        let lead = agent.flatMap { Teams.boss(of: $0, in: model.state) } ?? agent
        let tool = lead?.tool ?? "an agent"
        let who = hands.worker.map { "\($0), for \(tool)" } ?? tool
        VStack(alignment: .leading, spacing: 8) {
            Text("! needs your hands").foregroundStyle(Theme.yellow)
                .accessibilityAddTraits(.isHeader)
            Text("\(who) · \(hands.project) says:").foregroundStyle(lead?.kind.color ?? Theme.dim)
            HStack(spacing: 8) {
                Rectangle().fill(Theme.dim).frame(width: 2)
                Text("“\(hands.reason)”").foregroundStyle(.white).fixedSize(horizontal: false, vertical: true)
            }
            .fixedSize(horizontal: false, vertical: true)
            if let app = hands.app { Text("└ app: \(app)").foregroundStyle(Theme.dim) }
            if let host = hands.url.flatMap(AgentLink.host) { Text("└ it mentions: \(host)").foregroundStyle(Theme.dim) }
            Button {
                model.screenRequest = ScreenRequest(
                    machine: agent?.machine ?? model.state.machines.first { $0.connected }?.name ?? "Mac",
                    reason: hands.reason)
            } label: {
                Text("open my Mac").frame(maxWidth: .infinity)
            }
            .buttonStyle(CrewButtonStyle(filled: true))
            ButtonRow {
                Button { finish(done: true) } label: { Text("done").frame(maxWidth: .infinity) }
                    .buttonStyle(CrewButtonStyle(color: .white))
                Button { finish(done: false) } label: { Text("skip").frame(maxWidth: .infinity) }
                    .buttonStyle(CrewButtonStyle(color: Theme.dim))
            }
            .disabled(busy || model.link != .live)
            if busy { Text("✻ telling your Mac…").foregroundStyle(Theme.yellow) }
            ErrorLine(text: error)
        }
        .font(Theme.mono(.callout))
        .crewBox(Theme.yellow)
    }

    private func finish(done: Bool) {
        busy = true
        error = nil
        Task {
            defer { busy = false }
            // The card goes away only when the gateway has confirmed.
            do { try await model.finishHands(hands, done: done) } catch { self.error = error.localizedDescription }
        }
    }
}

/// Links from agents: only web addresses, and always with the real host shown.
enum AgentLink {
    static func web(_ string: String) -> URL? {
        guard let url = URL(string: string), let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
              host(string) != nil else { return nil }
        return url
    }

    /// Punycode, so a look-alike address cannot pass for the real one.
    static func host(_ string: String) -> String? {
        guard let host = URLComponents(string: string)?.encodedHost, !host.isEmpty else { return nil }
        return host.lowercased()
    }
}
