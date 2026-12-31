// Each service's own mark and official colours, for the Mac and the iPhone.
// Paths and brand hex values: simple-icons (CC0 1.0, see THIRD_PARTY.md), 24 by 24.
// Services without an open-licence logo (Canva, Slack, Higgsfield) use a clean first letter in their brand colour.
import SwiftUI

enum ServiceMarks {
  struct Style {
    let hex: UInt32
    let darkTile: Bool
    let path: String?

    var color: Color {
      Color(
        red: Double((hex >> 16) & 0xFF) / 255.0,
        green: Double((hex >> 8) & 0xFF) / 255.0,
        blue: Double(hex & 0xFF) / 255.0
      )
    }
    var tile: Color {
      darkTile ? Color(red: 0.086, green: 0.086, blue: 0.094) : .white
    }
    var border: Color {
      darkTile ? Color.white.opacity(0.10) : Color.black.opacity(0.08)
    }
  }

  static func key(_ name: String) -> String {
    var trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.lowercased().hasPrefix("claude.ai ") {
      trimmed = String(trimmed.dropFirst("claude.ai ".count))
    }
    for suffix in [" mcp", "-mcp", "_mcp"] where trimmed.lowercased().hasSuffix(suffix) {
      trimmed = String(trimmed.dropLast(suffix.count))
      break
    }
    let plain = trimmed.lowercased().filter { $0.isLetter || $0.isNumber }
    if plain == "drive" { return "googledrive" }
    if plain == "calendar" { return "googlecalendar" }
    return plain
  }

  static func style(_ name: String) -> Style? {
    styles[key(name)]
  }

