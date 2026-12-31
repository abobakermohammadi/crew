import Foundation

/// Alfred, the bot of the clean style on iPhone, watch and Mac. His states and idle beats, ported from the
/// owner's earlier app (see THIRD_PARTY.md). Only the character: platform-free, no chat or trading code.
enum AlfredState: String, CaseIterable, Sendable {
    /// Waiting. Breathing, blinking and the idle beats run.
    case idle
    /// Leans back, eyes up and to the side, a monocle glint sweeps, three thought dots pop in.
    case thinking
    /// A small book opens beside him and he leans toward it.
    case reading
    /// Presents the envelope with a bounce and a spark.
    case replying
    /// The mic is open: leans in, eyes wide, sound dots ripple.
    case listening

    var label: String {
        switch self {
        case .idle: return "Alfred is waiting"
        case .thinking: return "Alfred is thinking"
        case .reading: return "Alfred is reading a source"
        case .replying: return "Alfred is replying with a message"
        case .listening: return "Alfred is listening"
        }
    }
}

/// One-off poses while idle. `look` is the tap response: he looks at you and hops once.
enum AlfredBeat: String, CaseIterable, Sendable {
    case blink, glance, think, idea, read, look

    /// How long the pose is held before it goes back to rest (milliseconds).
    var holdMs: Int {
        switch self {
        case .blink: return 150
        case .glance: return 1100
        case .think: return 1500
        case .idea: return 1400
        case .read: return 2400
        case .look: return 800
        }
    }
}

enum AlfredIdleMode: Sendable {
    /// Reduced motion: a calm blink now and then, nothing else.
    case blinkOnly
    case small
    case full
    /// Low power: nothing at all.
    case off
}

/// Picks the next idle beat and the wait before it. Pure, so the rhythm is tested with a fixed random source.
enum AlfredIdlePlanner {
    static let firstBeatMs = 1200

    static func pool(_ mode: AlfredIdleMode) -> [AlfredBeat] {
        switch mode {
        case .full: return [.blink, .blink, .glance, .think, .idea, .read]
        case .small: return [.blink, .blink, .glance]
        case .blinkOnly: return [.blink]
        case .off: return []
        }
    }

    /// Never the beat that just ran (unless it is the only choice). `random` returns 0..<1.
    static func next(after previous: AlfredBeat?, mode: AlfredIdleMode, random: () -> Double) -> AlfredBeat? {
        let all = pool(mode)
        guard !all.isEmpty else { return nil }
        let others = all.filter { $0 != previous }
        let choices = others.isEmpty ? all : others
        return choices[min(choices.count - 1, Int(random() * Double(choices.count)))]
    }

    /// Between beats: 2.5 to 4 s; reduced motion 5 to 8 s.
    static func gapMs(mode: AlfredIdleMode, random: () -> Double) -> Int {
        mode == .blinkOnly ? Int(5000 + random() * 3000) : Int(2500 + random() * 1500)
    }
}
