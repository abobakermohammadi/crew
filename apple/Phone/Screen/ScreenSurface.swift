// The picture and the fingers on it: decoding, zoom and pan, and both pointer modes.
import AVFoundation
import SwiftUI
import UIKit

struct ScreenSurface: UIViewRepresentable {
    let session: ScreenSession
    var trackpad: Bool
    @Binding var keyboard: Bool

    func makeUIView(context: Context) -> ScreenSurfaceView {
        let view = ScreenSurfaceView(session: session)
        view.keys.onHide = { keyboard = false }
        return view
    }

    func updateUIView(_ view: ScreenSurfaceView, context: Context) {
        view.trackpad = trackpad
        view.setKeyboard(keyboard)
    }

    static func dismantleUIView(_ view: ScreenSurfaceView, coordinator: ()) { view.tearDown() }
}

final class ScreenSurfaceView: UIView, UIGestureRecognizerDelegate {
    let keys: ScreenKeyboardView
    var trackpad = false { didSet { layoutPicture() } }

    private let session: ScreenSession
    private let video = AVSampleBufferDisplayLayer()
    private let ring = CAShapeLayer()
    private var format: CMVideoFormatDescription?
    private var viewport = ScreenViewport()
    private var content = CGSize.zero
    private var cursor = CGPoint(x: 0.5, y: 0.5)   // trackpad mode's pointer, 0...1
    private var needsKeyframe = true
    private var lastTap: (time: TimeInterval, point: CGPoint, count: Int) = (0, .zero, 0)
    private var holdStart = CGPoint.zero
    private var dragging = false
    private var scrollAnchor = CGPoint(x: 0.5, y: 0.5)
    private var lastMoveByFinger = Date.distantPast
    private weak var pinch: UIPinchGestureRecognizer?
    private var observers: [NSObjectProtocol] = []