  static let styles: [String: Style] = [
    "github": Style(hex: 0x181717, darkTile: false, path: "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"),
    "notion": Style(hex: 0x000000, darkTile: false, path: "M4.459 4.208c.746.606 1.026.56 2.428.466l13.215-.793c.28 0 .047-.28-.046-.326L17.86 1.968c-.42-.326-.981-.7-2.055-.607L3.01 2.295c-.466.046-.56.28-.374.466zm.793 3.08v13.904c0 .747.373 1.027 1.214.98l14.523-.84c.841-.046.935-.56.935-1.167V6.354c0-.606-.233-.933-.748-.887l-15.177.887c-.56.047-.747.327-.747.933zm14.337.745c.093.42 0 .84-.42.888l-.7.14v10.264c-.608.327-1.168.514-1.635.514-.748 0-.935-.234-1.495-.933l-4.577-7.186v6.952L12.21 19s0 .84-1.168.84l-3.222.186c-.093-.186 0-.653.327-.746l.84-.233V9.854L7.822 9.76c-.094-.42.14-1.026.793-1.073l3.456-.233 4.764 7.279v-6.44l-1.215-.139c-.093-.514.28-.887.747-.933zM1.936 1.035l13.31-.98c1.634-.14 2.055-.047 3.082.7l4.249 2.986c.7.513.934.653.934 1.213v16.378c0 1.026-.373 1.634-1.68 1.726l-15.458.934c-.98.047-1.448-.093-1.962-.747l-3.129-4.06c-.56-.747-.793-1.306-.793-1.96V2.667c0-.839.374-1.54 1.447-1.632z"),
    "supabase": Style(hex: 0x3FCF8E, darkTile: true, path: "M11.9 1.036c-.015-.986-1.26-1.41-1.874-.637L.764 12.05C-.33 13.427.65 15.455 2.409 15.455h9.579l.113 7.51c.014.985 1.259 1.408 1.873.636l9.262-11.653c1.093-1.375.113-3.403-1.645-3.403h-9.642z"),
    "figma": Style(hex: 0xF24E1E, darkTile: false, path: "M15.852 8.981h-4.588V0h4.588c2.476 0 4.49 2.014 4.49 4.49s-2.014 4.491-4.49 4.491zM12.735 7.51h3.117c1.665 0 3.019-1.355 3.019-3.019s-1.355-3.019-3.019-3.019h-3.117V7.51zm0 1.471H8.148c-2.476 0-4.49-2.014-4.49-4.49S5.672 0 8.148 0h4.588v8.981zm-4.587-7.51c-1.665 0-3.019 1.355-3.019 3.019s1.354 3.02 3.019 3.02h3.117V1.471H8.148zm4.587 15.019H8.148c-2.476 0-4.49-2.014-4.49-4.49s2.014-4.49 4.49-4.49h4.588v8.98zM8.148 8.981c-1.665 0-3.019 1.355-3.019 3.019s1.355 3.019 3.019 3.019h3.117V8.981H8.148zM8.172 24c-2.489 0-4.515-2.014-4.515-4.49s2.014-4.49 4.49-4.49h4.588v4.441c0 2.503-2.047 4.539-4.563 4.539zm-.024-7.51a3.023 3.023 0 0 0-3.019 3.019c0 1.665 1.365 3.019 3.044 3.019 1.705 0 3.093-1.376 3.093-3.068v-2.97H8.148zm7.704 0h-.098c-2.476 0-4.49-2.014-4.49-4.49s2.014-4.49 4.49-4.49h.098c2.476 0 4.49 2.014 4.49 4.49s-2.014 4.49-4.49 4.49zm-.097-7.509c-1.665 0-3.019 1.355-3.019 3.019s1.355 3.019 3.019 3.019h.098c1.665 0 3.019-1.355 3.019-3.019s-1.355-3.019-3.019-3.019h-.098z"),
    "linear": Style(hex: 0x5E6AD2, darkTile: false, path: "M2.886 4.18A11.982 11.982 0 0 1 11.99 0C18.624 0 24 5.376 24 12.009c0 3.64-1.62 6.903-4.18 9.105L2.887 4.18ZM1.817 5.626l16.556 16.556c-.524.33-1.075.62-1.65.866L.951 7.277c.247-.575.537-1.126.866-1.65ZM.322 9.163l14.515 14.515c-.71.172-1.443.282-2.195.322L0 11.358a12 12 0 0 1 .322-2.195Zm-.17 4.862 9.823 9.824a12.02 12.02 0 0 1-9.824-9.824Z"),
    "googledrive": Style(hex: 0x4285F4, darkTile: false, path: "M12.01 1.485c-2.082 0-3.754.02-3.743.047.01.02 1.708 3.001 3.774 6.62l3.76 6.574h3.76c2.081 0 3.753-.02 3.742-.047-.005-.02-1.708-3.001-3.775-6.62l-3.76-6.574zm-4.76 1.73a789.828 789.861 0 0 0-3.63 6.319L0 15.868l1.89 3.298 1.885 3.297 3.62-6.335 3.618-6.33-1.88-3.287C8.1 4.704 7.255 3.22 7.25 3.214zm2.259 12.653-.203.348c-.114.198-.96 1.672-1.88 3.287a423.93 423.948 0 0 1-1.698 2.97c-.01.026 3.24.042 7.222.042h7.244l1.796-3.157c.992-1.734 1.85-3.23 1.906-3.323l.104-.167h-7.249z"),
    "gmail": Style(hex: 0xEA4335, darkTile: false, path: "M24 5.457v13.909c0 .904-.732 1.636-1.636 1.636h-3.819V11.73L12 16.64l-6.545-4.91v9.273H1.636A1.636 1.636 0 0 1 0 19.366V5.457c0-2.023 2.309-3.178 3.927-1.964L5.455 4.64 12 9.548l6.545-4.91 1.528-1.145C21.69 2.28 24 3.434 24 5.457z"),
    "googlecalendar": Style(hex: 0x4285F4, darkTile: false, path: "M18.316 5.684H24v12.632h-5.684V5.684zM5.684 24h12.632v-5.684H5.684V24zM18.316 5.684V0H1.895A1.894 1.894 0 0 0 0 1.895v16.421h5.684V5.684h12.632zm-7.207 6.25v-.065c.272-.144.5-.349.687-.617s.279-.595.279-.982c0-.379-.099-.72-.3-1.025a2.05 2.05 0 0 0-.832-.714 2.703 2.703 0 0 0-1.197-.257c-.6 0-1.094.156-1.481.467-.386.311-.65.671-.793 1.078l1.085.452c.086-.249.224-.461.413-.633.189-.172.445-.257.767-.257.33 0 .602.088.816.264a.86.86 0 0 1 .322.703c0 .33-.12.589-.36.778-.24.19-.535.284-.886.284h-.567v1.085h.633c.407 0 .748.109 1.02.327.272.218.407.499.407.843 0 .336-.129.614-.387.832s-.565.327-.924.327c-.351 0-.651-.103-.897-.311-.248-.208-.422-.502-.521-.881l-1.096.452c.178.616.505 1.082.977 1.401.472.319.984.478 1.538.477a2.84 2.84 0 0 0 1.293-.291c.382-.193.684-.458.902-.794.218-.336.327-.72.327-1.149 0-.429-.115-.797-.344-1.105a2.067 2.067 0 0 0-.881-.689zm2.093-1.931l.602.913L15 10.045v5.744h1.187V8.446h-.827l-2.158 1.557zM22.105 0h-3.289v5.184H24V1.895A1.894 1.894 0 0 0 22.105 0zm-3.289 23.5l4.684-4.684h-4.684V23.5zM0 22.105C0 23.152.848 24 1.895 24h3.289v-5.184H0v3.289z"),
    "cloudflare": Style(hex: 0xF38020, darkTile: false, path: "M16.5088 16.8447c.1475-.5068.0908-.9707-.1553-1.3154-.2246-.3164-.6045-.499-1.0615-.5205l-8.6592-.1123a.1559.1559 0 0 1-.1333-.0713c-.0283-.042-.0351-.0986-.021-.1553.0278-.084.1123-.1484.2036-.1562l8.7359-.1123c1.0351-.0489 2.1601-.8868 2.5537-1.9136l.499-1.3013c.0215-.0561.0293-.1128.0147-.168-.5625-2.5463-2.835-4.4453-5.5499-4.4453-2.5039 0-4.6284 1.6177-5.3876 3.8614-.4927-.3658-1.1187-.5625-1.794-.499-1.2026.119-2.1665 1.083-2.2861 2.2856-.0283.31-.0069.6128.0635.894C1.5683 13.171 0 14.7754 0 16.752c0 .1748.0142.3515.0352.5273.0141.083.0844.1475.1689.1475h15.9814c.0909 0 .1758-.0645.2032-.1553l.12-.4268zm2.7568-5.5634c-.0771 0-.1611 0-.2383.0112-.0566 0-.1054.0415-.127.0976l-.3378 1.1744c-.1475.5068-.0918.9707.1543 1.3164.2256.3164.6055.498 1.0625.5195l1.8437.1133c.0557 0 .1055.0263.1329.0703.0283.043.0351.1074.0214.1562-.0283.084-.1132.1485-.204.1553l-1.921.1123c-1.041.0488-2.1582.8867-2.5527 1.914l-.1406.3585c-.0283.0713.0215.1416.0986.1416h6.5977c.0771 0 .1474-.0489.169-.126.1122-.4082.1757-.837.1757-1.2803 0-2.6025-2.125-4.727-4.7344-4.727"),
    "netlify": Style(hex: 0x000000, darkTile: false, path: "m9.793 12.405 10.299 3.13c.347.106.561.053.775-.161l2.943-2.916a.616.616 0 0 0 0-.91l-2.943-2.915c-.214-.214-.428-.268-.776-.161l-10.298 3.13c-.428.133-.428.668 0 .802m-1.846 1.391L7.92 19.36c0 .562.107.855.374 1.123l3.29 3.316c.268.268.589.268.83 0l2.835-2.835c.268-.267.268-.562 0-.83l-6.607-6.606c-.294-.295-.695-.134-.695.267m0-3.585c-.027.402.401.562.696.268l6.607-6.607c.267-.268.267-.589 0-.83L12.415.18c-.24-.24-.562-.24-.83 0l-3.29 3.317c-.267.267-.374.481-.374.83zm-4.092 5.03c-.268.268-.562.268-.83 0L.19 12.405c-.267-.24-.267-.562 0-.83L3.025 8.74c.268-.267.562-.267.83 0l2.835 2.835c.267.268.267.589 0 .83z"),
    "render": Style(hex: 0x000000, darkTile: false, path: "M18.263.007c-3.121-.147-5.744 2.109-6.192 5.082-.018.138-.045.272-.067.405-.696 3.703-3.936 6.507-7.827 6.507-1.388 0-2.691-.356-3.825-.979a.2024.2024 0 0 0-.302.178V24H12v-8.999c0-1.656 1.338-3 2.987-3h2.988c3.382 0 6.103-2.817 5.97-6.244-.12-3.084-2.61-5.603-5.682-5.75"),
    "vercel": Style(hex: 0x000000, darkTile: false, path: "m12 1.608 12 20.784H0Z"),
    "resend": Style(hex: 0x000000, darkTile: false, path: "M14.679 0c4.648 0 7.413 2.765 7.413 6.434s-2.765 6.434-7.413 6.434H12.33L24 24h-8.245l-8.88-8.44c-.636-.588-.93-1.273-.93-1.86 0-.831.587-1.565 1.713-1.883l4.574-1.224c1.737-.465 2.936-1.81 2.936-3.572 0-2.153-1.761-3.4-3.939-3.4H0V0z"),
    "postiz": Style(hex: 0x612BD3, darkTile: false, path: "M19.902 0a15 15 0 0 0-1.123.063L8.165.886C7.21.96 6.731.996 6.38 1.21a1.72 1.72 0 0 0-.69.805c-.157.38-.12.857-.046 1.814l1.049 13.546c.074.956.111 1.435.326 1.786.188.308.469.55.803.688.38.158.859.121 1.815.047l10.613-.82c.957-.075 1.434-.112 1.785-.327.308-.188.55-.469.688-.803.158-.38.122-.859.047-1.815L21.722 2.585c-.074-.957-.11-1.435-.325-1.786a1.7 1.7 0 0 0-.804-.689c-.19-.079-.404-.109-.69-.11M4.852 3.472l-.293.067c-1.37.316-2.054.474-2.516.86a2.5 2.5 0 0 0-.822 1.317c-.146.584.013 1.27.329 2.639l2.825 12.252c.316 1.37.474 2.054.86 2.516.341.406.802.694 1.317.822.584.146 1.269-.011 2.639-.327l9.384-2.165c1.37-.316 2.054-.475 2.515-.862.305-.255.542-.577.697-.938-.46.11-1.073.157-1.982.227l-9.603.743c-1.4.109-2.101.163-2.658-.069a2.5 2.5 0 0 1-1.178-1.009c-.314-.514-.368-1.214-.477-2.615L4.92 4.393c-.026-.348-.05-.652-.067-.921m7.976.277.091 1.188q.247-.306.645-.528.395-.238.981-.282.538-.043 1.03.126.506.168.907.6.414.412.693 1.14.28.728.361 1.789a8.3 8.3 0 0 1-.024 1.532q-.069.77-.354 1.398-.287.627-.827 1.051-.526.408-1.366.472-.601.045-.962-.085a1.5 1.5 0 0 1-.554-.356l.299 3.85-2.237.745-.963-12.463zm1.077 1.573a.9.9 0 0 0-.538.25q-.255.21-.35.617l.341 4.417q.09.121.272.235a.85.85 0 0 0 .469.075.98.98 0 0 0 .675-.323q.264-.308.388-.764.14-.457.161-1 .037-.56-.006-1.098-.066-.871-.264-1.366-.182-.496-.405-.717-.225-.237-.436-.285a1 1 0 0 0-.307-.04"),
    "elevenlabs": Style(hex: 0x000000, darkTile: false, path: "M4.6035 0v24h4.9317V0zm9.8613 0v24h4.9317V0z"),
    "stripe": Style(hex: 0x635BFF, darkTile: false, path: "M13.976 9.15c-2.172-.806-3.356-1.426-3.356-2.409 0-.831.683-1.305 1.901-1.305 2.227 0 4.515.858 6.09 1.631l.89-5.494C18.252.975 15.697 0 12.165 0 9.667 0 7.589.654 6.104 1.872 4.56 3.147 3.757 4.992 3.757 7.218c0 4.039 2.467 5.76 6.476 7.219 2.585.92 3.445 1.574 3.445 2.583 0 .98-.84 1.545-2.354 1.545-1.875 0-4.965-.921-6.99-2.109l-.9 5.555C5.175 22.99 8.385 24 11.714 24c2.641 0 4.843-.624 6.328-1.813 1.664-1.305 2.525-3.236 2.525-5.732 0-4.128-2.524-5.851-6.594-7.305h.003z"),
    "sentry": Style(hex: 0x362D59, darkTile: false, path: "M13.91 2.505c-.873-1.448-2.972-1.448-3.844 0L6.904 7.92a15.478 15.478 0 0 1 8.53 12.811h-2.221A13.301 13.301 0 0 0 5.784 9.814l-2.926 5.06a7.65 7.65 0 0 1 4.435 5.848H2.194a.365.365 0 0 1-.298-.534l1.413-2.402a5.16 5.16 0 0 0-1.614-.913L.296 19.275a2.182 2.182 0 0 0 .812 2.999 2.24 2.24 0 0 0 1.086.288h6.983a9.322 9.322 0 0 0-3.845-8.318l1.11-1.922a11.47 11.47 0 0 1 4.95 10.24h5.915a17.242 17.242 0 0 0-7.885-15.28l2.244-3.845a.37.37 0 0 1 .504-.13c.255.14 9.75 16.708 9.928 16.9a.365.365 0 0 1-.327.543h-2.287c.029.612.029 1.223 0 1.831h2.297a2.206 2.206 0 0 0 1.922-3.31z"),
    "atlassian": Style(hex: 0x0052CC, darkTile: false, path: "M7.12 11.084a.683.683 0 00-1.16.126L.075 22.974a.703.703 0 00.63 1.018h8.19a.678.678 0 00.63-.39c1.767-3.65.696-9.203-2.406-12.52zM11.434.386a15.515 15.515 0 00-.906 15.317l3.95 7.9a.703.703 0 00.628.388h8.19a.703.703 0 00.63-1.017L12.63.38a.664.664 0 00-1.196.006z"),
    "intercom": Style(hex: 0x6AFDEF, darkTile: true, path: "M21 0H3C1.343 0 0 1.343 0 3v18c0 1.658 1.343 3 3 3h18c1.658 0 3-1.342 3-3V3c0-1.657-1.342-3-3-3zm-5.801 4.399c0-.44.36-.8.802-.8.44 0 .8.36.8.8v10.688c0 .442-.36.801-.8.801-.443 0-.802-.359-.802-.801V4.399zM11.2 3.994c0-.44.357-.799.8-.799s.8.359.8.799v11.602c0 .44-.357.8-.8.8s-.8-.36-.8-.8V3.994zm-4 .405c0-.44.359-.8.799-.8.443 0 .802.36.802.8v10.688c0 .442-.36.801-.802.801-.44 0-.799-.359-.799-.801V4.399zM3.199 6c0-.442.36-.8.802-.8.44 0 .799.358.799.8v7.195c0 .441-.359.8-.799.8-.443 0-.802-.36-.802-.8V6zM20.52 18.202c-.123.105-3.086 2.593-8.52 2.593-5.433 0-8.397-2.486-8.521-2.593-.335-.288-.375-.792-.086-1.128.285-.334.79-.375 1.125-.09.047.041 2.693 2.211 7.481 2.211 4.848 0 7.456-2.186 7.479-2.207.334-.289.839-.25 1.128.086.289.336.25.84-.086 1.128zm.281-5.007c0 .441-.36.8-.801.8-.441 0-.801-.36-.801-.8V6c0-.442.361-.8.801-.8.441 0 .801.357.801.8v7.195z"),
    "webflow": Style(hex: 0x146EF5, darkTile: false, path: "m24 4.515-7.658 14.97H9.149l3.205-6.204h-.144C9.566 16.713 5.621 18.973 0 19.485v-6.118s3.596-.213 5.71-2.435H0V4.515h6.417v5.278l.144-.001 2.622-5.277h4.854v5.244h.144l2.72-5.244H24Z"),
    "canva": Style(hex: 0x00C4CC, darkTile: true, path: nil),
    "slack": Style(hex: 0x4A154B, darkTile: false, path: nil),
    "higgsfield": Style(hex: 0xD4FF00, darkTile: true, path: nil),
  ]

