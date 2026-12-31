import SwiftUI

/// What the chat changed, as one card: green and red counts and small bars. From the server's own counts.
struct ChangedCard: View {
  @Environment(Desk.self) private var d
  let agent: String
  let files: [ChangedFile]
  @State private var all = false

  static func totals(_ files: [ChangedFile]) -> (added: Int, removed: Int) {
    (files.compactMap(\.added).reduce(0, +), files.compactMap(\.removed).reduce(0, +))
  }

  var body: some View {
    let total = Self.totals(files)
    let most = max(1, files.map { ($0.added ?? 0) + ($0.removed ?? 0) }.max() ?? 1)
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 8) {
        Text("\(files.count) file\(files.count == 1 ? "" : "s") changed")
        if total.added > 0 { Text("+\(total.added)").foregroundStyle(Color(red: 0.5, green: 0.76, blue: 0.54)) }
        if total.removed > 0 { Text("−\(total.removed)").foregroundStyle(Color(red: 0.87, green: 0.49, blue: 0.49)) }
        Spacer()
      }.monospacedDigit().padding(.horizontal, 16).frame(height: 44)
      Rectangle().fill(Theme.cardLine).frame(height: 1)
      VStack(alignment: .leading, spacing: 0) {
        ForEach(all ? files : Array(files.prefix(6))) { f in
          Button { d.browsing = nil; d.inspector = nil; d.sheetFile = SideFile(agent: agent, file: f) } label: {
            HStack(spacing: 2) {
              Text((f.path as NSString).lastPathComponent).lineLimit(1)
              Spacer(minLength: 12)
              bar(f.added ?? 0, most, Color(red: 0.5, green: 0.76, blue: 0.54))
              bar(f.removed ?? 0, most, Color(red: 0.87, green: 0.49, blue: 0.49))
            }.frame(height: 28).contentShape(Rectangle())
          }.help(f.path).accessibilityLabel("\(f.path), \(f.added ?? 0) added, \(f.removed ?? 0) removed")
        }
        if files.count > 6 { Button(all ? "Show less" : "\(files.count - 6) more") { all.toggle() }.foregroundStyle(Theme.dim).frame(height: 28) }
      }.padding(.horizontal, 16).padding(.vertical, 6)
    }.font(.system(size: Look.s(14))).overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Theme.cardLine))
  }

  @ViewBuilder private func bar(_ n: Int, _ most: Int, _ color: Color) -> some View {
    if n > 0 { Capsule().fill(color).frame(width: max(6, 56 * CGFloat(n) / CGFloat(most)), height: 4).accessibilityHidden(true) }
  }
}

/// Who it called for help, as one quiet line that opens to the list.
struct HelpersLine: View {
  let workers: [Agent]
  @State private var open = false
  static func words(_ workers: [Agent]) -> String {
    let n = { (count: Int) in "\(count) helper" + (count == 1 ? "" : "s") }
    let waiting = workers.filter { $0.state == .waiting || $0.state == .failed }.count
    if waiting > 0 { return n(waiting) + (waiting == 1 ? " needs you" : " need you") }
    let working = workers.filter { $0.state == .working }.count
    if working > 0 { return n(working) + (working == 1 ? " is working" : " are working") }
    return n(workers.count) + " finished"
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Button { open.toggle() } label: {
        Text(Self.words(workers) + (open ? " ⌄" : " ›")).font(.system(size: Look.s(14))).foregroundStyle(Theme.dim).frame(minHeight: 24).contentShape(Rectangle())
      }.accessibilityLabel(Self.words(workers)).accessibilityValue(open ? "Open" : "Closed")
      if open { Branches(workers: workers).font(.system(size: Look.s(14))) }
    }
  }
}
