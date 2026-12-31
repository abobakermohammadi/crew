import Foundation

/// Parse-checked tests for `AwayAddressRule` and `AwayDiagnosis`.
enum AwayLearningChecks {
    static func samplePairing(urls: [String] = ["https://192.168.1.10:3300"], fp: String = String(repeating: "a", count: 64)) -> Pairing {
        Pairing(v: 1, urls: urls.compactMap(URL.init(string:)), token: String(repeating: "t", count: 32), fp: fp, name: "Mac")
    }

    static func sampleAnswer(
        state: String = "on",
        awayUrl: String? = "https://100.64.10.20:3300",
        fp: String? = String(repeating: "a", count: 64),
        canLearn: Bool = true,
        message: String = "Ready"
    ) -> AwayAnswer {
        AwayAnswer(
            state: state, installed: state != "missing", signedIn: state == "on" || state == "off",
            running: state == "on", computer: state, address: nil, awayUrl: awayUrl, dnsName: nil,
            fp: fp, port: 3300, urls: [], canLearn: canLearn, reason: nil, works: false,
            phoneSeen: nil, message: message, disclaimer: AwayAddressRule.disclaimer,
            computerLink: AwayAddressRule.downloadURL.absoluteString, phoneLinks: nil
        )
    }

    static func verifyAll() -> Bool {
        let valid = AwayAddressRule.validatedAwayURL("https://100.64.10.20:3300") != nil
        let rejectHttp = AwayAddressRule.validatedAwayURL("http://100.64.10.20:3300") == nil
        let rejectLan = AwayAddressRule.validatedAwayURL("https://192.168.1.10:3300") == nil
        let rejectPublic = AwayAddressRule.validatedAwayURL("https://8.8.8.8:3300") == nil
        let rejectLeadingZero = AwayAddressRule.validatedAwayURL("https://100.064.10.20:3300") == nil
        let rejectUser = AwayAddressRule.validatedAwayURL("https://user@100.64.10.20:3300") == nil
        let rejectPath = AwayAddressRule.validatedAwayURL("https://100.64.10.20:3300/evil") == nil
        let rejectQuery = AwayAddressRule.validatedAwayURL("https://100.64.10.20:3300?x=1") == nil

        let current = samplePairing()
        let okLearn = AwayAddressRule.learnedPairing(current: current, answer: sampleAnswer(), overPinnedConnection: true)
        let refusedUnpinned = AwayAddressRule.learnedPairing(current: current, answer: sampleAnswer(), overPinnedConnection: false)
        let refusedBadFP = AwayAddressRule.learnedPairing(current: current, answer: sampleAnswer(fp: String(repeating: "b", count: 64)), overPinnedConnection: true)
        let refusedCannotLearn = AwayAddressRule.learnedPairing(current: current, answer: sampleAnswer(canLearn: false), overPinnedConnection: true)
        let refusedBadURL = AwayAddressRule.learnedPairing(current: current, answer: sampleAnswer(awayUrl: "https://192.168.1.99:3300"), overPinnedConnection: true)

        let works = AwayDiagnosis.diagnose(answer: sampleAnswer(), awayReachable: true, awayCertMismatch: false, hadAwayURL: true) == .works
        let asleep = AwayDiagnosis.diagnose(answer: nil, awayReachable: false, awayCertMismatch: false, hadAwayURL: true) == .computerAsleep
        let phoneOff = AwayDiagnosis.diagnose(answer: sampleAnswer(), awayReachable: false, awayCertMismatch: false, hadAwayURL: true) == .phoneMissingOrOtherAccount
        let computerOff = AwayDiagnosis.diagnose(answer: sampleAnswer(state: "off", canLearn: false), awayReachable: false, awayCertMismatch: false, hadAwayURL: false) == .computerOff

        let updatedOK: Bool
        if case .updated(let next, let url) = okLearn {
            updatedOK = next.fp == current.fp && next.token == current.token && next.urls.contains(url) && next.urls.count == 2
        } else { updatedOK = false }

        let refusedOK: Bool
        if case .refused = refusedUnpinned, case .refused = refusedBadFP, case .refused = refusedCannotLearn, case .refused = refusedBadURL {
            refusedOK = true
        } else { refusedOK = false }

        return valid && rejectHttp && rejectLan && rejectPublic && rejectLeadingZero && rejectUser && rejectPath && rejectQuery
            && updatedOK && refusedOK && works && asleep && phoneOff && computerOff
    }
}
