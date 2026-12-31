// How much of each subscription is left. Used by iPhone and Watch.
//   client.limits()            GET /v1/limits (ask only while someone looks)
//   tool.window lines          tool.lines -> [(text, color)]   "claude 5h ▓▓▓▓▓▓░░ 74% · back 01:20"
//   tool.short                 "5h 74% · week 22%", or "–" when unknown
// Unknown is shown as "–", never as 0%.
import SwiftUI

extension GatewayClient {
    func limits() async throws -> Limits { try await get("v1/limits", timeout: 20) }
}

extension LimitWindow {
    /// Yellow from 80, red from 95.
    var color: Color { used >= 95 ? Theme.red : used >= 80 ? Theme.yellow : Theme.paper }
    var percent: String { "\(Int(used.rounded()))%" }
    /// "back 01:20", with the day when it is not within a day.
    var back: String? {
        guard let resetsAt else { return nil }
        let date = Date(timeIntervalSince1970: Double(resetsAt) / 1000)
        guard date > .now else { return nil }
        return date.timeIntervalSinceNow < 24 * 3600 ? "back \(date.formatted(date: .omitted, time: .shortened))"
            : "back \(date.formatted(.dateTime.weekday(.abbreviated).hour().minute()))"
    }
}

extension ToolLimit {
    var known: Bool { state != "unknown" && !windows.isEmpty }
    var color: Color {
        guard known else { return Theme.dim }
        if state == "out" { return Theme.red }
        let worst = windows.map(\.used).max() ?? 0
        return worst >= 95 ? Theme.red : worst >= 80 || state == "low" ? Theme.yellow : Theme.paper
    }
    var short: String { known ? windows.map { "\($0.name) \($0.percent)" }.joined(separator: " · ") : "–" }
    var lines: [(text: String, color: Color)] {
        guard known else { return [("\(id) –\(why.map { " · \($0)" } ?? "")", Theme.dim)] }
        return windows.map { window in
            let back = window.back.map { " · \($0)" } ?? ""
            return ("\(id) \(window.name) \(CellText.bar(window.used / 100)) \(window.percent)\(back)", window.color)
        }
    }
}