  static let paths: [String: String] = styles.compactMapValues(\.path)
}

/// Draws one of those paths. Only the commands they use: M L H V C Q S A Z, absolute and relative.
struct ServiceMark: Shape {
  let data: String

  func path(in rect: CGRect) -> Path {
    var path = Path()
    var chars = Array(data.utf8)[...]
    var command: UInt8 = 0
    var at = CGPoint.zero, start = CGPoint.zero
    var control: CGPoint?

    func skip() { while let c = chars.first, c == 32 || c == 44 || c == 10 { chars.removeFirst() } }
    func number() -> CGFloat? {
      skip()
      var text = "", dot = false, exponent = false
      while let c = chars.first {
        let digit = c >= 48 && c <= 57
        let sign = (c == 45 || c == 43) && (text.isEmpty || text.hasSuffix("e"))
        if digit || sign {} else if c == 46 && !dot && !exponent { dot = true }
        else if c == 101 && !exponent && !text.isEmpty { exponent = true } else { break }
        text.append(Character(UnicodeScalar(chars.removeFirst())))
      }
      return Double(text).map { CGFloat($0) }
    }
    // An arc's two flags may stand without a gap.
    func flag() -> Bool? {
      skip()
      guard let c = chars.first, c == 48 || c == 49 else { return nil }
      chars.removeFirst()
      return c == 49
    }
    func point(_ relative: Bool) -> CGPoint? {
      guard let x = number(), let y = number() else { return nil }
      return relative ? CGPoint(x: at.x + x, y: at.y + y) : CGPoint(x: x, y: y)
    }

    while true {
      skip()
      guard let next = chars.first else { break }
      if (next >= 65 && next <= 90) || (next >= 97 && next <= 122) { command = chars.removeFirst() }
      let relative = command >= 97
      var bend: CGPoint?
      switch command & ~32 {
      case UInt8(ascii: "M"):
        guard let p = point(relative) else { return path }
        path.move(to: p); at = p; start = p
        command = relative ? UInt8(ascii: "l") : UInt8(ascii: "L")
      case UInt8(ascii: "L"):
        guard let p = point(relative) else { return path }
        path.addLine(to: p); at = p
      case UInt8(ascii: "H"):
        guard let x = number() else { return path }
        at.x = relative ? at.x + x : x
        path.addLine(to: at)
      case UInt8(ascii: "V"):
        guard let y = number() else { return path }
        at.y = relative ? at.y + y : y
        path.addLine(to: at)
      case UInt8(ascii: "C"):
        guard let a = point(relative), let b = point(relative), let p = point(relative) else { return path }
        path.addCurve(to: p, control1: a, control2: b); at = p; bend = b
      case UInt8(ascii: "Q"):
        guard let a = point(relative), let p = point(relative) else { return path }
        path.addQuadCurve(to: p, control: a); at = p; bend = a
      case UInt8(ascii: "S"):
        guard let b = point(relative), let p = point(relative) else { return path }
        let a = control.map { CGPoint(x: 2 * at.x - $0.x, y: 2 * at.y - $0.y) } ?? at
        path.addCurve(to: p, control1: a, control2: b); at = p; bend = b
      case UInt8(ascii: "A"):
        guard let rx = number(), let ry = number(), let turn = number(), let large = flag(), let sweep = flag(),
              let p = point(relative) else { return path }
        Self.arc(&path, from: at, to: p, rx: abs(rx), ry: abs(ry), turn: turn * .pi / 180, large: large, sweep: sweep)
        at = p
      case UInt8(ascii: "Z"):
        path.closeSubpath(); at = start
        command = 0
      default:
        return path
      }
      control = bend
    }
    let side = min(rect.width, rect.height)
    return path.applying(CGAffineTransform(a: side / 24, b: 0, c: 0, d: side / 24,
                                           tx: rect.midX - side / 2, ty: rect.midY - side / 2))
  }

