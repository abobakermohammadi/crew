import SwiftUI

/// One machine: its bars, what is stuck, the hungriest apps, and closing them.
/// Every close asks first; force is a second, separate step.
struct CleanHealthSheet: View {
    var name: String
    var model = AppModel.shared
    var clean = CleanModel.shared
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var type
    @State private var asking: Target?
    @State private var busy: String?
    /// Asked to close and still there: only these can be forced.
    @State private var stayed: Set<String> = []
    @State private var error: String?
    @State private var screen = false

    private struct Target { var id: String; var name: String; var agent: Bool; var force: Bool }
    private var machine: MachineHealth? { clean.health?.machines.first { $0.name == name } }
    private var offline: Bool { model.state.machines.first { $0.name == name }?.connected == false }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Text(name).font(Clean.title(.title3)).accessibilityAddTraits(.isHeader)
                if let machine {
                    if let heat = machine.heat {
                        ZStack {
                            LivingDial(share: heat / 100, ticks: 56)
                            VStack(spacing: 2) {
                                Text("\(Int(heat.rounded()))°").font(Dial.number(56)).monospacedDigit()
                                Text(heat >= 85 ? "hot" : heat >= 70 ? "warm" : "cool").font(Dial.text(.subheadline))
                                    .foregroundStyle(heat >= 85 ? Dial.red : Clean.dim)
                            }
                        }
                        .frame(width: 210, height: 210)
                        .frame(maxWidth: .infinity)
                        .accessibilityElement(children: .combine)
                    }
                    if machine.platform == "windows" {
                        Button("Open screen") { screen = true }.buttonStyle(CleanButtonStyle(primary: true))
                    }
                    VStack(spacing: 14) {
                        MachineBars(machine: machine)
                        if let swap = machine.swapUsed { MeterBar(name: "Swap", value: Clean.bytes(swap), fraction: nil) }
                        if let battery = machine.battery {
                            MeterBar(name: machine.charging == true ? "Battery, charging" : "Battery",
                                     value: "\(Int(battery.rounded()))%", fraction: nil)
                        }
                    }
                    if let stuck = machine.stuck, !stuck.isEmpty {
                        VStack(spacing: 8) {
                            CleanHeading(text: "Stuck")
                            ForEach(stuck) { item in
                                row(item.id, item.name, detail: [item.minutes.map(duration), item.cpu.map { "\(Int($0.rounded()))% CPU" }]
                                    .compactMap(\.self).joined(separator: ", "), agent: false)
                            }
                        }
                    }
                    if let apps = machine.apps, !apps.isEmpty {
                        VStack(spacing: 8) {
                            CleanHeading(text: "Hungriest apps")
                            ForEach(apps) { app in
                                row(app.id, app.name, detail: [app.mem.map(Clean.bytes), app.cpu.map { "\(Int($0.rounded()))% CPU" }]
                                    .compactMap(\.self).joined(separator: ", "), agent: app.agent == true)
                            }
                        }
                    }
                } else {
                    Text(offline ? "This machine is offline." : clean.healthError ?? "Your Mac doesn't report on this machine yet.")
                        .foregroundStyle(Clean.dim)
                    Button("Try again") { Task { await clean.refreshHealth() } }.buttonStyle(CleanButtonStyle())
                }
                CleanError(text: error)
                PCCodeLine()
            }
            .padding(22)
        }
        .presentationDetents([.large])
        .fullScreenCover(isPresented: $screen) { CleanPC(machine: name) }
        .presentationDragIndicator(.visible)
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            while !Task.isCancelled {
                await clean.refreshHealth()
                try? await Task.sleep(for: .seconds(5))
            }
        }
        .alert("\(asking?.force == true ? "Force quit" : "Close") \(asking?.name ?? "")?",
               isPresented: Binding { asking != nil } set: { if !$0 { asking = nil } }, presenting: asking) { target in
            Button("Go back", role: .cancel) {}
            Button(target.force ? "Force quit" : "Close", role: .destructive) { close(target) }
        } message: { target in
            Text(target.agent ? "This is a coding agent or a terminal. Whatever it is working on stops, and unsaved work may be lost."
                 : target.force ? "It did not close when asked. Unsaved work in it is lost."
                 : "Unsaved work in it may be lost.")
        }
    }

    private func duration(_ minutes: Double) -> String {
        minutes >= 90 ? "\(Int((minutes / 60).rounded())) hours" : "\(Int(minutes)) min"
    }

    private func row(_ id: String, _ name: String, detail: String, agent: Bool) -> some View {
        let layout = type.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(spacing: 10))
        return layout {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(name).font(Dial.text(.callout)).lineLimit(type.isAccessibilitySize ? nil : 2)
                    if agent { Text("agent").font(Dial.text(.caption2).weight(.semibold)).foregroundStyle(Dial.ink) }
                }
                Text(detail).font(Dial.text(.footnote)).foregroundStyle(Clean.dim).monospacedDigit()
            }
            if !type.isAccessibilitySize { Spacer(minLength: 4) }
            if busy == id {
                ProgressView()
            } else {
                Button(stayed.contains(id) ? "Force quit" : "Close") {
                    asking = Target(id: id, name: name, agent: agent, force: stayed.contains(id))
                }
                .buttonStyle(CleanButtonStyle(tint: stayed.contains(id) ? Dial.red : Dial.ink))
                .disabled(busy != nil || (model.link != .live))
            }
        }
        .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
    }

    private func close(_ target: Target) {
        busy = target.id
        error = nil
        Task {
            defer { busy = nil }
            do {
                let result = try await model.close(machine: name, id: target.id, force: target.force)
                if result.closed == false { stayed.insert(target.id) } else { stayed.remove(target.id) }
                await clean.refreshHealth()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
