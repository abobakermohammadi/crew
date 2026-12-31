import SwiftUI

/// Alfred, the character: the cloud body with a monocle, eyes that glance and blink, and the props the website rig uses
/// (thought dots, book, envelope, lightbulb). One continuous view: the body is always there and a state change only moves
/// transforms and opacity with springs, so a change mid-flight retargets from where it is (interruptible).
/// Reduced motion or `lowPower`: poses stay still, props simply appear, only an occasional blink remains.
struct AlfredView: View {
    var state: AlfredState = .idle
    /// Width of the body. The props sit partly outside this box; use `reservesPropSpace` to keep them inside a container.
    var size: CGFloat = 120
    var lowPower = false
    /// Small avatar for headers and threads: no ground shadow, thought dots, envelope or glint.
    var compact = false
    var reservesPropSpace = false
    /// Change this value to make him look at you and hop once (a tap on him).
    var lookToken = 0
    var label: String?

    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    /// The watch's always-on screen.
    @Environment(\.isLuminanceReduced) private var dimmed
    @Environment(\.scenePhase) private var scenePhase
    @State private var powerSaving = ProcessInfo.processInfo.isLowPowerModeEnabled
    @State private var beat: AlfredBeat?
    @State private var closed = false
    @State private var scan: CGSize?
    @State private var breathing = false
    /// The last tap that was played, so a tap is answered once, by the same loop that runs his idle beats.
    @State private var lookPlayed = 0

    private var saving: Bool { lowPower || powerSaving || dimmed || scenePhase == .background }
    private var still: Bool { saving || systemReduceMotion }
    private var idleMode: AlfredIdleMode { saving ? .off : (still ? .blinkOnly : (compact ? .small : .full)) }
    private var height: CGFloat { size * 1.0525 }

    var body: some View {
        rig
            .frame(width: size, height: height)
            // Alfred is drawn art: the same robot in both appearances.
            .environment(\.colorScheme, .dark)
            .padding(reservesPropSpace ? EdgeInsets(top: size * 0.18, leading: size * 0.1, bottom: size * 0.1, trailing: size * 0.5) : EdgeInsets())
            .padding(.bottom, compact ? 0 : size * 0.12)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(label ?? state.label)
            .accessibilityAddTraits(.isImage)
            .task(id: "\(loopKey)-\(lookToken)") { await runIdle() }
            .onAppear { startBreathing() }
            .onChange(of: still) { _, on in
                if on { var stop = Transaction(); stop.disablesAnimations = true; withTransaction(stop) { breathing = false } }
                else { startBreathing() }
            }
            .onReceive(NotificationCenter.default.publisher(for: .NSProcessInfoPowerStateDidChange).receive(on: RunLoop.main)) { _ in
                powerSaving = ProcessInfo.processInfo.isLowPowerModeEnabled
            }
    }

    // MARK: Rig

    private var rig: some View {
        ZStack(alignment: .topLeading) {
            if !compact { groundShadow }
            ZStack(alignment: .topLeading) {
                lean
                if showBook { book }
                if showBulb && !compact { bulb }
                if showEllipsis && !compact { ThoughtEllipsis(size: size).alfredPlace(x: 0.76, y: 0.08, size: size) }
                if state == .listening && !compact { ListeningRings(size: size, animated: !still).alfredPlace(x: 0.80, y: 0.30, size: size) }
                if !compact { replyProps }
                if !compact { thoughtDots }
            }
            .scaleEffect(breathing && !still ? 1.015 : 1, anchor: UnitPoint(x: 0.5, y: 0.92))
            .offset(y: breathing && !still ? -height * 0.01 : 0)
            .animation(still ? nil : AlfredLook.gentle, value: showBook)
            .animation(still ? nil : AlfredLook.gentle, value: showBulb)
        }
    }

    private var lean: some View {
        ZStack(alignment: .topLeading) {
            Image("AlfredBody").resizable().frame(width: size, height: height)
            eye("AlfredEyeL", x: 0.3519, y: 0.3283, w: 0.1019, aspect: 83.0 / 64.0, offset: pose.eyeL)
            eye("AlfredEyeR", x: 0.5494, y: 0.3268, w: 0.1051, aspect: 85.0 / 66.0, offset: pose.eyeR)
            if !compact { MonocleGlint(active: state == .thinking && !still, size: size).alfredPlace(x: 0.496, y: 0.292, size: size) }
        }
        .frame(width: size, height: height, alignment: .topLeading)
        .rotationEffect(.degrees(still ? 0 : pose.rotate), anchor: UnitPoint(x: 0.5, y: 0.88))
        .offset(x: still ? 0 : size * pose.shiftX, y: still ? 0 : size * pose.shiftY)
        .scaleEffect(still ? 1 : pose.scale, anchor: UnitPoint(x: 0.5, y: 0.88))
        .animation(still ? nil : AlfredLook.gentle, value: pose)
    }

