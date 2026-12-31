import AVFoundation
import Speech
import SwiftUI

@MainActor @Observable final class Voice {
  var active = false
  var listening = false
  private var generation = 0
  private let meter = VoiceMeter()
  /// 0...1, how loud right now.
  var level: Float { meter.level }
  private var engine: AVAudioEngine?
  private var task: SFSpeechRecognitionTask?
  private var timer: Task<Void,Never>?
  private var speech: SFSpeechRecognizer?
  private static var english: SFSpeechRecognizer?
  private static var warming: SFSpeechRecognitionTask?

  /// Loads the on-device model. Never asks for a permission and never touches the microphone: a prepared audio
  /// engine could switch headphones to their call sound.
  func warm() {
    guard !active, AVCaptureDevice.authorizationStatus(for: .audio) == .authorized,
      SFSpeechRecognizer.authorizationStatus() == .authorized else { return }
    guard Self.english == nil, let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "en-US")),
      recognizer.supportsOnDeviceRecognition, recognizer.isAvailable else { return }
    Self.english = recognizer
    Self.warming = Self.load(recognizer)
  }

  /// A moment of silence through the recognizer: the model is in memory before the first word.
  nonisolated static func load(_ recognizer: SFSpeechRecognizer) -> SFSpeechRecognitionTask? {
    let request = SFSpeechAudioBufferRecognitionRequest()
    request.requiresOnDeviceRecognition = true
    guard let format = AVAudioFormat(standardFormatWithSampleRate: 16_000, channels: 1),
      let silence = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 4_000) else { return nil }
    silence.frameLength = 4_000
    if let samples = silence.floatChannelData?[0] { samples.update(repeating: 0, count: 4_000) }
    request.append(silence)
    request.endAudio()
    return recognizer.recognitionTask(with: request) { _, _ in }
  }

  func stop() {
    generation += 1
    timer?.cancel()
    engine?.stop()
    engine?.inputNode.removeTap(onBus:0)
    engine = nil
    task?.cancel()
    task = nil
    speech = nil
    active = false
    listening = false
  }
  func toggle(_ d: Desk, id: String) {
    if active { stop(); return }
    active = true
    let ticket = generation
    Task {
      let mic = await AVCaptureDevice.requestAccess(for:.audio)
      guard generation == ticket else { return }
      guard mic else { d.error = "Allow microphone access in System Settings."; stop(); return }
      let status = await Self.permission()
      guard generation == ticket else { return }
      guard status == .authorized, let recognizer = Self.english ?? SFSpeechRecognizer(locale:Locale(identifier:"en-US")),
            recognizer.supportsOnDeviceRecognition, recognizer.isAvailable else {
        d.error = "On-device English dictation is unavailable. Check Speech Recognition in System Settings."
        stop(); return
      }
      speech = recognizer
      Self.english = recognizer
      let input = AVAudioEngine()
      let format = input.inputNode.outputFormat(forBus:0)
      guard format.channelCount > 0, format.sampleRate > 0 else { d.error = "No microphone available."; stop(); return }
      let request = SFSpeechAudioBufferRecognitionRequest()
      request.requiresOnDeviceRecognition = true
      request.shouldReportPartialResults = true
      request.taskHint = .dictation
      Self.connect(input,request,meter)
      engine = input
      do { try input.start() } catch { d.error = error.localizedDescription; stop(); return }
      listening = true
      let base = d.drafts[id] ?? ""
      var last = base
      var finished = ""
      task = Self.recognize(recognizer, request) { [weak self] words, segment, end, failed in
        guard let self, self.generation == ticket else { return }
        guard (d.drafts[id] ?? "") == last else { self.stop(); return }
        if !words.isEmpty {
          let heard = words.hasPrefix(finished) ? words : finished + " " + words
          last = base.isEmpty ? heard : base + " " + heard
          d.drafts[id] = last
          if segment { finished = heard }
        }
        if failed { d.error = "On-device dictation stopped." }
        if end || failed { self.stop() }
      }
      timer = Task { [weak self] in
        try? await Task.sleep(for:.seconds(60))
        if !Task.isCancelled { self?.stop() }
      }
    }
  }
  nonisolated static func permission() async -> SFSpeechRecognizerAuthorizationStatus {
    await withCheckedContinuation { continuation in SFSpeechRecognizer.requestAuthorization { continuation.resume(returning:$0) } }
  }
  nonisolated static func connect(_ engine: AVAudioEngine,_ request:SFSpeechAudioBufferRecognitionRequest,_ meter:VoiceMeter) {
    engine.inputNode.installTap(onBus:0,bufferSize:512,format:nil) { buffer,_ in request.append(buffer); meter.take(buffer) }
  }
  nonisolated static func recognize(_ recognizer:SFSpeechRecognizer,_ request:SFSpeechAudioBufferRecognitionRequest,
    update:@escaping @MainActor (String,Bool,Bool,Bool)->Void) -> SFSpeechRecognitionTask {
    recognizer.recognitionTask(with: request) { result,error in
      Task { @MainActor in update(result?.bestTranscription.formattedString ?? "", result?.speechRecognitionMetadata != nil,result?.isFinal == true,error != nil) }
    }
  }
}

/// Written on the audio thread, read by the drawing.
final class VoiceMeter: @unchecked Sendable {
  private let lock = NSLock()
  private var value: Float = 0
  var level: Float { lock.withLock { value } }
  func take(_ b: AVAudioPCMBuffer) {
    guard let s = b.floatChannelData?[0], b.frameLength > 0 else { return }
    var sum: Float = 0
    for i in 0..<Int(b.frameLength) { sum += s[i] * s[i] }
    let loud = max(0, min(1, (10 * log10(max(sum / Float(b.frameLength), 1e-9)) + 50) / 40))
    // Rises at once, sinks slowly.
    lock.withLock { value = max(loud, value * 0.86) }
  }
}

extension Desk {
  func attach(_ id:String) {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = true
    panel.prompt = "Attach"
    guard panel.runModal() == .OK else { return }
    var items = files[id] ?? []
    do {
      for url in panel.urls {
        let room = Attachment.maxBytes - items.reduce(0) { $0 + $1.data.count }
        guard items.count < Attachment.maxCount, room > 0,
          try url.resourceValues(forKeys:[.isRegularFileKey]).isRegularFile == true,
          let data = try FileHandle(forReadingFrom:url).read(upToCount:room+1), !data.isEmpty, data.count <= room
        else { throw CrewError(message:"Choose up to four nonempty files, 20 MB total.") }
        items.append(Attachment(name:url.lastPathComponent,data:data))
      }
      files[id] = items
    } catch { self.error = error.localizedDescription }
  }
}
