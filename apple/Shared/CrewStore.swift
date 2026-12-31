import Foundation
import Network
import Observation
import WidgetKit

@MainActor @Observable final class CrewStore {
    static let shared = CrewStore()
    enum Link: Equatable { case unpaired, connecting, live, offline(String) }

    private(set) var state: CrewState
    private(set) var link: Link
    private(set) var lastUpdate: Date?
    private(set) var client: GatewayClient?
    /// Goes up with every fresh start of the loop, so a chat on screen starts its long poll anew too.
    private(set) var kick = 0

    @ObservationIgnored private var loop: Task<Void, Never>?
    @ObservationIgnored private var running = false
    #if os(iOS)
    // watchOS doesn't report the network to apps; there, raising the wrist starts over anyway.
    @ObservationIgnored private let network = NWPathMonitor()
    @ObservationIgnored private var lastNetwork: [String]?
    #endif

    private init() {
        let snapshot = SnapshotStore.load() ?? .empty
        let pairing = PairingStore.load()
        state = snapshot
        client = pairing.map(GatewayClient.init(pairing:))
        link = pairing == nil && !PairingStore.locked ? .unpaired : .connecting
        lastUpdate = snapshot.at > 0 ? Date(timeIntervalSince1970: Double(snapshot.at) / 1000) : nil
        #if os(iOS)
        network.pathUpdateHandler = { [weak self] path in
            let now = path.status == .satisfied ? path.availableInterfaces.map(\.name) : []
            Task { @MainActor in self?.networkChanged(now) }
        }
        network.start(queue: .main)
        #endif
    }

    #if os(iOS)
    /// Wi-Fi to mobile, VPN on, back online: look for the Mac again now, not after the old request gives up.
    private func networkChanged(_ now: [String]) {
        defer { lastNetwork = now }
        guard let lastNetwork, lastNetwork != now, !now.isEmpty, running else { return }
        restart()
    }
    #endif

    func pair(_ p: Pairing) async throws {
        let candidate = GatewayClient(pairing: p)
        let first = try await candidate.state(since: nil, wait: 0)
        try PairingStore.save(p)
        client = candidate
        state = .empty
        apply(first)
        if running { restart() }
    }

    /// A pairing handed over by the iPhone: keep it first, then connect. An unreachable Mac
    /// shows as offline with the reason, never as "unpaired".
    func adoptPairing(_ p: Pairing) throws {
        try PairingStore.save(p)
        client = GatewayClient(pairing: p)
        state = .empty
        lastUpdate = nil
        link = .connecting
        if running { restart() }
    }

    /// Saves an updated URL list only when the pinned certificate and token stay identical.
    func saveLearnedPairing(_ p: Pairing) throws {
        guard let current = client?.pairing,
              p.fp.lowercased() == current.fp.lowercased(),
              p.token == current.token,
              !p.urls.isEmpty,
              p.urls.allSatisfy({ $0.scheme?.lowercased() == "https" })
        else { throw CrewError(message: "Could not safely update the paired address.") }
        try PairingStore.save(p)
        client = GatewayClient(pairing: p)
        if running { restart() }
    }

    #if DEBUG
    /// Sample data for screenshots; nothing is connected or saved.
    func demo(_ sample: CrewState) {
        loop?.cancel()
        loop = nil
        running = false
        client = nil
        state = sample
        link = .live
        lastUpdate = Date()
    }
    #endif

    func unpair() {
        loop?.cancel()
        loop = nil
        PairingStore.clear()
        client = nil
        state = .empty
        link = .unpaired
        lastUpdate = nil
        SnapshotStore.save(.empty)
        WidgetCenter.shared.reloadAllTimelines()
    }

    func start() {
        running = true
        // Launched before the first unlock: read the pairing now.
        if client == nil, link == .connecting {
            if let pairing = PairingStore.load() { client = GatewayClient(pairing: pairing) }
            else if !PairingStore.locked { link = .unpaired }
        }
        // Also when the app comes to the front while the Mac is not answering: try now, not after the pause.
        if loop == nil || link != .live { restart() }
    }

    func stop() {
        running = false
        loop?.cancel()
        loop = nil
    }

    func refresh() async {
        guard let client else { return }
        do {
            let next = try await client.state(since: nil, wait: 0)
            if client.pairing == self.client?.pairing { apply(next) }
        } catch is CancellationError {
        } catch {
            if client.pairing == self.client?.pairing { link = .offline(error.localizedDescription) }
        }
    }

    func answer(_ a: Approval, allow: Bool, answers: [String: String]?) async throws {
        guard let client else { throw CrewError(message: "Not paired.") }
        try await client.answer(approval: a.id, allow: allow, answers: answers)
        // The gateway confirmed, so it is safe to drop it before the next poll.
        var next = state
        next.approvals.removeAll { $0.id == a.id }
        for i in next.agents.indices where next.agents[i].approvalId == a.id {
            next.agents[i].approvalId = nil
            if next.agents[i].state == .waiting { next.agents[i].state = .working }
        }
        // Not apply(): this is our own edit, not fresh word from the Mac.
        adopt(next)
        await refresh()
    }

    private func restart() {
        loop?.cancel()
        loop = nil
        guard let client else { return }
        client.recheckAddress()
        kick += 1
        // Anything older than one long poll is stale until the Mac says otherwise.
        if link == .live, lastUpdate.map({ $0.timeIntervalSinceNow < -40 }) ?? true { link = .connecting }
        loop = Task { [weak self] in
            var rev: String?
            var delay = 1.0
            while !Task.isCancelled {
                guard let self, let client = self.client else { return }
                let began = Date()
                do {
                    let next = try await client.state(since: rev, wait: 25)
                    if Task.isCancelled { return }
                    let unchanged = next.rev == rev
                    self.apply(next)
                    rev = next.rev
                    delay = 1
                    // Guard against a gateway that answers instantly without any change.
                    if unchanged, Date().timeIntervalSince(began) < 1 { try? await Task.sleep(for: .seconds(2)) }
                } catch {
                    if Task.isCancelled { return }
                    self.link = .offline(error.localizedDescription)
                    rev = nil
                    try? await Task.sleep(for: .seconds(delay))
                    delay = min(delay * 2, 8)
                }
            }
        }
    }

    private func apply(_ next: CrewState) {
        lastUpdate = Date()
        if link != .live { link = .live }
        adopt(next)
    }

    private func adopt(_ next: CrewState) {
        let old = state
        guard next != old else { return }
        state = next
        SnapshotStore.save(next)
        if (next.working, next.waiting, next.agents.isEmpty) != (old.working, old.waiting, old.agents.isEmpty) {
            WidgetCenter.shared.reloadAllTimelines()
        }
    }
}
