import SwiftUI

/// Flipped coordinates match the CSS viewport. Only the picture accepts input.
final class BrowserInput: NSView {
  var event: ((String, String?, CGPoint?, CGSize?) -> Void)?
  override var isFlipped: Bool { true }
  override var acceptsFirstResponder: Bool { true }
  private func location(_ e: NSEvent) -> CGPoint {
    let p = convert(e.locationInWindow, from: nil)
    return CGPoint(x: 1120 * p.x / bounds.width, y: 760 * p.y / bounds.height)
  }
  override func mouseDown(with e: NSEvent) {
    window?.makeFirstResponder(self)
    event?("tap", nil, location(e), nil)
  }
  override func scrollWheel(with e: NSEvent) {
    let unit: CGFloat = e.hasPreciseScrollingDeltas ? 1 : 38
    event?("wheel", nil, location(e), CGSize(width: -e.scrollingDeltaX * unit, height: -e.scrollingDeltaY * unit))
  }
  override func keyDown(with e: NSEvent) {
    if !e.modifierFlags.intersection([.command, .control]).isEmpty { super.keyDown(with: e); return }
    let keys: [UInt16: String] = [36: "Enter", 48: "Tab", 51: "Backspace", 53: "Escape",
                                   123: "ArrowLeft", 124: "ArrowRight", 125: "ArrowDown", 126: "ArrowUp"]
    if let key = keys[e.keyCode] { event?("key", key, nil, nil) }
    else if let chars = e.characters, !chars.isEmpty { event?("text", chars, nil, nil) }
  }
}

private struct InputSurface: NSViewRepresentable {
  let session: BrowserSession
  func makeNSView(context: Context) -> BrowserInput { BrowserInput() }
  func updateNSView(_ view: BrowserInput, context: Context) {
    view.event = { op, value, point, scroll in
      session.perform(op == "tap" && session.pointing ? "point" : op, value, at: point, scroll: scroll)
    }
  }
}

private struct BrowserPointer: View {
  let action: BrowserFrame.Cursor
  @Environment(\.accessibilityReduceMotion) private var still
  @State private var start = Date.distantPast
  @State private var from = CGPoint(x: 40, y: 40)
  @State private var to = CGPoint(x: 40, y: 40)

  var body: some View {
    GeometryReader { geo in
      let scale = geo.size.width / 1120
      let b = action.box
      // Keep the display independent of action timing. Stop the animation clock at rest.
      TimelineView(.animation(minimumInterval: 1.0 / 60, paused: still || start == .distantPast)) { tick in
        let elapsed = max(0, tick.date.timeIntervalSince(start))
        let t = still ? 1.0 : min(1, elapsed / 0.28)
        let progress = CGFloat(1 - pow(1 - t, 3))
        let arc = sin(.pi * progress) * min(32, abs(to.x - from.x) * 0.16)
        let x = max(0, min(geo.size.width - 14, (from.x + (to.x - from.x) * progress) * scale))
        let y = max(0, min(geo.size.height - 18, (from.y + (to.y - from.y) * progress - arc) * scale))
        let fade = max(0, 1 - max(0, elapsed - 0.28) / 0.48)
        ZStack(alignment: .topLeading) {
          if !still && fade > 0 {
            RoundedRectangle(cornerRadius: 5).stroke(.orange, lineWidth: 2).shadow(color: .orange, radius: 5)
              .frame(width: max(2, b.w * scale), height: max(2, b.h * scale))
              .offset(x: b.x * scale, y: b.y * scale).opacity(fade)
            if action.op == "click" && t == 1 {
              Circle().stroke(.orange, lineWidth: 2).frame(width: 26, height: 26)
                .scaleEffect(1.6 - fade).offset(x: x - 13, y: y - 13).opacity(fade)
            }
          }
          Image(systemName: "cursorarrow").font(.system(size: 18, weight: .bold)).foregroundStyle(.orange)
            .shadow(color: .black, radius: 1).offset(x: x, y: y)
          HStack(spacing: 5) {
            Text(verbatim: action.name).fontWeight(.semibold).layoutPriority(1)
            if action.op == "fill" {
              Text(verbatim: action.letters(elapsed: elapsed, still: still)).truncationMode(.head)
            }
          }.font(.system(size: 11)).lineLimit(1).foregroundStyle(.black)
            .padding(.horizontal, 7).padding(.vertical, 3).background(.orange, in: Capsule())
            .frame(maxWidth: min(170, geo.size.width), alignment: .leading)
            .offset(x: min(x + 12, max(0, geo.size.width - 170)), y: min(y + 18, geo.size.height - 20))
        }.frame(width: geo.size.width, height: geo.size.height, alignment: .topLeading)
      }
      .task(id: action.id) {
        from = to
        to = CGPoint(x: b.x + b.w * 0.5, y: b.y + b.h * 0.5)
        start = .now
        try? await Task.sleep(for: .milliseconds(800))
        if !Task.isCancelled { start = .distantPast }
      }
    }.allowsHitTesting(false).accessibilityHidden(true)
  }
}

struct BrowserCanvas: View {
  let session: BrowserSession
  let image: NSImage
  var body: some View {
    Image(nsImage: image).resizable().aspectRatio(1120.0 / 760.0, contentMode: .fit)
      .accessibilityLabel(session.pointing ? "Choose a page element" : "Browser page")
      .accessibilityValue(session.page?.at ?? "")
      .accessibilityAction(named: "Take over") { session.perform("take") }
      .overlay { InputSurface(session: session) }
      .overlay {
        if let cursor = session.page?.cursor, session.page?.driving == false {
          BrowserPointer(action: cursor)
        }
      }.clipped()
      .overlay { if session.pointing { RoundedRectangle(cornerRadius: 6).stroke(.orange, lineWidth: 2).allowsHitTesting(false) } }
  }
}
