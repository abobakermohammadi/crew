import AVFoundation
import Observation
import Speech

/// One microphone tap feeds both the Mac's recording (AAC, mono, 16 kHz) and, when it can run on this
/// iPhone, Apple's recogniser for words as they are spoken. Audio never goes to Apple's servers.
@MainActor @Observable final class LiveRecorder {
    private(set) var isRecording = false
    /// 0...1, for the pixel waveform.
    private(set) var level: Float = 0
    /// What has been heard so far. Stays empty without on-device recognition.
    private(set) var words = ""
    /// Counts recordings that ended by themselves (60 s, or a call took the microphone).
    private(set) var stopped = 0

    @ObservationIgnored private var capture: Capture?
    @ObservationIgnored private var task: SFSpeechRecognitionTask?
    @ObservationIgnored private var watch: Task<Void, Never>?
    @ObservationIgnored private var heard = Transcript()
    /// Bumped by cancel/finish so a start() still waiting for permission gives up.
    @ObservationIgnored private var generation = 0

    /// `hints` are names the recogniser should expect.
    func start(hints: [String]) async throws {
        cancel()
        let mine = generation
        guard await AVAudioApplication.requestRecordPermission() else {
            throw CrewError(message: "Allow the microphone for Crew in Settings.")
        }
        // Refused or unavailable is fine: the Mac still gets the recording.
        let recognizer = await Self.onDeviceRecognizer()
        guard mine == generation else { return }

        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .default)
        try session.setActive(true)
        do {
            let capture = try Capture(listening: recognizer != nil, hints: hints)
            try capture.start()
            self.capture = capture
            if let recognizer, let request = capture.request {
                task = Self.recognize(recognizer, request) { [weak self] text, ended in
                    Task { @MainActor in
                        guard let self, mine == self.generation else { return }
                        self.heard.add(text, ended: ended)
                        self.words = self.heard.text
                    }
                }
            }
        } catch {
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
            throw error
        }
        isRecording = true
        let began = Date.now
        watch = Task { [weak self] in
            while !Task.isCancelled {
                guard let self, let capture = self.capture else { return }
                if !capture.running || Date.now.timeIntervalSince(began) >= 60 {
                    self.stopped += 1
                    return
                }
                self.level = capture.level
                try? await Task.sleep(for: .milliseconds(80))
            }
        }
    }

    /// The recording and the words heard. Returns at once; nothing waits for the recogniser.
    func finish() -> (file: URL, words: String)? {
        guard let capture else { return nil }
        let result = (capture.file, words)
        end()
        return result
    }

    func cancel() {
        let file = capture?.file
        end()
        if let file { try? FileManager.default.removeItem(at: file) }
    }

    private func end() {
        generation += 1
        watch?.cancel()
        watch = nil
        let was = capture
        capture = nil
        was?.stop()
        task?.cancel()
        task = nil
        heard = Transcript()
        words = ""
        isRecording = false
        level = 0
        if was != nil { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
    }

    /// Not main-actor: the permission callback arrives on a background queue.
    nonisolated private static func onDeviceRecognizer() async -> SFSpeechRecognizer? {
        let status = await withCheckedContinuation { done in
            SFSpeechRecognizer.requestAuthorization { done.resume(returning: $0) }
        }
        guard status == .authorized, let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "en-US")),
              recognizer.supportsOnDeviceRecognition, recognizer.isAvailable else { return nil }
        return recognizer
    }

    /// Not main-actor, for the same reason.
    nonisolated private static func recognize(_ recognizer: SFSpeechRecognizer, _ request: SFSpeechAudioBufferRecognitionRequest,
                                              heard: @escaping @Sendable (String, Bool) -> Void) -> SFSpeechRecognitionTask {
        recognizer.recognitionTask(with: request) { result, _ in
            // Errors are ignored: the words so far stay, and the Mac checks the recording anyway.
            guard let result else { return }
            heard(result.bestTranscription.formattedString, result.speechRecognitionMetadata != nil)
        }
    }
}

