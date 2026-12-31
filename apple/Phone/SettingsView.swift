import SwiftUI
import UserNotifications

struct SettingsView: View {
    var model = AppModel.shared
    @AppStorage("style") private var style = "clean"
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase
    @State private var changingAway = false
    @State private var confirmUnpair = false
    @State private var screen: ScreenRequest?
    @State private var permission = UNAuthorizationStatus.notDetermined
    @State private var error: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    LinkBanner()
                    Button("style: cli · switch to clean ›") {
                        dismiss()
                        style = "clean"
                    }
                    .buttonStyle(CrewButtonStyle())
                    away
                    Button {
                        screen = ScreenRequest(machine: model.state.machines.first { $0.connected }?.name ?? "Mac")
                    } label: {
                        Text("my Mac's screen ›").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(CrewButtonStyle())
                    connection
                    notifications
                    ErrorLine(text: error)
                    Button("unpair this iPhone") { confirmUnpair = true }
                        .buttonStyle(CrewButtonStyle(color: Theme.red))
                        .disabled(model.demo)
                }
                .font(Theme.mono(.callout))
                .padding()
            }
            .crewScreen()
            .navigationTitle("settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("done") { dismiss() } } }
            .confirmationDialog("Unpair from your Mac? You will need to scan the code again.",
                                isPresented: $confirmUnpair, titleVisibility: .visible) {
                Button("Unpair", role: .destructive) { model.unpair(); dismiss() }
            }
            .fullScreenCover(item: $screen) { ScreenView(machine: $0.machine, reason: $0.reason) }
            .task(id: scenePhase) {
                permission = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
            }
        }
    }

    private var away: some View {
        VStack(alignment: .leading, spacing: 8) {
            Toggle(isOn: Binding { model.state.away } set: { setAway($0) }) {
                Text(changingAway ? "away…" : "away")
            }
            .tint(Theme.orange)
            .disabled(changingAway || model.link != .live)
            .frame(minHeight: 44)
            Text(model.state.away
                 ? "ON: Claude asks here (iPhone and Watch) instead of on the Mac."
                 : "OFF: Claude asks on the Mac. Nothing to approve shows up here.")
                .font(Theme.mono(.footnote)).foregroundStyle(Theme.dim)
        }
        .crewBox()
    }

    private var connection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("✻ connection").foregroundStyle(Theme.orange)
            switch model.link {
            case .unpaired: Text("not paired").foregroundStyle(Theme.dim)
            case .connecting: Text("● connecting").foregroundStyle(Theme.yellow)
            case .live: Text("● live").foregroundStyle(Theme.green)
            case .offline(let why): Text("● offline: \(why)").foregroundStyle(Theme.red)
            }
            if let at = model.lastUpdate {
                Text("last updated \(at.formatted(date: .omitted, time: .standard))").foregroundStyle(Theme.dim)
            }
            ForEach(model.state.machines, id: \.name) { machine in
                Text("└ \(machine.name): \(machine.connected ? "connected" : "not connected")\(machine.note.map { " (\($0))" } ?? "")")
                    .foregroundStyle(machine.connected ? .white : Theme.dim)
            }
        }
        .crewBox()
    }

    private var notifications: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("✻ notifications").foregroundStyle(Theme.orange)
            switch permission {
            case .notDetermined:
                Button("turn on") {
                    Task {
                        await Notifications.enable()
                        permission = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
                    }
                }
                .buttonStyle(CrewButtonStyle())
            case .denied:
                Text("Off in iOS Settings.").foregroundStyle(Theme.dim)
                Button("open Settings") {
                    if let url = URL(string: UIApplication.openNotificationSettingsURLString) { openURL(url) }
                }
                .buttonStyle(CrewButtonStyle())
            default:
                Text("Allowed.").foregroundStyle(Theme.green)
            }
            Text("Alerts while Crew is closed need Apple push set up on your Mac's gateway. Until then, open Crew to see what's new.")
                .font(Theme.mono(.footnote)).foregroundStyle(Theme.dim)
        }
        .crewBox()
    }

    private func setAway(_ on: Bool) {
        changingAway = true
        error = nil
        Task {
            defer { changingAway = false }
            do { try await model.setAway(on) } catch { self.error = error.localizedDescription }
        }
    }
}
