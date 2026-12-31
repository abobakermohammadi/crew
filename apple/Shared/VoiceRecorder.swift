import AVFoundation
import Observation

@MainActor @Observable final class VoiceRecorder {
    private(set) var isRecording = false
    /// 0...1, for the pixel waveform.
    private(set) var level: Float = 0

    @ObservationIgnored private var recorder: AVAudioRecorder?
    @ObservationIgnored private var meter: Task<Void, Never>?
    /// Bumped by cancel/finish so a start() still waiting for permission gives up.
    @ObservationIgnored private var generation = 0

    func start() async throws {
        cancel()
        let mine = generation
        guard await AVAudioApplication.requestRecordPermission() else {
            throw CrewError(message: "Allow the microphone for Crew in Settings.")
        }
        guard mine == generation else { return }

        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .default)
        try session.setActive(true)
        let url = URL.temporaryDirectory.appending(path: "crew-\(UUID().uuidString).m4a")
        let new = try AVAudioRecorder(url: url, settings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 16_000, AVNumberOfChannelsKey: 1,
            AVEncoderBitRateKey: 24_000, // small enough to pass through the iPhone
        ])
        new.isMeteringEnabled = true
        guard new.record(forDuration: 60) else {
            new.deleteRecording()
            throw CrewError(message: "Could not start recording.")
        }
        recorder = new
        isRecording = true
        meter = Task { [weak self] in
            while !Task.isCancelled {
                guard let self, let r = self.recorder else { return }
                // Turns false by itself at 60 s or on an interruption; finish() still returns the file.
                guard r.isRecording else { self.isRecording = false; self.level = 0; return }
                r.updateMeters()
                self.level = max(0, min(1, (r.averagePower(forChannel: 0) + 50) / 50))
                try? await Task.sleep(for: .milliseconds(80))
            }
        }
    }

    func finish() -> URL? {
        let url = recorder?.url
        end()
        return url
    }

    func cancel() {
        let old = recorder
        end()
        old?.deleteRecording()
    }

    private func end() {
        generation += 1
        meter?.cancel()
        meter = nil
        let was = recorder
        recorder = nil
        was?.stop()
        isRecording = false
        level = 0
        if was != nil { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
    }
}