/// Joins the recogniser's partial results. On-device recognition may start over after a pause,
/// so finished stretches are kept.
private struct Transcript {
    private var done = ""
    private var current = ""

    var text: String { [done, current].filter { !$0.isEmpty }.joined(separator: " ") }

    mutating func add(_ new: String, ended: Bool) {
        let new = new.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !new.isEmpty else { return }
        func key(_ s: String) -> String { s.lowercased().filter { $0.isLetter || $0.isNumber } }
        if !done.isEmpty && key(new).hasPrefix(key(done)) {
            // It repeats everything so far.
            done = ""
        } else if new.count < current.count / 2 && !key(current).hasPrefix(key(new)) {
            // It started over without saying so.
            done = text
        }
        current = new
        if ended {
            done = text
            current = ""
        }
    }
}

/// The audio side. The tap runs on the audio thread, so everything it touches is behind the lock.
private final class Capture: @unchecked Sendable {
    let file: URL
    let request: SFSpeechAudioBufferRecognitionRequest?
    private let engine = AVAudioEngine()
    private let lock = NSLock()
    private var output: AVAudioFile?
    private let converter: AVAudioConverter
    private let format: AVAudioFormat
    private var loudness: Float = 0

    var level: Float { lock.withLock { loudness } }
    var running: Bool { engine.isRunning }

    init(listening: Bool, hints: [String]) throws {
        let input = engine.inputNode.outputFormat(forBus: 0)
        let failed = CrewError(message: "Could not start recording.")
        guard input.sampleRate > 0, input.channelCount > 0,
              let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16_000, channels: 1, interleaved: false),
              let converter = AVAudioConverter(from: input, to: format) else { throw failed }
        self.format = format
        self.converter = converter
        file = URL.temporaryDirectory.appending(path: "crew-\(UUID().uuidString).m4a")
        output = try AVAudioFile(forWriting: file, settings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 16_000, AVNumberOfChannelsKey: 1,
        ], commonFormat: .pcmFormatFloat32, interleaved: false)
        if listening {
            let request = SFSpeechAudioBufferRecognitionRequest()
            request.shouldReportPartialResults = true
            request.requiresOnDeviceRecognition = true
            request.addsPunctuation = true
            request.taskHint = .dictation
            request.contextualStrings = hints
            self.request = request
        } else {
            request = nil
        }
    }

    func start() throws {
        engine.inputNode.installTap(onBus: 0, bufferSize: 1024, format: nil) { [weak self] buffer, _ in
            self?.take(buffer)
        }
        engine.prepare()
        do {
            try engine.start()
        } catch {
            stop()
            try? FileManager.default.removeItem(at: file)
            throw error
        }
    }

    private func take(_ buffer: AVAudioPCMBuffer) {
        lock.lock()
        defer { lock.unlock() }
        guard let output else { return }
        request?.append(buffer)

        if let samples = buffer.floatChannelData?[0], buffer.frameLength > 0 {
            var sum: Float = 0
            for i in 0..<Int(buffer.frameLength) { sum += samples[i] * samples[i] }
            let power = 10 * log10(max(sum / Float(buffer.frameLength), 1e-9))
            loudness = max(0, min(1, (power + 50) / 50))
        }

        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * format.sampleRate / buffer.format.sampleRate) + 32
        guard let small = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return }
        var given = false
        var error: NSError?
        converter.convert(to: small, error: &error) { _, status in
            if given {
                status.pointee = .noDataNow
                return nil
            }
            given = true
            status.pointee = .haveData
            return buffer
        }
        if error == nil, small.frameLength > 0 { try? output.write(from: small) }
    }

    func stop() {
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        lock.withLock {
            request?.endAudio()
            // Writes the file's header; without this it cannot be read.
            output?.close()
            output = nil
        }
    }
}
