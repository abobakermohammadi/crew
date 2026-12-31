import SwiftUI

/// Each service's own mark in its official brand colours on a light or dark tile that suits it;
/// first letter in the brand's colour (or neutral tile for custom connectors) when no open-licence mark exists.
/// Paths and brand colours: simple-icons (CC0 1.0, see desktop/THIRD_PARTY.md), 24 by 24.
struct ServiceIcon: View {
  let name: String

  var body: some View {
    let style = ServiceMarks.style(name)
    let letter = String(name.trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(of: "claude.ai ", with: "", options: .caseInsensitive)
      .prefix(1)).uppercased()
    Group {
      if let path = style?.path {
        ServiceMark(data: path)
          .fill(style?.color ?? .primary)
          .frame(width: Look.s(18), height: Look.s(18))
      } else {
        Text(letter.isEmpty ? "?" : letter)
          .fontWeight(.semibold)
          .foregroundStyle(style?.color ?? Color.white.opacity(0.9))
      }
    }
    .frame(width: Look.s(34), height: Look.s(34))
    .background(style?.tile ?? Color(red: 0.16, green: 0.16, blue: 0.18), in: RoundedRectangle(cornerRadius: 9))
    .overlay(RoundedRectangle(cornerRadius: 9).stroke(style?.border ?? Color.white.opacity(0.10), lineWidth: 1))
    .accessibilityHidden(true)
  }

  @MainActor private static var made = [String: NSImage]()
  static func key(_ name: String) -> String { ServiceMarks.key(name) }
  static var paths: [String: String] { ServiceMarks.paths }
  @MainActor static func image(_ name: String) -> NSImage? {
    let id = key(name)
    if let done = made[id] { return done }
    guard let path = ServiceMarks.paths[id], let image = NSImage(data: Data(#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="\#(path)"/></svg>"#.utf8)) else { return nil }
    image.isTemplate = true
    made[id] = image
    return image
  }
}
