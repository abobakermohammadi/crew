import SwiftUI

/// Pixel creatures. '#' = body, 'o' = eye (knocked out), '.' = empty. Every row in a sprite has the same length.
enum Sprites {
    static func rows(_ k: AgentKind) -> [String] {
        switch k {
        case .claude: ["..##############..", "..##############..", "..###o######o###..", "#####o######o#####", "##################",
                       "..##############..", "..##############..", "..##############..", "..##############..", "...#.#......#.#...", "...#.#......#.#..."]
        case .codex: ["....########....", "..############..", ".##############.", "################", "###o############", "####o###########",
                      "###o###oooo#####", "################", ".##############.", "..############..", "...##......##...", "...##......##..."]
        case .antigravity: [".......##.......", "......####......", ".....######.....", "....########....", "....#o####o#....", "...##o####o##...",
                            "..############..", ".##############.", "#####......#####", "###..........###", "......#..#......", ".......##......."]
        case .orca: ["....#.#........#.#", ".....#.........###", "..#########.....#.", ".############..##.", "##o#############..", "##o#############..", "################..", ".##############...", "..############....", "...##....##......."]
        case .other: ["..##########..", "..##########..", "..#oo####oo#..", "..#oo####oo#..", "..##########..", "..###oooo###..", "..##########..", "...##....##..."]
        }
    }
}

extension Sprites {
    /// Eyes shut, face still there: the mouth and nose stay knocked out.
    static func rows(_ k: AgentKind, asleep: Bool) -> [String] {
        var r = rows(k)
        guard asleep else { return r }
        switch k {
        case .claude: r[2] = "..##############.."
        case .codex: (r[4], r[5], r[6]) = ("################", "##ooo###########", "#######oooo#####")
        case .antigravity: r[4] = "....########...."
        case .other: r[2] = "..##########.."
        case .orca: break // its one-row eye already reads as a closed one
        }
        return r
    }
}

struct Creature: View {
    var kind: AgentKind
    var color: Color? = nil
    /// 0 or 1. Alternate it to make the creature hop. Keep it 0 for widgets and Reduce Motion.
    var frame: Int = 0
    var asleep = false
    var body: some View {
        let rows = Sprites.rows(kind, asleep: asleep), w = rows[0].count, h = rows.count
        Canvas { ctx, size in
            let px = min(size.width / CGFloat(w), size.height / CGFloat(h + 1))
            let ox = (size.width - px * CGFloat(w)) / 2, oy = size.height - px * CGFloat(h) - (frame == 1 ? px : 0)
            var path = Path()
            for (y, row) in rows.enumerated() {
                for (x, c) in row.enumerated() where c == "#" {
                    path.addRect(CGRect(x: ox + CGFloat(x) * px, y: oy + CGFloat(y) * px, width: px, height: px))
                }
            }
            ctx.fill(path, with: .color(color ?? kind.color), style: FillStyle(antialiased: false))
        }
        .aspectRatio(CGFloat(w) / CGFloat(h + 1), contentMode: .fit)
        .accessibilityHidden(true)
    }
}