    init(session: ScreenSession) {
        self.session = session
        keys = ScreenKeyboardView(session: session)
        super.init(frame: .zero)
        backgroundColor = .black
        clipsToBounds = true
        isMultipleTouchEnabled = true
        video.videoGravity = .resize
        video.preventsCapture = true // screenshots and screen recordings see black
        layer.addSublayer(video)
        ring.path = UIBezierPath(ovalIn: CGRect(x: -9, y: -9, width: 18, height: 18)).cgPath
        ring.fillColor = UIColor.clear.cgColor
        ring.strokeColor = UIColor(Theme.orange).cgColor
        ring.lineWidth = 1.5
        ring.isHidden = true
        layer.addSublayer(ring)
        addSubview(keys)
        addGestures()

        session.onPacket = { [weak self] in self?.receive($0) }
        session.onPointer = { [weak self] in self?.pointerMoved($0) }
        session.onCaret = { [weak self] in self?.caretMoved($0) }

        // Before iOS takes its picture for the app switcher.
        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.hidePicture() }
            },
            center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.showPicture() }
            },
        ]
    }

    required init?(coder: NSCoder) { fatalError() }

    func tearDown() {
        observers.forEach(NotificationCenter.default.removeObserver)
        observers = []
        video.sampleBufferRenderer.flush(removingDisplayedImage: true, completionHandler: nil)
        session.onPacket = { _ in }
    }

    private func hidePicture() {
        video.isHidden = true
        ring.isHidden = true
        video.sampleBufferRenderer.flush(removingDisplayedImage: true, completionHandler: nil)
    }

    private func showPicture() {
        guard video.isHidden else { return }
        video.isHidden = false
        layoutPicture()
        askKeyframe()
    }

    func setKeyboard(_ on: Bool) {
        if on, !keys.isFirstResponder {
            keys.becomeFirstResponder()
            // Close enough to read what is being typed.
            if viewport.zoom < 2, content != .zero {
                let target = trackpad ? cursor : (viewport.normalized(CGPoint(x: bounds.midX, y: bounds.midY), clamp: true) ?? cursor)
                viewport.zoom(by: 2 / viewport.zoom, around: viewport.point(target))
                layoutPicture()
            }
        } else if !on, keys.isFirstResponder {
            _ = keys.resignFirstResponder()
        }
    }

    // MARK: - Picture

    private func askKeyframe() {
        needsKeyframe = true
        session.send(ScreenMessage(t: "keyframe"))
    }

    private func receive(_ packet: ScreenPacket) {
        switch packet {
        case let .config(width, height, sps, pps):
            format = Self.format(sps: sps, pps: pps)
            let size = CGSize(width: width, height: height)
            if size != content {
                content = size
                viewport.reset()
                setNeedsLayout()
            }
        case let .frame(_, keyframe, data):
            guard !video.isHidden, let format else { return }
            let renderer = video.sampleBufferRenderer
            if renderer.status == .failed || renderer.requiresFlushToResumeDecoding {
                renderer.flush()
                if !keyframe { return askKeyframe() }
            }
            if needsKeyframe, !keyframe { return }
            guard let sample = Self.sample(data, format: format) else { return askKeyframe() }
            needsKeyframe = false
            renderer.enqueue(sample)
        }
    }

    private static func format(sps: Data, pps: Data) -> CMVideoFormatDescription? {
        var out: CMVideoFormatDescription?
        sps.withUnsafeBytes { s in
            pps.withUnsafeBytes { p in
                guard let sb = s.bindMemory(to: UInt8.self).baseAddress, let pb = p.bindMemory(to: UInt8.self).baseAddress else { return }
                let pointers = [sb, pb]
                let sizes = [s.count, p.count]
                CMVideoFormatDescriptionCreateFromH264ParameterSets(
                    allocator: nil, parameterSetCount: 2, parameterSetPointers: pointers,
                    parameterSetSizes: sizes, nalUnitHeaderLength: 4, formatDescriptionOut: &out)
            }
        }
        return out
    }

    private static func sample(_ data: Data, format: CMVideoFormatDescription) -> CMSampleBuffer? {
        var block: CMBlockBuffer?
        guard CMBlockBufferCreateWithMemoryBlock(
            allocator: nil, memoryBlock: nil, blockLength: data.count, blockAllocator: nil, customBlockSource: nil,
            offsetToData: 0, dataLength: data.count, flags: kCMBlockBufferAssureMemoryNowFlag, blockBufferOut: &block) == noErr,
            let block,
            data.withUnsafeBytes({ CMBlockBufferReplaceDataBytes(with: $0.baseAddress!, blockBuffer: block, offsetIntoDestination: 0, dataLength: data.count) }) == noErr
        else { return nil }
        var sample: CMSampleBuffer?
        var size = data.count
        guard CMSampleBufferCreateReady(allocator: nil, dataBuffer: block, formatDescription: format, sampleCount: 1,
                                        sampleTimingEntryCount: 0, sampleTimingArray: nil, sampleSizeEntryCount: 1,
                                        sampleSizeArray: &size, sampleBufferOut: &sample) == noErr, let sample else { return nil }
        // Show it now: this is a live screen, not a film with timestamps.
        if let list = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: true), CFArrayGetCount(list) > 0 {
            let first = unsafeBitCast(CFArrayGetValueAtIndex(list, 0), to: CFMutableDictionary.self)
            CFDictionarySetValue(first, Unmanaged.passUnretained(kCMSampleAttachmentKey_DisplayImmediately).toOpaque(),
                                 Unmanaged.passUnretained(kCFBooleanTrue).toOpaque())
        }
        return sample
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        viewport.resize(view: bounds.size, content: content)
        layoutPicture()
    }

    private func layoutPicture() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        video.frame = viewport.rect
        ring.position = viewport.point(cursor)
        ring.isHidden = !trackpad || video.isHidden || content == .zero || !session.control
        CATransaction.commit()
    }

    private func pointerMoved(_ p: CGPoint) {
        // While a finger is steering, its own position wins over the echo from the Mac.
        guard Date().timeIntervalSince(lastMoveByFinger) > 0.6 else { return }
        cursor = p
        if keys.isFirstResponder { viewport.show(p) }
        layoutPicture()
    }

    private func caretMoved(_ p: CGPoint) {
        guard keys.isFirstResponder else { return }
        viewport.show(p)
        layoutPicture()
    }

    // MARK: - Fingers

    private func addGestures() {
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped))
        let twoTap = UITapGestureRecognizer(target: self, action: #selector(twoFingerTapped))
        twoTap.numberOfTouchesRequired = 2
        let hold = UILongPressGestureRecognizer(target: self, action: #selector(held))
        hold.minimumPressDuration = 0.45
        let one = UIPanGestureRecognizer(target: self, action: #selector(onePan))
        one.maximumNumberOfTouches = 1
        let two = UIPanGestureRecognizer(target: self, action: #selector(twoPan))
        two.minimumNumberOfTouches = 2
        two.maximumNumberOfTouches = 2
        let pinch = UIPinchGestureRecognizer(target: self, action: #selector(pinched))
        self.pinch = pinch
        for g in [tap, twoTap, hold, one, two, pinch] as [UIGestureRecognizer] {
            g.delegate = self
            addGestureRecognizer(g)
        }
    }

    func gestureRecognizer(_ a: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith b: UIGestureRecognizer) -> Bool {
        let pair: (UIGestureRecognizer) -> Bool = { $0 is UIPinchGestureRecognizer || ($0 as? UIPanGestureRecognizer)?.minimumNumberOfTouches == 2 }
        return pair(a) && pair(b)
    }

    private var mods: [String] { session.liveMods }

    private func pointer(_ t: String, _ p: CGPoint, button: String = "left", count: Int = 1) {
        guard session.control else { return }
        session.send(ScreenMessage(t: t, x: p.x, y: p.y, b: button, n: count, mods: mods))
    }

    private func target(of g: UIGestureRecognizer) -> CGPoint? {
        trackpad ? cursor : viewport.normalized(g.location(in: self))
    }

    @objc private func tapped(_ g: UITapGestureRecognizer) {
        session.touched()
        guard session.control, let p = target(of: g) else { return }
        let now = ProcessInfo.processInfo.systemUptime
        let at = g.location(in: self)
        let again = now - lastTap.time < 0.4 && (trackpad || hypot(at.x - lastTap.point.x, at.y - lastTap.point.y) < 36)
        let count = again ? min(3, lastTap.count + 1) : 1
        // A second tap lands exactly where the first did, or the Mac won't call it a double click.
        let place = again && !trackpad ? (viewport.normalized(lastTap.point) ?? p) : p
        lastTap = (now, again ? lastTap.point : at, count)
        cursor = place
        pointer("click", place, count: count)
        session.mods = []
        layoutPicture()
    }

    @objc private func twoFingerTapped(_ g: UITapGestureRecognizer) {
        session.touched()
        guard session.control, let p = target(of: g) else { return }
        pointer("click", p, button: "right")
        session.mods = []
    }

    // Hold still for a right click; hold and move to drag.
    @objc private func held(_ g: UILongPressGestureRecognizer) {
        session.touched()
        guard session.control else { return }
        let at = g.location(in: self)
        switch g.state {
        case .began:
            holdStart = at
            dragging = false
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        case .changed:
            if !dragging {
                guard hypot(at.x - holdStart.x, at.y - holdStart.y) > 10, let from = trackpad ? cursor : viewport.normalized(holdStart, clamp: true) else { return }
                dragging = true
                holdStart = at
                pointer("down", from)
                if !trackpad { cursor = from }
                return
            }
            if trackpad {
                nudge(CGSize(width: at.x - holdStart.x, height: at.y - holdStart.y))
                holdStart = at
            } else if let p = viewport.normalized(at, clamp: true) {
                cursor = p
                session.send(ScreenMessage(t: "move", x: p.x, y: p.y))
                lastMoveByFinger = Date()
            }
        case .ended:
            if dragging {
                pointer("up", cursor)
            } else if let p = trackpad ? cursor : viewport.normalized(holdStart) {
                pointer("click", p, button: "right")
            }
            dragging = false
            session.mods = []
        case .cancelled, .failed:
            if dragging { session.send(ScreenMessage(t: "release")) }
            dragging = false
        default:
            break
        }
    }

    /// Trackpad mode: move the pointer by a finger's movement, faster flicks travel further.
    private func nudge(_ d: CGSize) {
        let r = viewport.rect
        guard r.width > 0, r.height > 0 else { return }
        let gain = min(2.5, 1 + hypot(d.width, d.height) / 20)
        cursor.x = min(1, max(0, cursor.x + d.width * gain / r.width))
        cursor.y = min(1, max(0, cursor.y + d.height * gain / r.height))
        lastMoveByFinger = Date()
        session.send(ScreenMessage(t: "move", x: cursor.x, y: cursor.y))
        viewport.show(cursor)
        layoutPicture()
    }

    private func scroll(_ d: CGSize, at p: CGPoint) {
        let r = viewport.rect
        guard session.control, r.width > 0, r.height > 0 else { return }
        session.send(ScreenMessage(t: "scroll", x: p.x, y: p.y, dx: d.width / r.width, dy: d.height / r.height, mods: mods))
    }

    private func take(_ g: UIPanGestureRecognizer) -> CGSize {
        let t = g.translation(in: self)
        g.setTranslation(.zero, in: self)
        return CGSize(width: t.x, height: t.y)
    }

    @objc private func onePan(_ g: UIPanGestureRecognizer) {
        session.touched()
        if g.state == .began { scrollAnchor = viewport.normalized(g.location(in: self), clamp: true) ?? cursor }
        let d = take(g)
        if !session.control {
            viewport.pan(by: d)
        } else if trackpad {
            nudge(d)
        } else {
            scroll(d, at: scrollAnchor)
        }
        layoutPicture()
    }

    @objc private func twoPan(_ g: UIPanGestureRecognizer) {
        session.touched()
        if g.state == .began { scrollAnchor = trackpad ? cursor : (viewport.normalized(g.location(in: self), clamp: true) ?? cursor) }
        let d = take(g)
        let pinching = pinch.map { $0.state == .changed && abs($0.scale - 1) > 0.02 } ?? false
        if !session.control || pinching || (!trackpad && viewport.zoom > 1) {
            viewport.pan(by: d)
        } else {
            scroll(d, at: scrollAnchor)
        }
        layoutPicture()
    }

    // Pinch zooms the picture. With ⌘ latched it zooms on the Mac instead, as ⌘-scroll.
    @objc private func pinched(_ g: UIPinchGestureRecognizer) {
        session.touched()
        if session.control, session.mods.contains("cmd") {
            if let p = viewport.normalized(g.location(in: self), clamp: true) {
                scroll(CGSize(width: 0, height: (g.scale - 1) * viewport.rect.height * 0.5), at: p)
            }
        } else {
            viewport.zoom(by: g.scale, around: g.location(in: self))
        }
        g.scale = 1
        layoutPicture()
    }
}
