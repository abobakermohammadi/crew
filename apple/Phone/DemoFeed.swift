#if DEBUG
import UIKit

/// Demo feed with little pixel pictures drawn in code.
@MainActor enum DemoFeed {
    private static let now = Int(Date().timeIntervalSince1970 * 1000)

    private static func item(_ id: String, _ kind: String, _ title: String, _ text: String?, url: String? = nil,
                             image: Bool = false, agent: String, project: String, by: String, worker: String? = nil,
                             age: Int) -> FeedItem {
        FeedItem(id: id, at: now - age * 60_000, kind: kind, title: title, text: text, url: url, hasImage: image,
                 w: image ? 640 : nil, h: image ? 400 : nil, agentId: agent, project: project, by: by, worker: worker)
    }

    static let page = FeedPage(items: [
        item("f1", "image", "The page fits a phone now", "Before and after at 390px.", image: true,
             agent: "a1", project: "harbor", by: "claude", age: 3),
        item("f2", "idea", "Let the watch brief you at 9am", "One line about what finished overnight, before you open the Mac.",
             agent: "a2", project: "harbor", by: "codex", worker: "explorer", age: 25),
        item("f3", "link", "PR 7 is ready to review", "Two small fixes on top.", url: "https://github.com/example/harbor/pull/7",
             agent: "a2", project: "harbor", by: "codex", age: 90),
        item("f4", "result", "Night sky for the wallpaper", nil, image: true, agent: "a7", project: "meadow",
             by: "claude", worker: "designer", age: 200),
    ], next: nil)

    static func image(_ id: String) -> Data {
        let size = CGSize(width: 640, height: 400)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).pngData { context in
            func fill(_ color: UIColor, _ x: Int, _ y: Int, _ w: Int = 8, _ h: Int = 8) {
                color.setFill()
                context.fill(CGRect(x: x, y: y, width: w, height: h))
            }
            fill(.black, 0, 0, 640, 400)
            for n in 0..<40 { fill(.gray, (n * 97) % 632, (n * 53) % 220) }
            let orange = UIColor(red: 0xD9 / 255, green: 0x77 / 255, blue: 0x57 / 255, alpha: 1)
            let kinds: [AgentKind] = id == "f1" ? [.claude, .codex] : [.antigravity, .claude, .orca]
            for (i, kind) in kinds.enumerated() {
                for (y, row) in Sprites.rows(kind).enumerated() {
                    for (x, c) in row.enumerated() where c == "#" {
                        fill(i % 2 == 0 ? orange : .white, 60 + i * 200 + x * 8, 230 + y * 8)
                    }
                }
            }
            for x in stride(from: 0, to: 640, by: 24) { fill(orange, x, 340, 14, 3) }
        }
    }
}
#endif
