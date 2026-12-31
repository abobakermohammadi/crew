import SwiftUI

struct TodoItem: Decodable, Identifiable, Hashable, Sendable { var id: String, text: String, state: String }
struct TodoList: Decodable, Sendable { var items: [TodoItem] }

private func k(_ n: Double) -> String { n >= 1000 ? "\(Int(n / 1000))k" : "\(Int(n))" }

/// How full the context window is. Only what the CLI reports: no invented breakdown.
struct ContextCard: View {
  let context: ContextUse
  var body: some View {
    let ratio = context.max.flatMap { $0 > 0 ? context.used / $0 : nil }
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Text("Chat space").fontWeight(.semibold)
        Spacer()
        Text(context.max.map { "\(k(context.used)) of \(k($0))" } ?? "\(k(context.used)) used").foregroundStyle(Theme.supporting).monospacedDigit()
      }
      if let ratio {
        // Small grains: filled is used, the red end is where it gets tight.
        Canvas { ctx, size in
          let n = Int(size.width / 5)
          for i in 0..<n {
            let at = Double(i) / Double(n)
            let color: Color = at < ratio ? (ratio > 0.8 ? Theme.red : Theme.orange) : at > 0.8 ? Theme.red.opacity(0.35) : Theme.paper.opacity(0.18)
            ctx.fill(Path(roundedRect: CGRect(x: Double(i) * 5, y: 0, width: 3.5, height: size.height), cornerRadius: 1.2), with: .color(color))
          }
        }.frame(height: 8)
        Text("This chat has used \(Int(100 * ratio))% of its space." + (ratio > 0.8 ? " A new chat starts fresh." : "")).font(.ui(size: 11)).foregroundStyle(ratio > 0.8 ? Theme.red : Theme.supporting)
      }
    }.font(.ui(size: 13)).padding(14).card(16)
  }
}

/// The small ring at the end of the footer. Click for the card.
struct ContextRing: View {
  let context: ContextUse
  @State private var open = false
  var body: some View {
    let ratio = context.max.flatMap { $0 > 0 ? min(1, context.used / $0) : nil }
    Button { open.toggle() } label: {
      ZStack {
        Circle().stroke(Theme.paper.opacity(0.18), lineWidth: 2.5)
        if let ratio { Circle().trim(from: 0, to: ratio).stroke(ratio > 0.8 ? Theme.red : Theme.orange, style: .init(lineWidth: 2.5, lineCap: .round)).rotationEffect(.degrees(-90)) }
      }.frame(width: 15, height: 15).padding(6).contentShape(Rectangle())
    }.help("Chat space used").accessibilityLabel("Context window, " + (ratio.map { "\(Int($0 * 100)) percent used" } ?? "size unknown"))
      .popover(isPresented: $open, arrowEdge: .top) { ContextCard(context: context).frame(width: 270).padding(10).background(.black).foregroundStyle(Theme.paper) }
  }
}

struct TodoCard: View {
  let items: [TodoItem]
  var body: some View {
    let done = items.filter { $0.state == "done" }.count
    VStack(alignment: .leading, spacing: 10) {
      HStack { Text("To do").fontWeight(.semibold); Spacer(); Text("\(done) of \(items.count)").foregroundStyle(Theme.supporting).monospacedDigit() }
      ForEach(items) { item in
        HStack(alignment: .firstTextBaseline, spacing: 9) {
          Image(systemName: item.state == "done" ? "checkmark.circle.fill" : item.state == "doing" ? "circle.dotted.circle" : "circle")
            .foregroundStyle(item.state == "done" ? Theme.green : item.state == "doing" ? Theme.orange : Theme.supporting)
          Text(item.text).strikethrough(item.state == "done", color: Theme.supporting)
            .foregroundStyle(item.state == "done" ? Theme.supporting : Theme.paper).fixedSize(horizontal: false, vertical: true)
        }.accessibilityElement(children: .combine).accessibilityValue(item.state)
      }
    }.font(.ui(size: 13)).padding(14).card(16)
  }
}

extension Animation {
  static let reveal = Animation.timingCurve(0.23, 1, 0.32, 1, duration: 0.18)
  static let ink = Animation.easeOut(duration: 0.12)
  static let snap = Animation.spring(duration: 0.15, bounce: 0)
}

@MainActor func pointerAction() -> Bool {
  NSApp.currentEvent?.type == .leftMouseUp || NSApp.currentEvent?.type == .leftMouseDown
}

@MainActor func disclose(open: Bool, still: Bool, _ action: () -> Void) {
  if still || !pointerAction() { instantly(action) }
  else { withAnimation(open ? .ink : .reveal, action) }
}

