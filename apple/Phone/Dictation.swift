import Observation
import SwiftUI

/// Talking into a text field: the words appear as you speak and are the draft as soon as you stop.
/// The Mac then checks the recording and may improve the text, but only if you have not touched it.
@MainActor @Observable final class Dictation {
    let recorder = LiveRecorder()
    /// No live words, so the field waits for the Mac.
    private(set) var transcribing = false
    /// What was in the field before talking.
    @ObservationIgnored private var base = ""
    /// What was last written here. A field that differs has been edited by the person.
    @ObservationIgnored private var written = ""
    /// Bumped by talking again and by sending; a late answer for an older one is dropped.
    @ObservationIgnored private var generation = 0

    func begin(_ text: String) {
        generation += 1
        base = text
        written = text
    }

    /// New words while recording.
    func hear(_ text: Binding<String>) {
        guard recorder.isRecording, !recorder.words.isEmpty, text.wrappedValue == written else { return }
        written = Self.join(base, recorder.words)
        text.wrappedValue = written
    }

    func cancel(_ text: Binding<String>) {
        recorder.cancel()
        if text.wrappedValue == written { text.wrappedValue = base }
    }

    /// The draft was sent or thrown away.
    func sent() { generation += 1 }

    /// `apply` gets the Mac's answer, what was there before talking, and whether live words were showing.
    func finish(file: URL, words: String, text: Binding<String>, check: @escaping (URL) async throws -> VoiceDraft,
                apply: @escaping (VoiceDraft, String, Bool) -> Void, failed: @escaping (Error) -> Void) {
        let mine = generation
        guard !words.isEmpty else {
            transcribing = true
            Task {
                defer { transcribing = false }
                do {
                    let result = try await check(file)
                    apply(result, text.wrappedValue, false)
                } catch {
                    failed(error)
                }
            }
            return
        }
        guard text.wrappedValue == written else {
            // Edited while talking: the draft is the person's now. Only add the words if none ever landed.
            if written == base { text.wrappedValue = Self.join(text.wrappedValue, words) }
            try? FileManager.default.removeItem(at: file)
            return
        }
        let base = base, draft = Self.join(base, words)
        text.wrappedValue = draft
        written = draft
        Task {
            // A failure keeps the live words, without an error.
            guard let result = try? await check(file) else { return }
            guard mine == generation, !recorder.isRecording, text.wrappedValue == draft else { return }
            apply(result, base, true)
        }
    }

    static func join(_ before: String, _ words: String) -> String {
        before.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? words : before + " " + words
    }
}