    private func eye(_ name: String, x: CGFloat, y: CGFloat, w: CGFloat, aspect: CGFloat, offset: CGSize) -> some View {
        let width = size * w
        let eyeHeight = width * aspect
        let moved = still ? CGSize.zero : offset
        return Image(name)
            .resizable()
            .frame(width: width, height: eyeHeight)
            .scaleEffect(x: (still ? 1 : pose.eyeScale.width), y: (closed ? 0.06 : (still ? 1 : pose.eyeScale.height)))
            .offset(x: width * moved.width, y: eyeHeight * moved.height)
            .offset(x: size * x, y: height * y)
            .animation(still ? nil : AlfredLook.snap, value: moved.width)
            .animation(still ? nil : AlfredLook.snap, value: moved.height)
            .animation(.easeInOut(duration: 0.07), value: closed)
    }

    // MARK: Props

    private var groundShadow: some View {
        Ellipse()
            .fill(RadialGradient(colors: [AlfredLook.shade.opacity(0.45), Color.clear], center: .center, startRadius: 0, endRadius: size * 0.4))
            .frame(width: size * 0.76, height: size * 0.1)
            .blur(radius: 2)
            .offset(x: size * 0.12, y: height * 1.0)
            .opacity(state == .replying ? 0.8 : 1)
    }

    private var showBook: Bool { !compact && (state == .reading || beat == .read) }
    private var showBulb: Bool { beat == .idea && !still }
    private var showEllipsis: Bool { beat == .think && state == .idle && !still }

    private var book: some View {
        HStack(spacing: 1) {
            RoundedRectangle(cornerRadius: 2, style: .continuous).fill(AlfredLook.text)
            RoundedRectangle(cornerRadius: 2, style: .continuous).fill(AlfredLook.text)
        }
        .padding(size * 0.015)
        .background(
            LinearGradient(colors: [AlfredLook.glow, AlfredLook.champagne], startPoint: .leading, endPoint: .trailing),
            in: RoundedRectangle(cornerRadius: 6, style: .continuous))
        .shadow(color: AlfredLook.shade.opacity(0.28), radius: 5, y: 3)
        .frame(width: size * 0.51, height: size * 0.51 / 1.3)
        .rotation3DEffect(.degrees(still ? 0 : -12), axis: (x: 0, y: 1, z: 0))
        .alfredPlace(x: 0.84, y: 0.38, size: size)
        .transition(still ? .opacity : .scale(scale: 0.86, anchor: .leading).combined(with: .opacity))
    }

    private var bulb: some View {
        ZStack {
            Circle().fill(AlfredLook.gold).frame(width: size * 0.16, height: size * 0.16)
            RoundedRectangle(cornerRadius: 2, style: .continuous).fill(AlfredLook.ink3)
                .frame(width: size * 0.08, height: size * 0.025).offset(y: size * 0.1)
        }
        .frame(width: size * 0.225, height: size * 0.26)
        .alfredPlace(x: 0.64, y: -0.15, size: size)
        .transition(.scale(scale: 0.5, anchor: .bottom).combined(with: .opacity))
    }

    private var replyProps: some View {
        ZStack(alignment: .topLeading) {
            Image("AlfredEnvelope").resizable().aspectRatio(232.0 / 215.0, contentMode: .fit)
                .frame(width: size * 0.42)
                .rotationEffect(.degrees(state == .replying ? -4 : -8), anchor: UnitPoint(x: 0.15, y: 0.85))
                .scaleEffect(state == .replying ? 1 : 0.72, anchor: UnitPoint(x: 0.15, y: 0.85))
                .offset(x: size * 0.70 + (state == .replying ? 0 : -size * 0.12), y: height * 0.58 + (state == .replying ? 0 : height * 0.1))
                .opacity(state == .replying ? 1 : 0)
                .animation(still ? .easeOut(duration: 0.01) : AlfredLook.bouncy.delay(0.06), value: state)
            Image("AlfredSparks").resizable().aspectRatio(140.0 / 100.0, contentMode: .fit)
                .frame(width: size * 0.24)
                .scaleEffect(state == .replying ? 1 : 0.8, anchor: UnitPoint(x: 0.2, y: 0.9))
                .offset(x: size * 0.84, y: height * 0.38)
                .opacity(state == .replying ? 1 : 0)
                .animation(still ? .easeOut(duration: 0.01) : AlfredLook.bouncy.delay(0.22), value: state)
        }
        .allowsHitTesting(false)
    }

    private var thoughtDots: some View {
        ZStack(alignment: .topLeading) {
            dot(x: 0.79, y: 0.16, w: 0.081, delay: 0)
            dot(x: 0.89, y: 0.05, w: 0.12, delay: 0.12)
            dot(x: 0.99, y: -0.10, w: 0.17, delay: 0.24)
        }
    }

