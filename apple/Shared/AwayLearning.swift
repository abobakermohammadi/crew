// Safe away-address learning and diagnosis shared across Apple apps and tests.
// Only learns an address over an existing pinned connection with the exact same certificate,
// and only accepts canonical own Tailscale addresses (never arbitrary hosts or plain HTTP).
import Foundation

struct AwayAnswer: Codable, Equatable, Sendable {
    struct PhoneSeen: Codable, Equatable, Sendable {
        var homeSeen: Bool
        var anyAway: Bool
        var recentAway: Bool
        var homeLast: Double?
        var awayLast: Double?
    }
    struct PhoneLinks: Codable, Equatable, Sendable {
        var ios: String
        var android: String
    }

    var state: String
    var installed: Bool
    var signedIn: Bool
    var running: Bool
    var computer: String
    var address: String?
    var awayUrl: String?
    var dnsName: String?
    var fp: String?
    var port: Int?
    var urls: [String]
    var canLearn: Bool
    var reason: String?
    var works: Bool
    var phoneSeen: PhoneSeen?
    var message: String
    var disclaimer: String?
    var computerLink: String?
    var phoneLinks: PhoneLinks?
}

enum AwayAddressRule {
    static let title = "Use it away from home"
    static let offer = "Not at home? Set this up once, 2 minutes"
    static let disclaimer = "Free for personal use. Tailscale is another company; it connects your own devices, it does not see your chats."
    static let phoneInstruction = "Sign in with the same account as on your computer"
    static let worksText = "Works away from home"
    static let downloadURL = URL(string: "https://tailscale.com/download")!
    static let appStoreURL = URL(string: "https://apps.apple.com/app/tailscale/id1470499037")!
    static let playStoreURL = URL(string: "https://play.google.com/store/apps/details?id=com.tailscale.ipn")!

    /// True only for a canonical dotted-quad address in 100.64.0.0/10 (no leading zeros, no extra text).
    static func isTailscaleHost(_ host: String) -> Bool {
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return false }
        var nums: [Int] = []
        nums.reserveCapacity(4)
        for part in parts {
            guard !part.isEmpty, part.count <= 3, part.allSatisfy({ $0.isASCII && $0.isNumber }) else { return false }
            if part.count > 1, part.first == "0" { return false }
            guard let n = Int(part), (0...255).contains(n) else { return false }
            nums.append(n)
        }
        return nums[0] == 100 && (64...127).contains(nums[1])
    }

    /// Strict HTTPS URL pointing at a Tailscale address only: no userinfo, path, query, or fragment.
    static func validatedAwayURL(_ raw: String) -> URL? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let c = URLComponents(string: trimmed),
              c.scheme?.lowercased() == "https",
              c.user == nil, c.password == nil,
              c.query == nil, c.fragment == nil,
              c.path.isEmpty || c.path == "/",
              let host = c.host, isTailscaleHost(host)
        else { return nil }
        let port = c.port ?? 443
        guard (1...65535).contains(port) else { return nil }
        return URL(string: "https://\(host):\(port)")
    }

    static func hasAwayURL(_ pairing: Pairing) -> Bool {
        pairing.urls.contains { validatedAwayURL($0.absoluteString) != nil }
    }

    enum LearnResult: Equatable {
        case unchanged(Pairing)
        case updated(Pairing, url: URL)
        case refused(String)
    }

    /// Decides whether the phone may learn `answer.awayUrl` from `answer`.
    /// Requires: pinned connection, same certificate fingerprint, `canLearn == true`, valid own address.
    static func learnedPairing(current: Pairing, answer: AwayAnswer, overPinnedConnection: Bool) -> LearnResult {
        guard overPinnedConnection else {
            return .refused("For safety, the new address is only learned over your paired connection at home. Scan the new code instead.")
        }
        guard answer.canLearn else {
            if answer.state == "on" {
                return .refused("Could not safely verify your computer’s address. Scan the new code on your computer.")
            }
            return .refused(answer.message)
        }
        guard let answerFP = answer.fp?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
              answerFP.count == 64,
              answerFP == current.fp.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        else {
            return .refused("Your computer’s certificate changed. Scan the new code on your computer.")
        }
        guard let raw = answer.awayUrl, let url = validatedAwayURL(raw) else {
            return .refused("That address could not be used safely. Scan the new code on your computer.")
        }
        if current.urls.contains(url) { return .unchanged(current) }
        var next = current
        next.urls = current.urls.filter { $0.scheme?.lowercased() == "https" } + [url]
        return .updated(next, url: url)
    }
}

enum AwayDiagnosis: Equatable {
    case works
    case computerAsleep
    case notAtHomeNoAway
    case computerMissing
    case computerSignedOut
    case computerOff
    case computerStarting
    case phoneMissingOrOtherAccount
    case needsNewCode(String)

    var message: String {
        switch self {
        case .works: AwayAddressRule.worksText
        case .computerAsleep: "Your computer did not answer. Check that it is awake and Crew is open."
        case .notAtHomeNoAway: "Not on the same Wi-Fi right now. Set this up once when you are at home with your computer."
        case .computerMissing: "Tailscale is not installed on your computer yet."
        case .computerSignedOut: "Sign in to Tailscale on your computer."
        case .computerOff: "Tailscale is switched off on your computer. Open Tailscale and switch it on."
        case .computerStarting: "Tailscale is still turning on on your computer. Try again in a moment."
        case .phoneMissingOrOtherAccount: "Your phone could not reach your computer. Check that Tailscale is switched on on your phone and signed in with the same account as on your computer."
        case .needsNewCode(let why): why
        }
    }

    static func diagnose(answer: AwayAnswer?, awayReachable: Bool, awayCertMismatch: Bool, hadAwayURL: Bool, learnedRefusal: String? = nil) -> AwayDiagnosis {
        if awayCertMismatch {
            return .needsNewCode("Your computer’s certificate changed. Scan the new code on your computer.")
        }
        guard let answer else {
            return hadAwayURL ? .computerAsleep : .notAtHomeNoAway
        }
        switch answer.state {
        case "missing": return .computerMissing
        case "signed_out": return .computerSignedOut
        case "off": return .computerOff
        case "starting": return .computerStarting
        case "on":
            if let learnedRefusal, !answer.canLearn { return .needsNewCode(learnedRefusal) }
            if !answer.canLearn {
                return .needsNewCode("Could not safely update your phone’s address. Scan the new code on your computer.")
            }
            if awayReachable { return .works }
            return .phoneMissingOrOtherAccount
        default:
            return .needsNewCode("Could not check your computer. Scan the new code if this keeps happening.")
        }
    }
}
