import Darwin
import SwiftUI

extension Cleaner {
  /// Asked at the moment of the move: Xcode's own build must not lose its folder.
  static func xcodeIsBuilding() -> Bool {
    var pids = [pid_t](repeating: 0, count: 4096)
    let count = proc_listallpids(&pids, Int32(pids.count * MemoryLayout<pid_t>.size))
    var path = [CChar](repeating: 0, count: 4096)
    return pids.prefix(max(0, Int(count))).contains { pid in
      proc_pidpath(pid, &path, UInt32(path.count)) > 0 && (String(cString: path) as NSString).lastPathComponent == "xcodebuild"
    }
  }
}

/// The notch app's clean-up, here: the same three folders, the same checks, to the Trash only.
struct CleanUpList: View {
  @Environment(Desk.self) private var d
  @State private var sizes = [CleanItem: UInt64]()
  @State private var picked: Set<CleanItem> = [.derivedData, .npm]
  @State private var measured = false
  @State private var armed = false
  @State private var busy = false
  @State private var word = ""

  private var chosen: [CleanItem] { CleanItem.allCases.filter { picked.contains($0) && sizes[$0] != nil } }
  private var total: UInt64 { chosen.reduce(0) { $0 + (sizes[$1] ?? 0) } }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(alignment: .firstTextBaseline, spacing: 10) {
        Text("Clean up").font(.ui(size: 14, weight: .semibold))
        Text("comes back by itself when needed").font(.ui(size: 12)).foregroundStyle(Theme.dim).lineLimit(1)
      }.padding(.bottom, 8)
      ForEach(CleanItem.allCases.filter { sizes[$0] != nil }) { item in
        Button {
          if picked.contains(item) { picked.remove(item) } else { picked.insert(item) }
          armed = false
        } label: {
          HStack(spacing: 10) {
            Image(systemName: picked.contains(item) ? "checkmark.square.fill" : "square").font(.ui(size: 15))
              .foregroundStyle(picked.contains(item) ? Theme.paper : Theme.dim)
            Text(item.title)
            Spacer()
            Text(MachineHealth.size(Double(sizes[item] ?? 0))).foregroundStyle(Theme.dim).monospacedDigit()
          }.frame(height: Look.s(38)).overlay(alignment: .top) { Divider() }.contentShape(Rectangle())
        }.disabled(busy).accessibilityAddTraits(picked.contains(item) ? .isSelected : [])
      }
      if !measured { quiet("Measuring…") }
      else if sizes.isEmpty { quiet("Nothing to clean up.") }
      else {
        HStack(spacing: 10) {
          Text(word.isEmpty ? "Empty the Trash afterwards to get the space back." : word)
            .font(.ui(size: 12)).foregroundStyle(Theme.dim).fixedSize(horizontal: false, vertical: true)
          Spacer(minLength: 0)
          // The first click only arms it.
          Button(armed ? "Sure?" : "Move \(MachineHealth.size(Double(total))) to the Trash") {
            if armed { move() } else { armed = true; word = "" }
          }.font(.ui(size: 12.5, weight: .semibold)).foregroundStyle(Theme.onPaper).padding(.horizontal, 14).frame(height: Look.s(30))
            .background(Theme.paper, in: Capsule()).disabled(chosen.isEmpty || busy).fixedSize()
            .task(id: armed) {
              guard armed else { return }
              try? await Task.sleep(for: .seconds(5))
              if !Task.isCancelled { armed = false }
            }
        }.padding(.top, 10).overlay(alignment: .top) { Divider() }
      }
    }
    // Measured when the page opens, never while it is closed.
    .task { await measure() }
  }

  private func quiet(_ text: String) -> some View {
    Text(text).font(.ui(size: 12.5)).foregroundStyle(Theme.dim).frame(height: Look.s(38)).overlay(alignment: .top) { Divider() }
  }

  private func measure() async {
    if d.demo {
      sizes = [.derivedData: 4_500_000_000, .npm: 1_180_000_000, .homebrew: 325_000_000]
      measured = true
      return
    }
    let task = Task.detached(priority: .utility) {
      var found = [CleanItem: UInt64]()
      for item in CleanItem.allCases { if let n = Cleaner().size(item), n > 0 { found[item] = n } }
      return found
    }
    let found = await withTaskCancellationHandler { await task.value } onCancel: { task.cancel() }
    guard !Task.isCancelled else { return }
    sizes = found
    measured = true
  }

  private func move() {
    armed = false
    guard !d.demo else { return }
    busy = true
    let items = chosen
    Task {
      let results = await Task.detached {
        items.map { ($0, Cleaner().clean($0, buildRunning: Cleaner.xcodeIsBuilding())) }
      }.value
      word = Self.words(results)
      await measure()
      busy = false
    }
  }

  static func words(_ results: [(CleanItem, CleanResult)]) -> String {
    if results.contains(where: { $0.1 == .busy }) { return "Xcode is building. Its leftovers stay until it is done." }
    if let failed = results.first(where: { if case .failed = $0.1 { true } else { false } }) { return "\(failed.0.title) could not be moved." }
    if results.contains(where: { $0.1 == .refused }) { return "A folder is a link, so it was left alone." }
    return "In the Trash. Empty it to get the space back."
  }
}
