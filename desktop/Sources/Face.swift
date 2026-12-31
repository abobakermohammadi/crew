import SwiftUI

/// The shared creature with its eyes cut a touch wider, so they stay clear on cream and at small sizes.
struct Face: View {
  var kind: AgentKind
  var color: Color? = nil
  var frame = 0
  var asleep = false
  var body: some View {
    let rows = Sprites.rows(kind, asleep: asleep), w = rows[0].count, h = rows.count
    Creature(kind: kind, color: color, frame: frame, asleep: asleep)
      .overlay {
        if Look.dial {
          Canvas { ctx, size in
            let px = min(size.width / CGFloat(w), size.height / CGFloat(h + 1))
            let ox = (size.width - px * CGFloat(w)) / 2, oy = size.height - px * CGFloat(h) - (frame == 1 ? px : 0)
            var eyes = Path()
            for (y, row) in rows.enumerated() {
              for (x, c) in row.enumerated() where c == "o" {
                eyes.addRect(CGRect(x: ox + CGFloat(x) * px, y: oy + CGFloat(y) * px, width: px, height: px).insetBy(dx: -max(0.35, px * 0.25), dy: -max(0.35, px * 0.25)))
              }
            }
            ctx.fill(eyes, with: .color(.black))
          }.blendMode(.destinationOut)
        }
      }.compositingGroup().accessibilityHidden(true)
  }
}
