import Foundation

enum HealthDevice: String, CaseIterable {
  case mac = "MacBook", windows = "Windows PC"
}

extension MachineHealth {
  var device: HealthDevice {
    ["windows", "win32"].contains(platform?.lowercased() ?? "") ? .windows : .mac
  }
  var hot: Bool { (heat ?? 0) >= 85 || ["serious", "critical"].contains(thermal?.lowercased() ?? "") }
  var memoryPercent: Double? { Self.percent(memUsed, memTotal) }
  var storagePercent: Double? { Self.percent(diskFree, diskTotal).map { 100 - $0 } }
  var lowSpace: Bool { (storagePercent ?? 0) >= 95 }
  private static func percent(_ part: Double?, _ total: Double?) -> Double? {
    guard let part, let total, total > 0, part >= 0, part <= total else { return nil }
    return 100 * part / total
  }
  var summary: MachineHealth {
    var copy = self
    copy.apps = nil
    copy.stuck = nil
    return copy
  }
  func containsProcess(_ id: String) -> Bool {
    apps?.contains { $0.id == id } == true || stuck?.contains { $0.id == id } == true
  }
  func isAgent(_ id: String) -> Bool { apps?.contains { $0.id == id && $0.agent == true } == true }
  static func size(_ bytes: Double) -> String {
    ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .memory)
  }
}

extension StuckProcess {
  var sentence: String {
    guard let minutes else { return name + " is stuck" }
    let hours = minutes >= 60
    let n = Int(hours ? minutes / 60 : minutes)
    return "\(name) has been stuck for \(n) " + (hours ? "hour" : "minute") + (n == 1 ? "" : "s")
  }
}

extension ToolLimit {
  var otherWindows: [LimitWindow] {
    windows.filter { !["5h", "week"].contains($0.name) }
  }
}

/// Only records a completion observed since launch. Opening by any route clears it.
struct FinishedChats {
  private(set) var ids = Set<String>()
  mutating func update(from previous: [Agent], to next: [Agent], open: String?) {
    let working = Set(previous.filter { $0.state == .working }.map(\.id))
    ids.formIntersection(next.filter { $0.state == .idle || $0.state == .done }.map(\.id))
    for a in next where working.contains(a.id) && (a.state == .idle || a.state == .done) && a.id != open {
      ids.insert(a.id)
    }
  }
  mutating func read(_ id: String) { ids.remove(id) }
}
