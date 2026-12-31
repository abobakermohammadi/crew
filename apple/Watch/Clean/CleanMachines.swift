import SwiftUI
import WatchKit

extension MachineHealth {
    @MainActor func offline(in store: CrewStore) -> Bool {
        store.link != .live || store.state.machines.contains { $0.name == name && !$0.connected }
    }

    var heatLabel: String { heat.map { "\(Int($0))°C" } ?? thermal ?? "heat –" }
    var heatTint: Color {
        let hot = ["critical", "serious"].contains(thermal?.lowercased() ?? "") || (heat ?? 0) >= 85
        return hot ? Clean.red : Clean.cream
    }

    private func fraction(_ used: Double?, _ total: Double?) -> Double? {
        guard let used, let total, total > 0 else { return nil }
        return used / total
    }
    var memory: Double? { fraction(memUsed, memTotal) }
    var disk: Double? { fraction(diskFree, diskTotal).map { 1 - $0 } }
    var cpuLabel: String { cpu.map { "\(Int($0.rounded()))%" } ?? "–" }
    var memoryLabel: String { memory.map { "\(Int(($0 * 100).rounded()))%" } ?? "–" }
}

struct CleanMachines: View {
    private struct Target: Hashable {
        var machine: String
        var id: String
        var name: String
        var agent: Bool
    }

    private struct Request {
        var target: Target
        var force: Bool
        var generation: Int
        var opened = ContinuousClock.now

        var warning: String {
            let risk = force ? "Force quit? Unsaved work is lost. Tap again."
                : "Unsaved work may be lost. Tap again to close."
            guard target.agent else { return risk }
            return "This coding tool may lose work. " + (force ? risk : "Tap again to close.")
        }
    }

    private var store = CrewStore.shared
    @Environment(\.scenePhase) private var phase
    @Environment(\.isLuminanceReduced) private var dimmed
    @State private var health: Health?
    @State private var limits: [ToolLimit]?
    @State private var failure: String?
    @State private var limitsFailure: String?
    @State private var generation = 0
    @State private var request: Request?
    @State private var stubborn: Set<Target> = []
    @State private var closing = false
    @State private var refresh = 0

