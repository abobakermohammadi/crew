import Foundation

/// The rules of "turn to allow", with no UI so they can be checked with scripted crown values.
struct TurnLock {
    /// Crown units for a full turn, and the most one sample may add, so a flick can't fill it.
    static let full = 24.0, most = 3.0
    private(set) var progress = 0.0 // 0...1
    private var turned = 0.0
    private var last: Double?
    private var lastMove: TimeInterval
    private var armed = false
    private var fired = false

    init(now: TimeInterval) { lastMove = now }

    /// True exactly once, when the turn completes.
    mutating func turn(to value: Double, now: TimeInterval) -> Bool {
        let quiet = now - lastMove
        defer { last = value; lastMove = now }
        guard !fired else { return false }
        // A crown already spinning when this appeared never counts: it has to rest first.
        if !armed {
            guard quiet >= 0.4 else { return false }
            armed = true
            if last == nil { last = value - 1 }
        }
        if quiet > 2 { turned = 0 }
        turned = min(Self.full, max(0, turned + max(-Self.most, min(Self.most, value - (last ?? value)))))
        progress = turned / Self.full
        fired = turned >= Self.full
        return fired
    }

    /// Two seconds without turning empties the blocks.
    mutating func rest(now: TimeInterval) {
        guard !fired, now - lastMove >= 2 else { return }
        turned = 0
        progress = 0
    }
}