    private func dot(x: CGFloat, y: CGFloat, w: CGFloat, delay: Double) -> some View {
        let on = state == .thinking
        return Circle()
            .fill(RadialGradient(colors: [AlfredLook.ink, AlfredLook.text, AlfredLook.subtext],
                                 center: UnitPoint(x: 0.34, y: 0.3), startRadius: 0, endRadius: size * w))
            .frame(width: size * w, height: size * w)
            .shadow(color: AlfredLook.shade.opacity(0.3), radius: 3, y: 2)
            .scaleEffect(on ? 1 : 0.6)
            .opacity(on ? 1 : 0)
            .offset(x: size * x, y: height * y)
            .animation(still ? .easeOut(duration: 0.01) : (on ? AlfredLook.bouncy.delay(delay) : AlfredLook.fade), value: on)
    }

    // MARK: Pose

    private struct Pose: Equatable {
        var rotate: Double = 0
        var shiftX: CGFloat = 0
        var shiftY: CGFloat = 0
        var scale: CGFloat = 1
        var eyeL: CGSize = .zero
        var eyeR: CGSize = .zero
        var eyeScale = CGSize(width: 1, height: 1)
    }

    private var pose: Pose {
        var p = Pose()
        switch state {
        case .thinking:
            p.rotate = -6; p.eyeL = CGSize(width: 0.10, height: -0.14); p.eyeR = CGSize(width: 0.08, height: -0.12)
        case .reading:
            p.shiftX = -0.02; p.rotate = 3
        case .replying:
            p.shiftX = -0.015; p.scale = 1.015
        case .listening:
            p.rotate = 3; p.eyeScale = CGSize(width: 1.1, height: 1.1)
            p.eyeL = CGSize(width: 0.04, height: -0.06); p.eyeR = CGSize(width: 0.04, height: -0.06)
        case .idle:
            switch beat {
            case .glance?:
                p.shiftX = 0.01; p.rotate = 2
                p.eyeL = CGSize(width: 0.16, height: 0.04); p.eyeR = p.eyeL
            case .think?:
                p.rotate = -5; p.eyeL = CGSize(width: -0.08, height: -0.16); p.eyeR = CGSize(width: -0.10, height: -0.16)
            case .look?:
                // He looks at you and hops once.
                p.shiftY = -0.04; p.scale = 1.03
                p.eyeL = CGSize(width: 0.02, height: 0.06); p.eyeR = p.eyeL
                p.eyeScale = CGSize(width: 1.1, height: 1.1)
            case .idea?:
                p.eyeScale = CGSize(width: 1.16, height: 1.2)
            case .read?:
                p.shiftX = -0.02; p.rotate = 3
                if let scan { p.eyeL = scan; p.eyeR = scan }
            default: break
            }
        }
        return p
    }

    // MARK: Idle loop

    private var loopKey: String { "\(state == .idle)-\(String(describing: idleMode))" }

    private func startBreathing() {
        guard !breathing, !still else { return }
        withAnimation(.easeInOut(duration: 2.6).repeatForever(autoreverses: true)) { breathing = true }
    }

    private func runIdle() async {
        beat = nil
        guard state == .idle, idleMode != .off else {
            // A tap he could not answer (busy or low power) is not replayed later.
            lookPlayed = lookToken
            return
        }
        // A tap on him: look at you and hop, then carry on with the idle beats. Same task, so nothing races.
        if lookToken != lookPlayed {
            lookPlayed = lookToken
            if !still { await play(.look) }
        }
        var previous: AlfredBeat?
        var wait = idleMode == .blinkOnly ? 2000 : AlfredIdlePlanner.firstBeatMs
        while !Task.isCancelled {
            try? await Task.sleep(for: .milliseconds(wait))
            guard !Task.isCancelled,
                  let next = AlfredIdlePlanner.next(after: previous, mode: idleMode, random: { Double.random(in: 0..<1) })
            else { return }
            previous = next
            await play(next)
            wait = max(300, AlfredIdlePlanner.gapMs(mode: idleMode, random: { Double.random(in: 0..<1) }) - next.holdMs)
        }
    }

    private func play(_ next: AlfredBeat) async {
        if next == .blink {
            closed = true
            try? await Task.sleep(for: .milliseconds(next.holdMs / 2))
            closed = false
            return
        }
        withAnimation(still ? nil : AlfredLook.gentle) { beat = next }
        if next == .read { await scanPage() }
        try? await Task.sleep(for: .milliseconds(next.holdMs))
        withAnimation(still ? nil : AlfredLook.gentle) { beat = nil }
        scan = nil
    }

    /// His eyes read a page: left to right, down a line, back.
    private func scanPage() async {
        try? await Task.sleep(for: .milliseconds(200))
        for step in [CGSize(width: -0.12, height: 0.06), CGSize(width: 0.12, height: 0.06),
                     CGSize(width: -0.12, height: 0.12), CGSize(width: 0.12, height: 0.12), .zero] {
            guard !Task.isCancelled else { return }
            scan = step
            try? await Task.sleep(for: .milliseconds(300))
        }
    }
}