/// One run of tool steps, folded until asked.
struct Steps: View {
  @Environment(Desk.self) var d
  @Environment(\.accessibilityReduceMotion) private var still
  let steps: [ChatMessage]
  private var pictures: [StepImage] { steps.flatMap { $0.images ?? [] } }
  @State private var picked: Bool?
  var body: some View {
    // Folded until asked: details never push the answer away.
    let open = picked ?? steps.contains { $0.id == d.expandedTool }
    let failed = steps.contains { ["error", "failed"].contains($0.status ?? "") }
    VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 8) {
        Button { disclose(open: open, still: still) { picked = !open } } label: {
          HStack(spacing: 6) {
            Text(Activity.summary(steps)).lineLimit(1)
            Image(systemName: "chevron.right").font(.system(size: Look.s(10))).rotationEffect(.degrees(open ? 90 : 0))
            if failed { Image(systemName: "exclamationmark").foregroundStyle(Theme.red).accessibilityLabel("Something failed") }
          }.frame(minHeight: 24).foregroundStyle(Theme.dim).contentShape(Rectangle())
        }
        Spacer(minLength: 0)
        if !pictures.isEmpty { MacPictures(files: pictures, height: 22, mine: true).frame(maxWidth: min(220, CGFloat(pictures.count * 40))) }
      }
      let results = steps.filter { $0.name == "SendUserFile" }.flatMap { $0.images ?? [] }
      if !results.isEmpty { MacPictures(files: results, height: 176) }
      if open {
        VStack(alignment: .leading, spacing: 10) {
          ForEach(steps) { m in Message(m: m, detail: d.expandedTool == m.id) }
        }.padding(.leading, 28).overlay(alignment: .leading) { Rectangle().fill(Theme.paper.opacity(0.14)).frame(width: 1).padding(.leading, 18) }
          .transition(.opacity)
      }
    }.font(.ui(size: 14))
  }
  /// Neighbouring tool rows become one run, leaving Alfred's met line standalone.
  static func runs(_ all: [ChatMessage]) -> [[ChatMessage]] {
    all.reduce(into: []) { out, m in
      if m.role == .tool && m.card != "met", let last = out.last?.last, last.role == .tool && last.card != "met" {
        out[out.count - 1].append(m)
      } else {
        out.append([m])
      }
    }
  }
}

/// Your voice as five small bars, moved only by what the microphone hears, ten times a second at most.
struct VoiceMound: View {
  let voice: Voice
  @Environment(\.accessibilityReduceMotion) private var still
  @State private var levels = Array(repeating: CGFloat(2), count: 5)
  var body: some View {
    HStack(spacing: 8) {
      if still { Image(systemName: "mic") }
      else {
        HStack(alignment: .bottom, spacing: 3) {
          ForEach(levels.indices, id: \.self) { i in Capsule().frame(width: 3, height: levels[i]) }
        }.frame(height: 14, alignment: .bottom).accessibilityHidden(true)
      }
      Text("Listening on this Mac")
      Button("Finish") { voice.stop() }.chip().accessibilityLabel("Finish dictation")
    }.font(.ui(size: 12.5)).foregroundStyle(Theme.orange)
      .whileSeen(voice.listening && !still) {
        while voice.listening && !still && !Task.isCancelled {
          let next = Array((levels + [2 + 12 * min(1, max(0, CGFloat(voice.level)))]).suffix(5))
          if levels != next { instantly { levels = next } }
          try? await Task.sleep(for: .milliseconds(100))
        }
      }
  }
}

/// Four small dots that fill one after the other.
struct Dots: View {
  var body: some View { Motion(.dots).accessibilityHidden(true) }
}

/// Who it called for help: one quiet line each, hanging from the chat on a thin branch.
struct Branches: View {
  @Environment(Desk.self) var d
  let workers: [Agent]
  @State private var all = false
  @State private var order = [String]()
  @Environment(\.accessibilityReduceMotion) private var still
  /// Six at most, the busy ones first to get a place, shown in the order they joined so none jumps.
  static func preview(_ workers: [Agent]) -> [Agent] {
    let busy = workers.filter { $0.state == .working || $0.state == .waiting || $0.state == .failed }
    let picked = Set((busy + workers.filter { w in !busy.contains { $0.id == w.id } }).prefix(6).map(\.id))
    return workers.filter { picked.contains($0.id) }
  }
  var body: some View {
    let ids = workers.map(\.id)
    let positions = Dictionary(uniqueKeysWithValues: order.enumerated().map { ($1, $0) })
    let stable = workers.sorted { positions[$0.id, default: .max] < positions[$1.id, default: .max] }
    let shown = all ? stable : Self.preview(stable)
    VStack(alignment: .leading, spacing: 11) {
      ForEach(shown) { w in
        Button { d.open(w.id) } label: {
          HStack(spacing: 11) {
            Path { p in
              p.move(to: .init(x: 1, y: 0))
              p.addQuadCurve(to: .init(x: 15, y: 11), control: .init(x: 1, y: 11))
            }.stroke(Theme.paper.opacity(0.28), style: .init(lineWidth: 1.2, lineCap: .round)).frame(width: 15, height: 18)
            Text(w.title).lineLimit(1).foregroundStyle(Theme.dim)
            Group {
              switch w.state {
              case .working: Dots()
              case .waiting: Circle().fill(Theme.orange).frame(width: 6, height: 6)
              case .failed: Image(systemName: "exclamationmark").foregroundStyle(Theme.red)
              case .done: Image(systemName: "checkmark").font(.system(size: Look.s(10), weight: .semibold)).foregroundStyle(Theme.paper.opacity(0.35))
                  .transition(.opacity.animation(still ? nil : .ink))
              case .idle: EmptyView()
              }
            }
          }.contentShape(Rectangle())
        }.help(w.doing.isEmpty ? w.state.label : w.doing).accessibilityLabel(w.title + ", " + w.state.label)
      }
      if workers.count > 6 { Button(all ? "Show less" : "\(workers.count - 6) more") { all.toggle() }.foregroundStyle(Theme.paper.opacity(0.35)).padding(.leading, 26) }
    }.onChange(of: ids, initial: true) { _, current in
      order = order.filter(current.contains) + current.filter { !order.contains($0) }
    }
  }
}