    private var active: Bool { phase == .active && !dimmed }

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 8) {
                if store.link != .live { StaleLine() }
                SectionTitle("AI limits")
                if let limits, !limits.isEmpty {
                    CleanLimits(tools: limits)
                } else {
                    Text(limitsFailure ?? (limits == nil ? "Loading…" : "not known")).foregroundStyle(WatchDetail())
                }
                SectionTitle("Machines")
                if let failure { Text(failure).foregroundStyle(Clean.red) }
                if health == nil && failure == nil { Text("Loading…").foregroundStyle(WatchDetail()) }
                if let health {
                    if health.machines.isEmpty { Text("No readings yet.").foregroundStyle(WatchDetail()) }
                    ForEach(health.machines) { machineCard($0) }
                }
                ForEach(store.state.machines.filter { host in
                    !host.connected && health?.machines.contains(where: { $0.name == host.name }) != true
                }, id: \.name) { host in
                    Text("\(host.name) · offline").hairRow()
                }
                Button("Refresh") { refresh += 1 }.buttonStyle(.block).disabled(closing)
            }
            .font(Face.font(.footnote))
        }
        .navigationTitle("Machines")
        .task(id: refresh) { await load() }
        .onDisappear { disarm() }
        .onChange(of: active) { if !active { disarm() } else { refresh += 1 } }
        .onChange(of: store.state.machines) { disarm() }
        .onChange(of: store.link) { disarm() }
        .confirmationDialog(request.map { "\($0.target.name) · \($0.target.machine)" } ?? "Close",
                            isPresented: Binding(get: { request != nil }, set: { if !$0 { request = nil } }),
                            titleVisibility: .visible, presenting: request) { choice in
            Button(choice.force ? "Force quit" : "Close", role: .destructive) { confirm(choice) }
            Button("Cancel", role: .cancel) {}
        } message: { choice in Text(choice.warning) }
    }

    private func machineCard(_ machine: MachineHealth) -> some View {
        let offline = machine.offline(in: store)
        let largest = machine.apps?.compactMap(\.mem).max()
        return VStack(alignment: .leading, spacing: 7) {
            Label(machine.name, systemImage: machine.platform == "windows" ? "pc" : "laptopcomputer")
                .font(Face.font(.headline, .semibold))
            if offline {
                Text("offline").foregroundStyle(WatchDetail())
                if let at = machine.at, at > 0 {
                    Text("Last seen \(Date(timeIntervalSince1970: at / 1000).formatted(date: .abbreviated, time: .shortened))")
                }
            }
            Text(machine.heatLabel).foregroundStyle(machine.heatTint)
            if let thermal = machine.thermal, machine.heat != nil {
                Text(thermal).foregroundStyle(machine.heatTint)
            }
            meter("cpu", machine.cpu.map { $0 / 100 }, offline: offline)
            meter("ram", machine.memory, offline: offline)
            meter("disk", machine.disk, offline: offline)
            if let battery = machine.battery {
                meter("batt", battery / 100, offline: offline, battery: true)
            }
            if !offline {
                ForEach(Array((machine.stuck ?? []).prefix(3))) { stuck in
                    let agent = machine.apps?.contains { $0.id == stuck.id && $0.agent == true } == true
                    closeRow(Target(machine: machine.name, id: stuck.id, name: stuck.name, agent: agent),
                             detail: "stuck " + (stuck.minutes.map { $0 < 90 ? "\(Int($0)) min" : "\(Int($0 / 60)) h" } ?? ""),
                             stuck: true)
                }
                ForEach(Array((machine.apps ?? []).prefix(4))) { app in
                    let share = largest.flatMap { max in max > 0 ? app.mem.map { $0 / max } : nil }
                    closeRow(Target(machine: machine.name, id: app.id, name: app.name, agent: app.agent == true),
                             detail: app.mem.map { ByteCountFormatter.string(fromByteCount: Int64($0), countStyle: .memory) } ?? "",
                             share: share)
                }
            }
        }
        .font(Face.font(.caption2))
        .monospacedDigit()
        .hairRow()
    }

    private func meter(_ label: String, _ value: Double?, offline: Bool, battery: Bool = false) -> some View {
        let color = battery ? ((value ?? 1) <= 0.15 ? Clean.red : Clean.cream) : Clean.tint(value ?? 0)
        return HStack(spacing: 6) {
            Text(label).foregroundStyle(WatchDetail())
            bar(value, tint: color).opacity(offline ? 0.5 : 1)
            Text(value.map { "\(Int(($0 * 100).rounded()))%" } ?? "–").foregroundStyle(color)
        }
        .accessibilityElement(children: .combine)
    }

    private func bar(_ value: Double?, tint: Color) -> some View {
        GeometryReader { geo in
            Capsule().fill(Clean.cream.opacity(0.18))
            Capsule().fill(tint).frame(width: geo.size.width * min(1, max(value ?? 0, 0)))
        }
        .frame(height: 3)
        .accessibilityHidden(true)
    }

    private func closeRow(_ target: Target, detail: String, stuck: Bool = false, share: Double? = nil) -> some View {
        let force = stubborn.contains(target)
        return Button {
            request = Request(target: target, force: force, generation: generation)
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                Hairline()
                Text(target.name).font(Face.font(.footnote, .semibold))
                if !detail.isEmpty { Text(detail).foregroundStyle(stuck ? Clean.red : Clean.dim) }
                if let share { bar(share, tint: Clean.cream) }
                Text(force ? "Still open. Tap to force quit." : "Close")
                    .font(Face.font(.footnote, .semibold)).foregroundStyle(force ? Clean.red : Clean.cream)
                    .padding(.horizontal, 12).padding(.vertical, 3)
                    .background(Clean.card, in: Capsule())
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .buttonStyle(.press)
        .disabled(closing)
        .accessibilityLabel("\(target.machine), \(target.name), \(detail), \(force ? "Force quit" : "Close")")
        .accessibilityHint("Asks to close it")
    }

    private func disarm() {
        generation += 1
        request = nil
        stubborn.removeAll()
    }

    private func confirm(_ choice: Request) {
        let target = choice.target
        guard active, !closing, choice.generation == generation, choice.opened.duration(to: .now) < .seconds(5),
              let host = health?.machines.first(where: { $0.name == target.machine }),
              !host.offline(in: store), choice.force == stubborn.contains(target) else {
            failure = "Confirmation expired. Tap again to close."
            return
        }
        closing = true
        failure = nil
        Task {
            defer { closing = false }
            do {
                let result = try await CleanData.close(machine: target.machine, id: target.id, force: choice.force)
                guard result.ok != false else { throw CrewError(message: "Couldn’t close \(target.name).") }
                if result.closed == false {
                    if active && choice.generation == generation && !host.offline(in: store) { stubborn.insert(target) }
                } else {
                    WKInterfaceDevice.current().play(.success)
                    refresh += 1
                }
            } catch {
                failure = error.localizedDescription
                WKInterfaceDevice.current().play(.failure)
            }
        }
    }

    private func load() async {
        disarm()
        health = nil
        limits = nil
        failure = nil
        limitsFailure = nil
        guard active else { return }
        async let usage = CleanData.limits()
        do {
            let snapshot = try await CleanData.health()
            if !Task.isCancelled { health = snapshot }
        } catch {
            if !Task.isCancelled { failure = error.localizedDescription }
        }
        do {
            let tools = try await usage
            if !Task.isCancelled { limits = tools }
        } catch {
            if !Task.isCancelled { limits = []; limitsFailure = error.localizedDescription }
        }
    }
}
