import SwiftUI

struct AlfredPage: View {
    let active: Bool
    private var router = Router.shared
    private var store = CrewStore.shared
    @State private var failed = false

    var body: some View {
        let chief = store.state.agents.first(where: \.isChief)
        let feed = router.feed("chief")
        let message = feed.rows.last { $0.role == .agent && !$0.text.isEmpty }
        let ready = active && chief != nil && store.link == .live
        VStack(spacing: 6) {
            Button { router.path.append(.chat("chief")) } label: {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 8) {
                        AlfredFace(state: AlfredFace.state(chief, live: feed.live), size: 34)
                        Text("Alfred").font(Face.font(.headline, .semibold))
                    }
                    Text(verbatim: message?.text ?? (chief == nil ? "Away" : failed ? "Open chat to retry" :
                        feed.loaded ? "Nothing said yet" : "Loading…"))
                        .multilineTextAlignment(.leading).lineLimit(4).privacySensitive()
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .buttonStyle(.press).disabled(chief == nil)
            .accessibilityHint("Opens the whole chat")
            Spacer(minLength: 0)
            Button { router.path.append(.talk("chief")) } label: {
                Label("Talk", systemImage: "mic")
            }
            .buttonStyle(.blockProminent)
            .handGestureShortcut(.primaryAction, isEnabled: ready && chief?.canSend == true)
            .disabled(chief?.canSend != true)
            .accessibilityHint("Dictate a message and check it before sending")
        }
        .task(id: ready) {
            guard ready else { return }
            await followChat(feed, agent: "chief") { failed = $0 != nil }
        }
    }
}

struct MacPage: View {
    let health: Health?
    var problem: String? = nil
    var retry: () -> Void = {}
    @Environment(\.dynamicTypeSize) private var type

    var body: some View {
        let machines = health?.machines ?? []
        let mac = machines.first { $0.platform == "mac" } ?? machines.first
        Button { if problem != nil && health == nil { retry() } else { Router.shared.path.append(.machines) } } label: {
            if let problem, health == nil {
                VStack(spacing: 4) {
                    Text(problem).multilineTextAlignment(.center)
                    Text("Tap to try again").font(Face.font(.footnote)).foregroundStyle(WatchDetail())
                }
            } else if let mac, !mac.offline(in: CrewStore.shared) {
                VStack(spacing: 4) {
                    let degrees = mac.heat.map { "\(Int($0))°" } ?? "–"
                    if type >= .xxLarge {
                        Text(degrees).font(Face.font(.body, .medium)).monospacedDigit()
                        Text(status(mac)).font(Face.font(.footnote, .semibold)).foregroundStyle(mac.heatTint)
                    } else {
                        ZStack {
                            WatchDial(fraction: mac.heat.map { $0 / 100 }, tint: mac.heatTint)
                            VStack(spacing: 0) {
                                Text(degrees).font(.system(size: 32, weight: .light)).monospacedDigit()
                                Text(status(mac)).font(Face.font(.footnote, .semibold))
                                    .foregroundStyle(mac.heatTint)
                            }
                        }.frame(maxHeight: 148)
                    }
                    Text(mac.name).font(Face.font(.footnote, .semibold)).lineLimit(1)
                    Text(mac.diskFree.map { "\(Int($0 / 1_073_741_824)) GB free" } ?? "Storage unknown")
                        .font(Face.font(.footnote)).foregroundStyle(WatchDetail())
                }
                .accessibilityElement(children: .combine)
                .accessibilityHint("Temperature in degrees Celsius")
            } else {
                Label(mac == nil ? "Machines" : "Offline", systemImage: "laptopcomputer")
            }
        }
        .buttonStyle(.press)
        .accessibilityHint("Shows all machines, apps and limits")
    }

    private func status(_ mac: MachineHealth) -> String {
        if mac.stuck?.isEmpty == false { return "Stuck" }
        if let thermal = mac.thermal { return thermal.capitalized }
        guard let heat = mac.heat else { return "Unknown" }
        return heat >= 85 ? "Hot" : heat >= 65 ? "Warm" : "Cool"
    }
}
