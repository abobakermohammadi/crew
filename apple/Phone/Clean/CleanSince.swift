import SwiftUI

/// Where you stopped reading in a chat, kept on this iPhone only, and what was recorded after it.
struct ReadMark: Codable, Equatable {
    /// The newest message you had on screen when you left.
    var message: String
    /// The Mac's clock at that moment, to compare with when a request was made.
    var at: Int

    static func load(_ chat: String) -> ReadMark? {
        UserDefaults.standard.data(forKey: "read.\(chat)").flatMap { try? JSONDecoder().decode(ReadMark.self, from: $0) }
    }

    @MainActor static func save(_ chat: String, rows: [ChatMessage], at: Int) {
        guard let last = rows.last(where: { $0.id != "partial" }) else { return }
        UserDefaults.standard.set(try? JSONEncoder().encode(ReadMark(message: last.id, at: at)), forKey: "read.\(chat)")
    }
}

/// Counted from the messages and requests that are really there. Nothing is inferred from their words.
struct SinceYouLeft: Equatable {
    /// The messages that came after the mark.
    var new: Set<String> = []
    var files = 0, replies = 0, questions = 0, requests = 0
    /// Where a tap goes: a question first, then a request, else the first new message.
    var target: String?

    /// nil when nothing happened, or the mark is too old to be found (then nothing is claimed).
    static func count(since mark: ReadMark, rows: [ChatMessage], needs: [Need]) -> SinceYouLeft? {
        var out = SinceYouLeft()
        if let i = rows.firstIndex(where: { $0.id == mark.message }) {
            let after = rows[(i + 1)...]
            out.new = Set(after.map(\.id))
            out.files = Set(after.filter { $0.role == .tool && $0.status != "error" }.map(ToolCall.init).filter { $0.kind == .edit }.map(\.what)).count
            out.replies = after.filter { $0.role == .agent }.count
        }
        let fresh = needs.filter { $0.at > mark.at }
        let asked = fresh.filter { if case .approval(let a) = $0 { !(a.questions ?? []).isEmpty } else { false } }
        out.questions = asked.count
        out.requests = fresh.count - asked.count
        out.target = (asked.first ?? fresh.first)?.id
        return out.files + out.replies + out.questions + out.requests == 0 ? nil : out
    }

    var words: String {
        func some(_ n: Int, _ one: String, _ many: String) -> String? { n == 0 ? nil : "\(n) \(n == 1 ? one : many)" }
        return "Since you left: " + [some(files, "file changed", "files changed"), some(questions, "question", "questions"),
                                     some(requests, "request", "requests"), some(replies, "reply", "replies")]
            .compactMap(\.self).joined(separator: ", ")
    }
}

/// One thin line across the chat.
struct SinceLine: View {
    var since: SinceYouLeft
    var tap: () -> Void

    var body: some View {
        Button(action: tap) {
            HStack(spacing: 10) {
                rule
                Text(since.words).font(Dial.text(.caption)).foregroundStyle(since.questions + since.requests > 0 ? Dial.ink : Clean.dim)
                    .multilineTextAlignment(.center).layoutPriority(1)
                rule
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityHint(since.questions > 0 ? "Jumps to the question" : "Jumps to what is new")
    }

    private var rule: some View { Rectangle().fill(Dial.ink.opacity(0.12)).frame(minWidth: 16, maxWidth: .infinity).frame(height: 1) }
}
