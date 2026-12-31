import SwiftUI

/// Tap to start and tap to stop, or hold and release. Hands back the recording; sends nothing itself.
struct TalkButton: View {
    var recorder: LiveRecorder
    var busy: Bool
    /// The clean style's look; the behaviour is the same.
    var clean = false
    var starting: () -> Void
    var failed: (Error) -> Void
    /// The recording and the words heard so far.
    var finished: (URL, String) -> Void
    @State private var pressedAt: Date?
    @State private var isStarting = false
    @State private var stopWhenStarted = false

    var body: some View {
        Image(systemName: recorder.isRecording ? "stop.fill" : "mic.fill")
            .font(.body)
            .frame(width: clean ? 40 : 46, height: 44)
            .foregroundStyle(recorder.isRecording ? (clean ? Dial.page : .black) : clean ? Dial.ink : Theme.orange)
            .background(recorder.isRecording ? (clean ? Dial.ink : Theme.red) : clean ? .clear : Theme.panel,
                        in: RoundedRectangle(cornerRadius: clean ? 22 : 8))
            .opacity(busy ? 0.4 : 1)
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 0)
                .onChanged { _ in
                    guard pressedAt == nil else { return }
                    pressedAt = .now
                    recorder.isRecording ? finish() : start()
                }
                .onEnded { _ in release() })
            .accessibilityElement()
            .accessibilityLabel(recorder.isRecording ? "Stop talking" : "Talk")
            .accessibilityHint("Makes a draft you can edit. Nothing is sent by itself.")
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { recorder.isRecording ? finish() : start() }
            .onChange(of: recorder.stopped) { finish() }
            .onDisappear { recorder.cancel() }
    }

    private func release() {
        let held = pressedAt.map { Date.now.timeIntervalSince($0) > 0.45 } ?? false
        pressedAt = nil
        guard held else { return }
        if isStarting { stopWhenStarted = true } else if recorder.isRecording { finish() }
    }

    private func start() {
        guard !isStarting, !busy else { return }
        isStarting = true
        stopWhenStarted = false
        starting()
        // The Mac's speech model sleeps when idle; wake it while you are still talking.
        Task { await AppModel.shared.warmVoice() }
        Task {
            do {
                try await recorder.start(hints: AppModel.shared.speechHints)
                isStarting = false
                if stopWhenStarted { finish() }
            } catch {
                isStarting = false
                failed(error)
            }
        }
    }

    private func finish() {
        if let result = recorder.finish() { finished(result.file, result.words) }
    }
}

/// Shown while the Mac turns speech into text. The first clip after a break is slow.
struct TranscribingLine: View {
    @State private var slow = false
    var body: some View {
        Text(slow ? "✻ waking up the ears…" : "✻ writing it down…").foregroundStyle(Theme.yellow)
            .task {
                try? await Task.sleep(for: .seconds(4))
                if !Task.isCancelled { slow = true }
            }
    }
}
