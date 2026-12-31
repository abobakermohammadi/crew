import SwiftUI

/// One reading, kept while the app runs. Nothing is asked for it and nothing is made up before it.
struct HealthSample: Equatable { var at: Date; var heat: Double?; var cpu: Double?; var memory: Double? }

enum HealthWords {
  static let window: TimeInterval = 600
  static func keep(_ old: [HealthSample], _ new: HealthSample) -> [HealthSample] {
    old.filter { new.at.timeIntervalSince($0.at) <= window } + [new]
  }
  static func lowStorage(_ h: MachineHealth) -> Bool { h.lowSpace || (h.diskFree.map { $0 < 10e9 } ?? false) }
  static func fullMemory(_ h: MachineHealth) -> Bool { (h.memoryPercent ?? 0) >= 90 }
  static func heat(_ h: MachineHealth) -> String {
    if h.hot { return "hot" }
    guard let t = h.heat else { return h.thermal?.lowercased() ?? "no reading" }
    return t >= 70 ? "warm" : "cool"
  }
  static func busiest(_ h: MachineHealth) -> String? {
    h.apps?.filter { ($0.cpu ?? 0) >= 1 }.max { ($0.cpu ?? 0) < ($1.cpu ?? 0) }?.name
  }
  /// One plain sentence, and below it what stands out.
  static func headline(_ h: MachineHealth?, pc: Bool = false) -> (title: String, detail: String) {
    let it = pc ? "Your PC" : "Your Mac"
    guard let h else { return ("No reading yet", "") }
    let stuck = h.stuck?.count ?? 0, low = lowStorage(h), full = fullMemory(h)
    let title = h.hot ? it + " is hot" + (busiest(h).map { ": \($0) uses most" } ?? "")
      : stuck > 0 ? (stuck == 1 ? "A program on \(it.lowercased()) is stuck" : "\(stuck) programs are stuck")
      : it + " is fine"
    var parts = [String]()
    if !h.hot, h.heat != nil { parts.append(heat(h).capitalized) }
    parts.append(stuck == 0 ? "nothing stuck" : "\(stuck) stuck")
    if full { parts.append("memory is almost full") }
    if low { parts.append(parts.count == 1 || full ? "the storage is getting low" : "only the storage is getting low") }
    let detail = parts.joined(separator: ", ")
    return (title, detail.prefix(1).uppercased() + detail.dropFirst())
  }
  /// "1 h", "2 days": how long until a limit starts again.
  static func until(_ ms: Int?, now: Date = .now) -> String {
    guard let ms else { return "" }
    let minutes = max(0, Int((Double(ms) / 1000 - now.timeIntervalSince1970) / 60))
    if minutes >= 2880 { return "\((minutes + 720) / 1440) days" }
    if minutes >= 1440 { return "1 day" }
    return minutes >= 60 ? "\((minutes + 30) / 60) h" : "\(minutes) min"
  }
}

private let amber = Color(red: 0.88, green: 0.66, blue: 0.29)

/// How the machines are, on one page: what is wrong first, then numbers, apps, clean up and the AI limits.
struct HealthPage: View {
  @Environment(Desk.self) private var d
  @State private var closing: String?
  @State private var force = Set<String>()
  @State private var connect = false

