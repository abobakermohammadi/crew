import AppKit

/// When to start this Mac's server again. Pure, so it can be tried with any clock.
struct KeeperRule {
  /// The wait after a start that did not help: longer each time.
  static let waits: [TimeInterval] = [30, 60, 120, 300]
  private(set) var misses = 0
  private(set) var starts = 0
  private var notBefore = Date.distantPast

  /// One look. True: start the server now.
  mutating func looked(up: Bool, now: Date) -> Bool {
    if up {
      self = KeeperRule()
      return false
    }
    misses += 1
    // Two misses in a row, and never while the last start still has its time.
    guard misses >= 2, now >= notBefore else { return false }
    notBefore = now.addingTimeInterval(Self.waits[min(starts, Self.waits.count - 1)])
    starts += 1
    return true
  }
  /// The process was gone again within seconds: that counts at once. True: try the next one now.
  mutating func died(now: Date) -> Bool {
    misses = 2
    // Each copy gets its two tries without waiting; after that the waits hold.
    guard starts < 6 else { return false }
    notBefore = now
    return looked(up: false, now: now)
  }
  /// Which copy the last start should use: the newest twice, then the one before it, then the repository.
  var copy: Int { min(max(0, starts - 1) / 2, 2) }
  /// After sleep the old waits say nothing any more.
  mutating func woke() { self = KeeperRule() }
}

/// Keeps Crew's server up on this Mac, so the phone and watch are never cut off. It has nothing to do
/// with a window: it goes on while Crew is hidden or the screen is locked. One connect every 30 s.
final class Keeper: @unchecked Sendable {
  static let shared = Keeper()
  private let queue = DispatchQueue(label: "crew.keeper", qos: .utility)
  private var rule = KeeperRule()
  private var timer: DispatchSourceTimer?
  private var activity: NSObjectProtocol?
  private var port: UInt16 = 3300

  func start() {
    guard LocalCrew.available, timer == nil else { return }
    // Not napped, and the Mac may still sleep.
    activity = ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep, reason: "Keeping Crew's server up")
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now() + 30, repeating: 30, leeway: .seconds(2))
    timer.setEventHandler { [weak self] in self?.look() }
    timer.resume()
    self.timer = timer
    NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: nil) { [weak self] _ in
      guard let self else { return }
      queue.async { self.rule.woke() }
      // Two looks right away, so a server that did not survive the sleep is back within seconds.
      for seconds in [3, 8] { queue.asyncAfter(deadline: .now() + .seconds(seconds)) { self.look() } }
    }
    // Right after the app starts, not only half a minute later.
    for seconds in [2, 6, 15] { queue.asyncAfter(deadline: .now() + .seconds(seconds)) { [weak self] in self?.look() } }
    Task.detached { [weak self] in
      if let found = (try? await LocalCrew.pairing())?.urls.first?.port { self?.queue.async { self?.port = UInt16(found) } }
    }
  }

  private func look() {
    if rule.looked(up: Self.listening(port), now: .now) { launch() }
  }
  private func launch() {
    guard let started = try? LocalCrew.start(copy: rule.copy) else { return }
    queue.asyncAfter(deadline: .now() + 3) { [weak self] in
      guard let self, !started.isRunning else { return }
      // Another server holding the port also ends it: then all is well.
      if Self.listening(port) { _ = rule.looked(up: true, now: .now) }
      else if rule.died(now: .now) { launch() }
    }
  }

  /// A connect to this Mac, nothing sent and nothing read.
  static func listening(_ port: UInt16) -> Bool {
    let socket = Darwin.socket(AF_INET, SOCK_STREAM, 0)
    guard socket >= 0 else { return true }
    defer { close(socket) }
    var address = sockaddr_in()
    address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    address.sin_family = sa_family_t(AF_INET)
    address.sin_port = port.bigEndian
    address.sin_addr.s_addr = inet_addr("127.0.0.1")
    return withUnsafePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(socket, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) == 0 }
    }
  }
}
