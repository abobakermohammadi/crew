// Requests, questions and plans sit right above the field. Allow works only when the whole text was on screen:
// scrolled to its end counts, a cut one never does. The rule is the Mac's (desktop/Sources/Ask.swift).
import SwiftUI

/// The whole command in a box that scrolls. `read` is set to the text once its end has been in sight.
struct ReadableText: View {
    var text: String
    var mono = true
    @Binding var read: String?
    @State private var height: CGFloat = 0

    var body: some View {
        ScrollView {
            Text(verbatim: text)
                .font(mono ? .system(.footnote, design: .monospaced) : Dial.text(.subheadline))
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .textSelection(.enabled)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .frame(height: min(height, 220))
        .onScrollGeometryChange(for: Bool.self) {
            $0.containerSize.height > 0 && $0.contentSize.height > 0 && $0.contentOffset.y + $0.containerSize.height >= $0.contentSize.height - 2
        } action: { _, end in
            if end { read = text }
        }
    }
}

/// The oldest thing that needs you in this chat, above the field.
struct AskDock: View {
    var items: [Need]
    @Binding var path: [String]
    var clean = CleanModel.shared
    @State private var height: CGFloat = 0
    /// A card that has only just arrived can't be answered for a moment.
    @State private var changed = Date.distantPast

    var body: some View {
        let shown = items.filter { !clean.snoozed.contains($0.id) }
        if let first = shown.first {
            ScrollView {
                NeedCard(need: first, position: shown.count > 1 ? "1 of \(shown.count)" : nil, path: $path,
                         ready: { Date.now.timeIntervalSince(changed) > 0.6 })
                    .id(first.id)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
            }
            .frame(height: min(height, 440))
            .padding(.horizontal, 12).padding(.bottom, 6)
            .onChange(of: first.id, initial: true) { changed = .now }
        }
    }
}