  var body: some View {
    let knowsPC = d.liveHosts.contains { $0.device == .windows } || d.lastWindows != nil
    let device = knowsPC ? d.healthDevice : .mac
    let live = d.liveHosts.first { $0.device == device }
    let h = live ?? (device == .windows ? d.lastWindows : nil)
    let words = HealthWords.headline(h, pc: device == .windows)
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        HStack(alignment: .top) {
          VStack(alignment: .leading, spacing: 4) {
            Text(words.title).font(.ui(size: 22, weight: .semibold)).accessibilityAddTraits(.isHeader)
            Text(live == nil && h != nil ? (h?.at.map { "Last seen " + Date(timeIntervalSince1970: $0 / 1000).formatted(.relative(presentation: .named)) } ?? "Offline") : words.detail)
              .foregroundStyle(Theme.dim)
          }
          Spacer(minLength: 12)
          if knowsPC { tabs(device) }
          else {
            Button("Connect your Windows PC") { connect.toggle() }.font(.ui(size: 12)).foregroundStyle(Theme.dim)
              .popover(isPresented: $connect, arrowEdge: .bottom) { ConnectWindows().padding(20).frame(width: 380).background(Theme.raised) }
          }
        }
        if device == .windows { PCScreenButton().padding(.top, 8) }
        if let h {
          boxes(h).padding(.top, 20).opacity(live == nil ? 0.45 : 1)
          if live != nil, let stuck = h.stuck, !stuck.isEmpty {
            VStack(spacing: 0) {
              ForEach(stuck) { s in row(h, id: s.id, name: s.sentence, app: nil, peak: 0, online: true) }
            }.padding(.top, 20)
          }
          ViewThatFits(in: .horizontal) {
            HStack(alignment: .top, spacing: 28) {
              apps(h, online: live != nil).frame(minWidth: 320, maxWidth: .infinity, alignment: .topLeading)
              cleanUp(device).frame(minWidth: 320, maxWidth: .infinity, alignment: .topLeading)
            }
            VStack(alignment: .leading, spacing: 28) {
              apps(h, online: live != nil)
              cleanUp(device)
            }
          }.padding(.top, 28)
        }
        limits.padding(.top, 34)
      }.frame(maxWidth: Look.s(880), alignment: .leading).padding(.horizontal, 32).padding(.top, 24).padding(.bottom, 32).frame(maxWidth: .infinity)
    }.scrollIndicators(.never)
  }

  private func tabs(_ device: HealthDevice) -> some View {
    HStack(spacing: 2) {
      ForEach(HealthDevice.allCases, id: \.self) { item in
        Button { d.healthDevice = item } label: {
          Text(item.rawValue).font(.ui(size: 12.5)).foregroundStyle(item == device ? Theme.paper : Theme.dim)
            .padding(.horizontal, 16).frame(height: Look.s(26)).background(Theme.paper.opacity(item == device ? 0.1 : 0), in: Capsule()).contentShape(Capsule())
        }.accessibilityAddTraits(item == device ? .isSelected : [])
      }
    }.padding(3).background(Theme.paper.opacity(0.05), in: Capsule())
  }

  // MARK: The four numbers

  private func boxes(_ h: MachineHealth) -> some View {
    let history = d.history[h.name] ?? []
    let gb = h.diskFree.map { $0 / 1e9 }
    return LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: 4), spacing: 10) {
      box("Heat", h.heat.map { "\(Int($0.rounded()))°" }, caption: HealthWords.heat(h), warn: h.hot, history: history.map { ($0.at, $0.heat) })
      box("Processor", h.cpu.map { "\(Int($0.rounded()))%" }, caption: HealthWords.busiest(h).map { "\($0) uses most" } ?? "", warn: false, history: history.map { ($0.at, $0.cpu) })
      box("Memory", h.memoryPercent.map { "\(Int($0.rounded()))%" }, caption: h.swapUsed.map { $0 > 0 ? "\(MachineHealth.size($0)) on disk" : "" } ?? "",
          warn: HealthWords.fullMemory(h), history: history.map { ($0.at, $0.memory) })
      box("Storage", gb.map { $0 < 10 ? String(format: "%.1f", $0) : "\(Int($0))" }, caption: "GB free", warn: HealthWords.lowStorage(h), used: h.storagePercent)
    }
  }

  private func box(_ title: String, _ value: String?, caption: String, warn: Bool, history: [(Date, Double?)] = [], used: Double? = nil) -> some View {
    let tone = warn ? amber : Theme.paper
    return VStack(alignment: .leading, spacing: 4) {
      Text(title).font(.ui(size: 12)).foregroundStyle(Theme.dim)
      HStack(spacing: 8) {
        Text(value ?? "–").font(.ui(size: 30, weight: .light)).monospacedDigit().foregroundStyle(tone).lineLimit(1).fixedSize()
        if let used {
          Capsule().fill(Theme.paper.opacity(0.1)).frame(height: 5).overlay(alignment: .leading) {
            GeometryReader { g in Capsule().fill(tone).frame(width: g.size.width * min(1, max(0, used / 100))) }
          }.frame(maxWidth: .infinity)
        } else { Spark(points: history).stroke(Theme.paper.opacity(0.55), style: .init(lineWidth: 1.2, lineCap: .round, lineJoin: .round)).frame(height: Look.s(34)) }
      }.frame(height: Look.s(40))
      Spacer(minLength: 0)
      Text(caption.isEmpty ? " " : caption).font(.ui(size: 12)).foregroundStyle(Theme.dim).lineLimit(1)
    }.padding(14).frame(maxWidth: .infinity, minHeight: Look.s(124), maxHeight: Look.s(124), alignment: .topLeading).card(14)
      .accessibilityElement(children: .ignore).accessibilityLabel(title).accessibilityValue([value ?? "No reading yet", caption].joined(separator: " "))
  }

  // MARK: Apps

  @ViewBuilder private func apps(_ h: MachineHealth, online: Bool) -> some View {
    let apps = (h.apps ?? []).sorted { ($0.mem ?? 0) > ($1.mem ?? 0) }
    let peak = apps.compactMap(\.mem).max() ?? 0
    VStack(alignment: .leading, spacing: 0) {
      Text("Open apps").font(.ui(size: 14, weight: .semibold)).padding(.bottom, 8)
      if apps.isEmpty { Text("No reading yet").font(.ui(size: 12.5)).foregroundStyle(Theme.dim).frame(height: Look.s(38)) }
      ForEach(apps) { app in row(h, id: app.id, name: app.name, app: app, peak: peak, online: online) }
    }
  }

  private func row(_ h: MachineHealth, id: String, name: String, app: HealthApp?, peak: Double, online: Bool) -> some View {
    ProcessLine(h: h, id: id, name: name, app: app, peak: peak, online: online, force: force.contains(id), closing: closing) { close(h, $0) }
      .frame(minHeight: Look.s(38)).overlay(alignment: .top) { Divider() }
  }

  private func close(_ h: MachineHealth, _ id: String) {
    guard closing == nil, d.canClose(h.name, id) else { return }
    closing = id
    let hard = force.contains(id)
    Task {
      defer { closing = nil }
      guard d.canClose(h.name, id) else { return }
      do {
        if let client = d.client {
          let result = try await client.close(machine: h.name, id: id, force: hard)
          if result.closed == false { force.insert(id); return }
        } else if !d.demo { return }
        force.remove(id)
        if let i = d.hosts.firstIndex(where: { $0.name == h.name }) {
          d.hosts[i].apps?.removeAll { $0.id == id }
          d.hosts[i].stuck?.removeAll { $0.id == id }
          if h.device == .windows { d.lastWindows = d.hosts[i] }
        }
      } catch { d.error = error.localizedDescription }
    }
  }

  /// Only on this Mac itself: the folders are this Mac's own.
  @ViewBuilder private func cleanUp(_ device: HealthDevice) -> some View {
    if device == .mac && d.sameMac { CleanUpList() }
    else { Color.clear.frame(height: 0) }
  }

  // MARK: AI limits

  private var limits: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Text("AI limits").font(.ui(size: 14, weight: .semibold))
        Spacer()
        AddAccountButton()
      }
      LazyVGrid(columns: [GridItem(.adaptive(minimum: Look.s(210)), spacing: 16, alignment: .top)], alignment: .leading, spacing: 16) {
        ForEach(AccountLimit.all(d.limits, d.logins)) { tool in
          Button { d.panel = .accounts } label: {
            VStack(alignment: .leading, spacing: 10) {
              HStack(spacing: 9) {
                Face(kind: AgentKind(rawValue: tool.tool) ?? .other).frame(width: 18, height: 15)
                Text(tool.label.isEmpty ? tool.tool.capitalized : tool.label).lineLimit(1).truncationMode(.middle)
              }
              let windows = tool.windows
              if windows.isEmpty { Text(tool.why ?? "No reading yet").font(.ui(size: 12)).foregroundStyle(Theme.dim).lineLimit(2) }
              ForEach(windows, id: \.name) { w in
                VStack(spacing: 4) {
                  HStack {
                    Text(w.name == "5h" ? "5 hours" : w.name == "week" ? "Week" : w.label).foregroundStyle(Theme.dim).lineLimit(1)
                    Spacer()
                    Text("\(Int(w.used))%").monospacedDigit()
                    Text(HealthWords.until(w.resetsAt)).foregroundStyle(Theme.dim).frame(width: Look.s(48), alignment: .trailing)
                  }.font(.ui(size: 12))
                  UseLine(used: w.used, color: w.used >= 90 ? amber : Theme.paper, height: 4)
                }.accessibilityElement(children: .combine)
              }
            }.padding(14).frame(maxWidth: .infinity, minHeight: Look.s(124), alignment: .topLeading).card(14).contentShape(RoundedRectangle(cornerRadius: 14))
          }.help(tool.title)
        }
      }
    }.task { await d.loadLogins() }
  }
}

/// The last ten minutes as one thin line. Time runs left to right; what was not read is not drawn.
struct Spark: Shape {
  let points: [(Date, Double?)]
  func path(in rect: CGRect) -> Path {
    let known = points.compactMap { at, v in v.map { (at, $0) } }
    var path = Path()
    guard known.count > 1, let last = known.last?.0 else { return path }
    let low = known.map(\.1).min()!, high = known.map(\.1).max()!
    let span = max(high - low, 10), mid = (high + low) / 2
    for (i, point) in known.enumerated() {
      let x = rect.maxX - rect.width * min(1, last.timeIntervalSince(point.0) / HealthWords.window)
      let y = rect.midY - rect.height * 0.9 * (point.1 - mid) / span
      if i == 0 { path.move(to: CGPoint(x: x, y: y)) } else { path.addLine(to: CGPoint(x: x, y: y)) }
    }
    return path
  }
}
