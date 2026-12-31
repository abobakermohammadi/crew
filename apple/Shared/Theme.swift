import SwiftUI

// Two platforms, two palettes: the Mac links this file and draws with AppKit colours; iPhone and Watch keep their own.
#if os(macOS)
/// The Mac's charcoal and cream look, every colour of it (docs/DIAL.md). Neutral greys, no tint.
/// The much blacker option B is these four grounds: 0x090909, 0x0F0F0F, 0x161616, 0x232323.
enum Palette {
  static let page = 0x171717, side = 0x1D1D1D, box = 0x242424, raised = 0x303030
  /// Text and every light part; the sheet at the right too.
  static let text = 0xF2F0EB
  /// A shade above raised, for knobs and bubbles.
  static let knob = 0x404040
  /// The owner's own words in a chat.
  static let bubble = 0x2A2A2A
  /// White at this strength draws the thin lines.
  static let line = 0.09
  /// The box as white over the page, so a box inside a box still shows.
  static var boxLift: Double { Double((box & 0xFF) - (page & 0xFF)) / Double(255 - (page & 0xFF)) }
}
enum Theme {
  private static func hex(_ v: Int, _ alpha: CGFloat = 1) -> NSColor {
    NSColor(srgbRed: CGFloat(v >> 16) / 255, green: CGFloat(v >> 8 & 255) / 255, blue: CGFloat(v & 255) / 255, alpha: alpha)
  }
  /// One colour on charcoal, another on the cream sheet.
  private static func two(_ dark: NSColor, _ light: NSColor) -> Color {
    Color(nsColor: NSColor(name: nil) { $0.bestMatch(from: [.aqua, .darkAqua]) == .aqua ? light : dark })
  }
  private static let cream = hex(Palette.text), coal = hex(Palette.page)
  private static let ink = two(cream, coal), faint = two(hex(Palette.text, 0.62), hex(Palette.page, 0.72))
  private static let warm = Color(nsColor: hex(0xD97757))
  static var paper: Color { Look.dial ? ink : Color(nsColor: hex(0xF4F1EA)) }
  static var dim: Color { Look.dial ? faint : Color(white: 0.58) }
  /// What is written on a solid `paper` shape.
  static var onPaper: Color { Look.dial ? two(coal, cream) : .black }
  static var raised: Color { Look.dial ? two(hex(Palette.raised), hex(0xFAF9F7)) : Color(white: 0.13) }
  static var cardFill: Color { Look.dial ? two(hex(0xFFFFFF, Palette.boxLift), hex(0xFAF9F7)) : .white.opacity(0.085) }
  static var cardLine: Color { Look.dial ? two(hex(0xFFFFFF, Palette.line), hex(Palette.page, Palette.line)) : .white.opacity(0.09) }
  // Nothing but real warnings has colour in charcoal and cream.
  static var orange: Color { Look.dial ? ink : warm }
  static var yellow: Color { Look.dial ? faint : Color(nsColor: hex(0xFAC775)) }
  static var green: Color { Look.dial ? ink : Color(nsColor: hex(0x97C459)) }
  static var blue: Color { Look.dial ? ink : Color(nsColor: hex(0x85B7EB)) }
  static var red: Color { two(hex(0xF06A6A), hex(0xA32F2A)) }
  static var panel: Color { Color(white: 0.11) }
  static func mono(_ style: Font.TextStyle, _ weight: Font.Weight = .regular) -> Font { .system(style, design: .monospaced, weight: weight) }
}
extension AgentKind {
    var color: Color { switch self { case .claude: Theme.orange; case .codex: Theme.paper; case .antigravity: Theme.blue; case .orca: Theme.green; case .other: Theme.dim } }
}
extension AgentState {
    var color: Color { switch self { case .working: Theme.green; case .waiting: Theme.yellow; case .done: Theme.orange; case .idle: Theme.dim; case .failed: Theme.red } }
    var label: String { switch self { case .working: "working"; case .waiting: "needs you"; case .done: "your turn"; case .idle: "idle"; case .failed: "failed" } }
}
#else
/// The iPhone's and the Watch's neutral greys (docs/DIAL.md), in one place. No tint anywhere.
enum Ground {
    static let page = 0x171717, box = 0x242424, raised = 0x303030
    /// The owner's own words in a chat.
    static let bubble = 0x2A2A2A
    /// Text and every light part.
    static let text = 0xF2F0EB
    /// White at this strength draws the thin lines.
    static let line = 0.09
    static func color(_ hex: Int) -> Color {
        Color(red: Double(hex >> 16) / 255, green: Double(hex >> 8 & 255) / 255, blue: Double(hex & 255) / 255)
    }
}
enum Theme {
    static let orange = Color(red: 0xD9 / 255, green: 0x77 / 255, blue: 0x57 / 255)
    static let yellow = Color(red: 0xFA / 255, green: 0xC7 / 255, blue: 0x75 / 255)
    static let green = Color(red: 0x97 / 255, green: 0xC4 / 255, blue: 0x59 / 255)
    static let red = Color(red: 0xF0 / 255, green: 0x6A / 255, blue: 0x6A / 255)
    static let blue = Color(red: 0x85 / 255, green: 0xB7 / 255, blue: 0xEB / 255)
    static let paper = Color(red: 0xF4 / 255, green: 0xF1 / 255, blue: 0xEA / 255)
    static let dim = Color(white: 0.58)
    static let panel = Color(white: 0.11)
    static func mono(_ style: Font.TextStyle, _ weight: Font.Weight = .regular) -> Font { .system(style, design: .monospaced, weight: weight) }
}
extension AgentKind {
    var color: Color { switch self { case .claude: Theme.orange; case .codex: Theme.paper; case .antigravity: Theme.blue; case .orca: Theme.green; case .other: Theme.dim } }
}
extension AgentState {
    var color: Color { switch self { case .working: Theme.green; case .waiting: Theme.yellow; case .done: Theme.orange; case .idle: Theme.dim; case .failed: Theme.red } }
    var label: String { switch self { case .working: "working"; case .waiting: "needs you"; case .done: "your turn"; case .idle: "idle"; case .failed: "failed" } }
}
#endif
