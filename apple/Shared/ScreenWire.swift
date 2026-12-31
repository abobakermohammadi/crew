// The screen protocol and its pure logic. Shared word for word with the Mac helper
// (screen/Sources/CrewScreen/ScreenWire.swift is a link to this file), so no UIKit or AppKit here.
import CoreGraphics
import Foundation

/// One JSON message, in either direction. Positions are 0...1 across the captured display.
struct ScreenMessage: Codable, Equatable, Sendable {
    struct Display: Codable, Equatable, Sendable { var id: Int; var w: Int; var h: Int; var main: Bool }
    var t: String
    var x: Double? = nil
    var y: Double? = nil
    var dx: Double? = nil
    var dy: Double? = nil
    var b: String? = nil          // "left" | "right"
    var n: Int? = nil             // click count
    var key: String? = nil
    var mods: [String]? = nil
    var text: String? = nil
    var w: Int? = nil             // picture size
    var h: Int? = nil
    var id: Int? = nil            // display
    var seq: UInt32? = nil
    var control: Bool? = nil
    var may: Bool? = nil           // Windows PC: this device is allowed to control
    var maxSide: Int? = nil
    var mode: String? = nil        // ticket request
    var code: String? = nil
    var message: String? = nil
    var displays: [Display]? = nil
    var nonce: String? = nil
    var eph: String? = nil         // one-time key agreement key
    var sig: String? = nil
    var pub: String? = nil         // long-term public key, at enrolment
    var commit: String? = nil
}

/// Binary video packets: kind, flags, two spare bytes, sequence number, then the payload.
enum ScreenPacket: Equatable, Sendable {
    case config(width: Int, height: Int, sps: Data, pps: Data)
    /// `data` is H.264 as the encoder makes it: each NAL unit behind a 4 byte length.
    case frame(seq: UInt32, keyframe: Bool, data: Data)

    static let headerSize = 8

    func encoded() -> Data {
        var out = Data()
        func u16(_ v: Int) { out.append(UInt8((v >> 8) & 0xff)); out.append(UInt8(v & 0xff)) }
        switch self {
        case let .config(width, height, sps, pps):
            out.append(contentsOf: [1, 0, 0, 0, 0, 0, 0, 0])
            u16(width); u16(height)
            u16(sps.count); out.append(sps)
            u16(pps.count); out.append(pps)
        case let .frame(seq, keyframe, data):
            out.reserveCapacity(data.count + Self.headerSize)
            out.append(contentsOf: [2, keyframe ? 1 : 0, 0, 0])
            u16(Int(seq >> 16)); u16(Int(seq & 0xffff))
            out.append(data)
        }
        return out
    }

    /// Nil for anything cut short or unknown.
    init?(_ data: Data) {
        let d = Data(data) // rebase indices to zero
        guard d.count >= Self.headerSize else { return nil }
        var at = Self.headerSize
        func u16() -> Int? {
            guard at + 2 <= d.count else { return nil }
            defer { at += 2 }
            return Int(d[at]) << 8 | Int(d[at + 1])
        }
        func blob() -> Data? {
            guard let n = u16(), n > 0, at + n <= d.count else { return nil }
            defer { at += n }
            return d.subdata(in: at..<at + n)
        }
        switch d[0] {
        case 1:
            guard let w = u16(), let h = u16(), w > 0, h > 0, let sps = blob(), let pps = blob(), at == d.count else { return nil }
            self = .config(width: w, height: h, sps: sps, pps: pps)
        case 2:
            guard d.count > Self.headerSize else { return nil }
            let seq = d[4..<8].reduce(UInt32(0)) { $0 << 8 | UInt32($1) }
            self = .frame(seq: seq, keyframe: d[1] & 1 == 1, data: d.subdata(in: Self.headerSize..<d.count))
        default:
            return nil
        }
    }
}

/// Key names on the wire, and the Mac's virtual key codes for them (US layout).
enum ScreenKeys {
    static let modifiers = ["ctrl", "alt", "shift", "cmd"]
    static let modifierCodes: [String: UInt16] = ["cmd": 55, "shift": 56, "alt": 58, "ctrl": 59]
    static let codes: [String: UInt16] = {
        var m: [String: UInt16] = [
            "return": 36, "tab": 48, "space": 49, "delete": 51, "esc": 53, "forwarddelete": 117,
            "left": 123, "right": 124, "down": 125, "up": 126,
            "home": 115, "end": 119, "pageup": 116, "pagedown": 121,
            "=": 24, "-": 27, "]": 30, "[": 33, "'": 39, ";": 41, "\\": 42, ",": 43, "/": 44, ".": 47, "`": 50,
        ]
        let letters: [UInt16] = [0, 11, 8, 2, 14, 3, 5, 4, 34, 38, 40, 37, 46, 45, 31, 35, 12, 15, 1, 17, 32, 9, 13, 7, 16, 6]
        for (i, c) in "abcdefghijklmnopqrstuvwxyz".enumerated() { m[String(c)] = letters[i] }
        let digits: [UInt16] = [29, 18, 19, 20, 21, 23, 22, 26, 28, 25]
        for (i, code) in digits.enumerated() { m[String(i)] = code }
        return m
    }()
    private static let shifted: [String: String] = [
        "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9", ")": "0",
        "_": "-", "+": "=", "{": "[", "}": "]", "|": "\\", ":": ";", "\"": "'", "<": ",", ">": ".", "?": "/", "~": "`",
    ]

