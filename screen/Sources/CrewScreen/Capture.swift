// ScreenCaptureKit into the hardware H.264 encoder. Nothing is written anywhere.
import CoreMedia
import ScreenCaptureKit
import VideoToolbox

final class Capture: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    private let queue = DispatchQueue(label: "crew.screen.capture")
    private let link: GatewayLink
    private let gate: HostGate
    private var stream: SCStream?
    private var session: VTCompressionSession?
    private var last: CVPixelBuffer?
    private var wantKeyframe = true
    private var inFlight = 0
    private var sequence: UInt32 = 0
    private var bitrate = BitrateController()
    private var width = 0
    private var height = 0
    private var timer: DispatchSourceTimer?

    var onStopped: () -> Void = {}

    init(link: GatewayLink, gate: HostGate) {
        self.link = link
        self.gate = gate
    }

    func start(display: SCDisplay, width: Int, height: Int) async throws {
        let config = SCStreamConfiguration()
        config.width = width
        config.height = height
        config.minimumFrameInterval = CMTime(value: 1, timescale: 30)
        config.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        config.showsCursor = true
        config.queueDepth = 3
        config.capturesAudio = false
        let new = SCStream(filter: SCContentFilter(display: display, excludingWindows: []), configuration: config, delegate: self)
        try new.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
        try queue.sync {
            self.width = width
            self.height = height
            try makeEncoder()
            wantKeyframe = true
        }
        stream = new
        try await new.startCapture()
        queue.async { [self] in
            let t = DispatchSource.makeTimerSource(queue: queue)
            t.schedule(deadline: .now() + 1, repeating: 1)
            t.setEventHandler { [self] in if let rate = bitrate.tick() { apply(rate) } }
            t.resume()
            timer = t
        }
    }

    func stop() async {
        let old = stream
        stream = nil
        try? await old?.stopCapture()
        queue.sync {
            timer?.cancel()
            timer = nil
            if let session { VTCompressionSessionInvalidate(session) }
            session = nil
            last = nil
        }
    }

    func requestKeyframe() {
        queue.async { [self] in
            wantKeyframe = true
            // A still screen sends no new frames, so encode the last one again.
            if let last { encode(last) }
        }
    }

    func slow() { queue.async { [self] in apply(bitrate.slow()) } }

    private func makeEncoder() throws {
        var created: VTCompressionSession?
        let spec = [kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder: true] as CFDictionary
        let status = VTCompressionSessionCreate(
            allocator: nil, width: Int32(width), height: Int32(height), codecType: kCMVideoCodecType_H264,
            encoderSpecification: spec, imageBufferAttributes: nil, compressedDataAllocator: nil,
            outputCallback: nil, refcon: nil, compressionSessionOut: &created)
        guard status == noErr, let created else { throw NSError(domain: "crew.screen.encoder", code: Int(status)) }
        session = created
        func set(_ key: CFString, _ value: CFTypeRef) { VTSessionSetProperty(created, key: key, value: value) }
        set(kVTCompressionPropertyKey_RealTime, kCFBooleanTrue)
        set(kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse)
        set(kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_H264_High_AutoLevel)
        set(kVTCompressionPropertyKey_ExpectedFrameRate, 30 as CFNumber)
        // Keyframes only when asked for: they are large, and the link may be slow.
        set(kVTCompressionPropertyKey_MaxKeyFrameInterval, 1800 as CFNumber)
        apply(bitrate.bitrate)
        VTCompressionSessionPrepareToEncodeFrames(created)
    }

    private func apply(_ rate: Int) {
        guard let session else { return }
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_AverageBitRate, value: rate as CFNumber)
        // A hard ceiling over one second: 1.5x the average, in bytes.
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_DataRateLimits, value: [rate * 3 / 16, 1] as CFArray)
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sample.isValid,
              let info = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first,
              let raw = info[.status] as? Int, SCFrameStatus(rawValue: raw) == .complete, // only changed frames
              let pixels = sample.imageBuffer else { return }
        last = pixels
        encode(pixels)
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        DispatchQueue.main.async { [self] in onStopped() }
    }

    private func encode(_ pixels: CVPixelBuffer) {
        guard let session else { return }
        guard inFlight < 2, link.canTakeVideo else { wantKeyframe = true; return retryLater() }
        let force = wantKeyframe
        wantKeyframe = false
        inFlight += 1
        let properties = force ? [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary : nil
        let status = VTCompressionSessionEncodeFrame(
            session, imageBuffer: pixels, presentationTimeStamp: CMClockGetTime(CMClockGetHostTimeClock()),
            duration: .invalid, frameProperties: properties, infoFlagsOut: nil
        ) { [weak self] status, _, encoded in
            self?.queue.async {
                guard let self else { return }
                self.inFlight -= 1
                if status == noErr, let encoded { self.send(encoded) } else { self.wantKeyframe = true }
            }
        }
        if status != noErr { inFlight -= 1; wantKeyframe = true }
    }

    // The last change must still arrive if the screen goes quiet right after a skipped frame.
    private var retrying = false
    private func retryLater() {
        guard !retrying else { return }
        retrying = true
        queue.asyncAfter(deadline: .now() + 0.15) { [self] in
            retrying = false
            if let last { encode(last) }
        }
    }

    private func send(_ sample: CMSampleBuffer) {
        let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[CFString: Any]]
        let keyframe = !(attachments?.first?[kCMSampleAttachmentKey_NotSync] as? Bool ?? false)
        guard let block = sample.dataBuffer, let data = try? block.dataBytes() else { return }
        if keyframe {
            guard let format = sample.formatDescription, let sps = parameterSet(format, 0), let pps = parameterSet(format, 1) else { return }
            link.sendSealed(gate, flags: ScreenEnvelope.configFlag, body: ScreenPacket.config(width: width, height: height, sps: sps, pps: pps).encoded())
        }
        sequence &+= 1
        link.sendSealed(gate, flags: keyframe ? ScreenEnvelope.keyframeFlag : 0, seq: sequence,
                        body: ScreenPacket.frame(seq: sequence, keyframe: keyframe, data: data).encoded())
    }

    private func parameterSet(_ format: CMFormatDescription, _ index: Int) -> Data? {
        var pointer: UnsafePointer<UInt8>?
        var size = 0
        let status = CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
            format, parameterSetIndex: index, parameterSetPointerOut: &pointer, parameterSetSizeOut: &size,
            parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil)
        guard status == noErr, let pointer else { return nil }
        return Data(bytes: pointer, count: size)
    }
}
