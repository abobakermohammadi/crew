import SwiftUI

/// Charcoal and cream (docs/DIAL.md). The numbers live in Palette, in Theme.swift.
enum Dial {
  private static func hex(_ v: Int) -> Color {
    Color(red: Double(v >> 16) / 255, green: Double(v >> 8 & 255) / 255, blue: Double(v & 255) / 255)
  }
  static let charcoal = hex(Palette.page)
  static let side = hex(Palette.side)
  static let cream = hex(Palette.text)
  static let raised = hex(Palette.raised)
  static let knob = hex(Palette.knob)
  static let bubble = hex(Palette.bubble)
  /// Quiet words, both at 4.5:1 or better on their own ground.
  static let faint = cream.opacity(0.62)
  static let ink = faint
  static let hair = Color.white.opacity(Palette.line)

  /// The system face. Thin only for large words and numbers.
  static func font(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {
    let thin = weight == .light || weight == .thin || weight == .ultraLight
    // Only semibold is bold here.
    return .system(size: Look.s(size), weight: thin ? (size >= 28 ? .ultraLight : .regular) : weight == .bold ? .semibold : weight)
  }
}

/// A panel at the right: the page's own colour, one thin line at its left.
struct SidePane<Content: View, Foot: View>: View {
  @ViewBuilder let content: () -> Content
  @ViewBuilder let foot: () -> Foot
  var body: some View {
    VStack(spacing: 0) {
      ScrollView {
        VStack(alignment: .leading, spacing: 0) { content() }
          .padding(.horizontal, 22).padding(.top, 46).padding(.bottom, 16).frame(maxWidth: .infinity, alignment: .leading)
      }.scrollIndicators(.never)
      foot().padding(.horizontal, 16).padding(.bottom, 16)
    }.font(Dial.font(14)).foregroundStyle(Dial.cream).tint(Dial.cream)
      .background(Dial.charcoal)
  }
}

/// A row between hairlines on the sheet.
struct SheetRow<Content: View>: View {
  var height: CGFloat = 46
  @ViewBuilder let content: () -> Content
  var body: some View {
    HStack(spacing: 14) { content() }.padding(.vertical, 8).frame(maxWidth: .infinity, minHeight: height, alignment: .leading)
      .overlay(alignment: .top) { Rectangle().fill(Dial.hair).frame(height: 1) }
  }
}

/// The main button is cream; the others are raised.
struct DarkPill: ButtonStyle {
  var height: CGFloat = 52
  var soft = false
  var wide = true
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.font(Dial.font(14.5)).foregroundStyle(soft ? Dial.cream : Dial.charcoal).lineLimit(1)
      .padding(.horizontal, 18).frame(maxWidth: wide ? .infinity : nil, minHeight: height)
      .background(soft ? Dial.raised : Dial.cream, in: Capsule())
      .opacity(configuration.isPressed ? 0.8 : 1).contentShape(Capsule())
  }
}

private struct OnSheet: EnvironmentKey { static let defaultValue = false }
private struct SheetOutside: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
  /// Drawn in a panel at the right.
  var onSheet: Bool { get { self[OnSheet.self] } set { self[OnSheet.self] = newValue } }
  /// The window shows the panel beside the page, so the page keeps its right side to itself.
  var sheetOutside: Bool { get { self[SheetOutside.self] } set { self[SheetOutside.self] = newValue } }
}
extension View {
  /// A tool view set into a panel.
  func sidePane() -> some View {
    foregroundStyle(Theme.paper).tint(Theme.paper).environment(\.onSheet, true).background(Dial.charcoal)
  }
}

extension Font {
  /// Code stays monospaced.
  static func ui(size: CGFloat, weight: Font.Weight = .regular, design: Font.Design = .default) -> Font {
    guard Look.dial, design != .monospaced else { return .system(size: Look.s(size), weight: weight, design: design) }
    return Dial.font(size, weight)
  }
}