  /// The SVG arc, from its end points to its centre (SVG 1.1, F.6.5).
  private static func arc(_ path: inout Path, from: CGPoint, to: CGPoint, rx: CGFloat, ry: CGFloat, turn: CGFloat,
                          large: Bool, sweep: Bool) {
    guard rx > 0, ry > 0, from != to else { path.addLine(to: to); return }
    let cosT = cos(turn), sinT = sin(turn)
    let dx = (from.x - to.x) / 2, dy = (from.y - to.y) / 2
    let x = cosT * dx + sinT * dy, y = -sinT * dx + cosT * dy
    let grow = max(1, sqrt(x * x / (rx * rx) + y * y / (ry * ry)))
    let a = rx * grow, b = ry * grow
    let under = a * a * y * y + b * b * x * x
    var k = under == 0 ? 0 : sqrt(max(0, (a * a * b * b - under) / under))
    if large == sweep { k = -k }
    let cx = k * a * y / b, cy = -k * b * x / a
    let centre = CGPoint(x: cosT * cx - sinT * cy + (from.x + to.x) / 2, y: sinT * cx + cosT * cy + (from.y + to.y) / 2)
    let first = atan2((y - cy) / b, (x - cx) / a)
    var span = atan2((-y - cy) / b, (-x - cx) / a) - first
    if sweep && span < 0 { span += 2 * .pi }
    if !sweep && span > 0 { span -= 2 * .pi }
    var unit = Path()
    unit.addRelativeArc(center: .zero, radius: 1, startAngle: .radians(first), delta: .radians(span))
    let place = CGAffineTransform(a: a * cosT, b: a * sinT, c: -b * sinT, d: b * cosT, tx: centre.x, ty: centre.y)
    unit.applying(place).forEach { element in
      switch element {
      case .move: break // the path is already there
      case .line(let p): path.addLine(to: p)
      case .quadCurve(let p, let c): path.addQuadCurve(to: p, control: c)
      case .curve(let p, let c1, let c2): path.addCurve(to: p, control1: c1, control2: c2)
      case .closeSubpath: break
      }
    }
  }
}