    /// The key code, and whether Shift is part of the character.
    static func resolve(_ name: String) -> (code: UInt16, shift: Bool)? {
        if let code = codes[name] { return (code, false) }
        if let base = shifted[name], let code = codes[base] { return (code, true) }
        if name.count == 1, name != name.lowercased(), let code = codes[name.lowercased()] { return (code, true) }
        return nil
    }
}

/// One line is typed. Line breaks and tabs would act as Return and Tab, so those go through the clipboard.
enum ScreenPaste {
    static func shouldType(_ text: String) -> Bool { !text.contains { $0.isNewline || $0 == "\t" } }

    /// Splits for typing without cutting a character in two. Each piece is at most `size` UTF-16 units
    /// unless a single character is longer than that.
    static func chunks(_ text: String, size: Int = 20) -> [[UInt16]] {
        var out: [[UInt16]] = []
        var piece: [UInt16] = []
        for c in text {
            let units = Array(String(c).utf16)
            if !piece.isEmpty, piece.count + units.count > size { out.append(piece); piece = [] }
            piece += units
        }
        if !piece.isEmpty { out.append(piece) }
        return out
    }
}

/// Where the picture sits in the view: fitted, then zoomed and moved.
struct ScreenViewport: Equatable, Sendable {
    static let maxZoom: CGFloat = 6
    var view: CGSize = .zero
    var content: CGSize = .zero
    private(set) var zoom: CGFloat = 1
    private(set) var offset: CGSize = .zero   // of the picture's centre from the view's centre

    private var fitted: CGSize {
        guard view.width > 0, view.height > 0, content.width > 0, content.height > 0 else { return .zero }
        let s = min(view.width / content.width, view.height / content.height)
        return CGSize(width: content.width * s, height: content.height * s)
    }

    var rect: CGRect {
        let w = fitted.width * zoom, h = fitted.height * zoom
        return CGRect(x: (view.width - w) / 2 + offset.width, y: (view.height - h) / 2 + offset.height, width: w, height: h)
    }

    /// The display position under a point of the view; nil outside the picture unless clamped.
    func normalized(_ p: CGPoint, clamp: Bool = false) -> CGPoint? {
        let r = rect
        guard r.width > 0, r.height > 0 else { return nil }
        if !clamp, !r.contains(p) { return nil }
        return CGPoint(x: min(1, max(0, (p.x - r.minX) / r.width)), y: min(1, max(0, (p.y - r.minY) / r.height)))
    }

    func point(_ n: CGPoint) -> CGPoint {
        CGPoint(x: rect.minX + n.x * rect.width, y: rect.minY + n.y * rect.height)
    }

    mutating func resize(view: CGSize, content: CGSize) {
        // Keep the same part of the screen in the middle through a rotation or the keyboard.
        let centre = normalized(CGPoint(x: self.view.width / 2, y: self.view.height / 2), clamp: true)
        self.view = view
        self.content = content
        if let centre, zoom > 1 { show(centre, centred: true) } else { settle() }
    }

    /// Zoom around a point of the view, which stays put.
    mutating func zoom(by factor: CGFloat, around p: CGPoint) {
        guard let n = normalized(p, clamp: true), factor.isFinite, factor > 0 else { return }
        zoom = min(Self.maxZoom, max(1, zoom * factor))
        let now = point(n)
        offset.width += p.x - now.x
        offset.height += p.y - now.y
        settle()
    }

    mutating func pan(by d: CGSize) {
        offset.width += d.width
        offset.height += d.height
        settle()
    }

    mutating func reset() {
        zoom = 1
        offset = .zero
    }

    /// Brings a display position into view: centred, or only as far as needed to clear the margin.
    mutating func show(_ n: CGPoint, centred: Bool = false, margin: CGFloat = 48) {
        let p = point(n)
        if centred {
            offset.width += view.width / 2 - p.x
            offset.height += view.height / 2 - p.y
        } else {
            let mx = min(margin, view.width / 2), my = min(margin, view.height / 2)
            offset.width += min(max(p.x, mx), view.width - mx) - p.x
            offset.height += min(max(p.y, my), view.height - my) - p.y
        }
        settle()
    }

    // Never let the picture drift away: centred when smaller than the view, edges held when larger.
    private mutating func settle() {
        let w = fitted.width * zoom, h = fitted.height * zoom
        let x = max(0, (w - view.width) / 2), y = max(0, (h - view.height) / 2)
        offset = CGSize(width: min(x, max(-x, offset.width)), height: min(y, max(-y, offset.height)))
    }
}
