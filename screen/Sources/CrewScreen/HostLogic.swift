// Pure logic of the Mac helper, kept apart so it can be tested without capturing anything.
import CoreGraphics
import Foundation

/// The capture size: the display's shape, its long side no more than asked, even numbers.
func captureSize(pixels: CGSize, maxSide: Int) -> (width: Int, height: Int) {
    let long = max(pixels.width, pixels.height)
    guard long > 0 else { return (2, 2) }
    let s = min(1, CGFloat(min(1920, max(960, maxSide))) / long)
    func even(_ v: CGFloat) -> Int { max(2, Int((v * s).rounded()) & ~1) }
    return (even(pixels.width), even(pixels.height))
}

/// A display position to global screen points, never spilling onto the neighbouring display.
func globalPoint(x: Double, y: Double, in bounds: CGRect) -> CGPoint {
    func unit(_ v: Double) -> CGFloat { v.isFinite ? CGFloat(min(1, max(0, v))) : 0 }
    return CGPoint(x: min(bounds.minX + unit(x) * bounds.width, bounds.maxX - 1),
                   y: min(bounds.minY + unit(y) * bounds.height, bounds.maxY - 1))
}

/// Halves quickly when the link is slow, creeps back up when it has been quiet.
struct BitrateController {
    static let floor = 250_000
    static let ceiling = 4_000_000
    private(set) var bitrate = 2_000_000
    private var lastSlow = Date.distantPast
    private var lastRaise = Date.distantPast

    mutating func slow(now: Date = Date()) -> Int {
        if now.timeIntervalSince(lastSlow) >= 0.9 { bitrate = max(Self.floor, bitrate * 6 / 10) }
        lastSlow = now
        return bitrate
    }

    /// The new rate, or nil when nothing changes.
    mutating func tick(now: Date = Date()) -> Int? {
        guard bitrate < Self.ceiling, now.timeIntervalSince(lastSlow) >= 5, now.timeIntervalSince(lastRaise) >= 3 else { return nil }
        lastRaise = now
        bitrate = min(Self.ceiling, bitrate * 115 / 100)
        return bitrate
    }
}

/// Frames on the unix socket: 4 byte length, 1 byte type, payload.
enum HostFrame {
    static let json: UInt8 = 1
    static let video: UInt8 = 2   // sealed bytes for the phone
    static let sealed: UInt8 = 3  // sealed bytes from the phone

    static func pack(_ type: UInt8, _ payload: Data) -> Data {
        var n = UInt32(payload.count + 1).bigEndian
        var out = withUnsafeBytes(of: &n) { Data($0) }
        out.append(type)
        out.append(payload)
        return out
    }

    struct Reader {
        var limit = 256 * 1024
        private var buffer = Data()
        init(limit: Int = 256 * 1024) { self.limit = limit }

        /// Nil means the stream is broken and the connection should close.
        mutating func feed(_ data: Data) -> [(type: UInt8, payload: Data)]? {
            buffer.append(data)
            var out: [(UInt8, Data)] = []
            while buffer.count >= 4 {
                let n = buffer.prefix(4).reduce(0) { $0 << 8 | Int($1) }
                guard n >= 1, n <= limit else { return nil }
                guard buffer.count >= n + 4 else { break }
                let start = buffer.startIndex
                out.append((buffer[start + 4], buffer.subdata(in: start + 5..<start + 4 + n)))
                buffer.removeSubrange(start..<start + 4 + n)
            }
            return out
        }
    }
}
