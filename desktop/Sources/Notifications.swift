// A quiet note from the Mac when a chat finished or needs an answer, and the number on the Dock icon.
// macOS is asked for permission only when a switch is turned on here. No request text ever leaves the app.
import SwiftUI
@preconcurrency import UserNotifications

struct Notice: Equatable {
  enum Kind: Equatable { case finished, needs }
  var chat: String, title: String, kind: Kind

  /// Chats that need the owner now: a waiting request or a question of their own.
  static func waiting(_ agents: [Agent], _ approvals: [Approval]) -> Set<String> {
    var all = Set(agents.filter { $0.parentId == nil && $0.state == .waiting }.map(\.id))
    all.formUnion(approvals.map { $0.agentId ?? $0.id })
    return all
  }

  /// What is new between two reads, at most one per chat; needing an answer beats having finished.
  static func between(_ old: [Agent], _ oldApprovals: [Approval], _ new: [Agent], _ approvals: [Approval]) -> [Notice] {
    // The first read after a start is not news.
    guard !old.isEmpty else { return [] }
    let before = Dictionary(old.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
    let asked = waiting(old, oldApprovals), asking = waiting(new, approvals)
    return new.compactMap { a in
      guard a.parentId == nil, a.archived != true else { return nil }
      if asking.contains(a.id) { return asked.contains(a.id) ? nil : Notice(chat: a.id, title: a.title, kind: .needs) }
      let done = before[a.id]?.state == .working && a.state != .working
      return done ? Notice(chat: a.id, title: a.title, kind: .finished) : nil
    }
  }
}

@MainActor @Observable final class Notices: NSObject {
  private(set) var finished = false
  private(set) var needs = false
  var sound = false { didSet { store?.set(sound, forKey: "noticeSound") } }
  /// macOS said no: shown under the switches.
  private(set) var refused = false
  @ObservationIgnored private var store: UserDefaults?
  @ObservationIgnored private weak var desk: Desk?
  @ObservationIgnored private var approvals = [Approval]()

  /// Only a real app bundle may talk to the notification centre; tests and demos never do.
  private var center: UNUserNotificationCenter? {
    store != nil && Bundle.main.bundleURL.pathExtension == "app" ? .current() : nil
  }

  func start(_ desk: Desk) {
    self.desk = desk
    store = desk.demo ? nil : desk.store
    guard let store else { return }
    finished = store.bool(forKey: "noticeFinished")
    needs = store.bool(forKey: "noticeNeeds")
    sound = store.bool(forKey: "noticeSound")
    // Listening for clicks asks for nothing.
    center?.delegate = self
  }

  func turn(_ kind: Notice.Kind, on: Bool) {
    guard on else { return set(kind, false) }
    guard let center else { return set(kind, true) }
    Task {
      let allowed = (try? await center.requestAuthorization(options: [.alert, .sound])) == true
      refused = !allowed
      set(kind, allowed)
    }
  }

  private func set(_ kind: Notice.Kind, _ on: Bool) {
    if kind == .finished { finished = on; store?.set(on, forKey: "noticeFinished") }
    else { needs = on; store?.set(on, forKey: "noticeNeeds") }
  }

  /// Called with every new read, before it replaces the old one.
  func read(_ old: [Agent], _ new: [Agent], _ asked: [Approval], open: String?) {
    let news = Notice.between(old, approvals, new, asked)
    approvals = asked
    guard let center else { return }
    let count = Notice.waiting(new, asked).count
    NSApp?.dockTile.badgeLabel = count == 0 ? nil : String(count)
    let front = NSApp?.isActive == true
    if front, let open { center.removeDeliveredNotifications(withIdentifiers: ["crew.chat." + open]) }
    for notice in news where (notice.kind == .finished ? finished : needs) && !(front && open == notice.chat) {
      let content = UNMutableNotificationContent()
      content.title = notice.title
      content.body = notice.kind == .finished ? "Finished" : "Needs your answer"
      content.sound = sound ? .default : nil
      content.userInfo = ["chat": notice.chat]
      // The same name again replaces the chat's earlier note.
      center.add(UNNotificationRequest(identifier: "crew.chat." + notice.chat, content: content, trigger: nil))
    }
  }

  func opened(_ chat: String) {
    guard let desk else { return }
    desk.settings = nil
    desk.panel = nil
    desk.open(chat)
    NSApp.activate()
    NSApp.windows.first { $0.canBecomeMain }?.makeKeyAndOrderFront(nil)
  }
}

extension Notices: UNUserNotificationCenterDelegate {
  nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
    [.banner, .sound]
  }
  nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
    guard let chat = response.notification.request.content.userInfo["chat"] as? String else { return }
    await opened(chat)
  }
}

struct NotificationsPage: View {
  @Environment(Desk.self) private var d
  var body: some View {
    let notices = d.notices
    VStack(alignment: .leading, spacing: 18) {
      Text("Notifications").font(.ui(size: 22, weight: .semibold)).accessibilityAddTraits(.isHeader)
      Toggle("When a chat finishes", isOn: Binding { notices.finished } set: { notices.turn(.finished, on: $0) })
      Toggle("When a chat needs me", isOn: Binding { notices.needs } set: { notices.turn(.needs, on: $0) })
      Toggle("Sound", isOn: Binding { notices.sound } set: { notices.sound = $0 }).disabled(!notices.finished && !notices.needs)
      if notices.refused {
        Text("Allow notifications for Crew in System Settings, then switch this on again.").foregroundStyle(Theme.orange)
          .fixedSize(horizontal: false, vertical: true)
      }
    }.toggleStyle(.switch).tint(Theme.dim)
  }
}
