import SwiftUI

/// One line per tool and window.
struct LimitsView: View {
    var limits: Limits

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(limits.tools) { tool in
                ForEach(Array(tool.lines.enumerated()), id: \.offset) { _, line in
                    Text(line.text).foregroundStyle(line.color)
                        .accessibilityLabel(line.text.filter { !"▓▒░".contains($0) })
                }
            }
            if limits.tools.isEmpty { Text("limits –").foregroundStyle(Theme.dim) }
        }
    }
}
