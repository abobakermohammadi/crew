// One friendly "Use it away from home" page on iPhone.
// Learns the computer's Tailscale address only over the existing pinned connection with the same certificate.
import SwiftUI

struct CleanAway: View {
    var onPairAgain: () -> Void
    @Environment(\.openURL) private var openURL
    var model = AppModel.shared

    @State private var answer: AwayAnswer?
    @State private var diagnosis: AwayDiagnosis?
    @State private var learnedNow = false
    @State private var checking = false
    @State private var showPairConfirm = false

    private var computerDone: Bool {
        answer?.state == "on" && answer?.canLearn == true
    }

    private var works: Bool {
        diagnosis == .works
    }

    private var needsNewCode: Bool {
        if case .needsNewCode = diagnosis { return true }
        return false
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text("At home Crew works on the same Wi-Fi without extra setup. Away from home your phone needs Tailscale.")
                    .font(Dial.text(.callout))
                    .foregroundStyle(Clean.dim)

                Text(AwayAddressRule.disclaimer)
                    .font(Dial.text(.footnote))
                    .foregroundStyle(Clean.dim)

                stepCard(
                    number: 1,
                    done: computerDone,
                    title: "On your computer",
                    detail: computerDetail
                ) {
                    Button(answer?.installed == true ? "Get help on computer" : "Get Tailscale") {
                        openURL(AwayAddressRule.downloadURL)
                    }
                    .buttonStyle(CleanButtonStyle())
                }

                stepCard(
                    number: 2,
                    done: works,
                    title: "On your phone",
                    detail: AwayAddressRule.phoneInstruction
                ) {
                    Button("App Store") {
                        openURL(AwayAddressRule.appStoreURL)
                    }
                    .buttonStyle(CleanButtonStyle())
                }

                stepCard(
                    number: 3,
                    done: works,
                    title: "Check both sides",
                    detail: checking && diagnosis == nil ? "Checking…" : (diagnosis?.message ?? "Tap Check again to test from both sides.")
                ) {
                    VStack(alignment: .leading, spacing: 8) {
                        if learnedNow {
                            Text("Learned your computer’s new address automatically over your home connection — no need to scan again.")
                                .font(Dial.text(.footnote))
                                .foregroundStyle(Clean.dim)
                        }
                        Button(checking ? "Checking…" : "Check again") {
                            Task { await check() }
                        }
                        .buttonStyle(CleanButtonStyle(primary: !works))
                        .disabled(checking)
                        if needsNewCode {
                            Button("Scan new code", role: .destructive) { showPairConfirm = true }
                                .buttonStyle(CleanButtonStyle())
                        }
                    }
                }
            }
            .padding(18)
        }
        .background(Dial.page.ignoresSafeArea())
        .task { await check() }
        .confirmationDialog("Scan a new code from your computer?", isPresented: $showPairConfirm, titleVisibility: .visible) {
            Button("Pair again", role: .destructive) { onPairAgain() }
        }
    }

    private var computerDetail: String {
        guard let answer else { return checking ? "Checking…" : "Make sure your computer is awake and Crew is open." }
        switch answer.state {
        case "missing": return "Not installed on your computer yet."
        case "signed_out": return "Installed. Sign in to Tailscale on your computer."
        case "off": return "Installed, but switched off. Open Tailscale and switch it on."
        case "starting": return "Turning on now…"
        case "on":
            return answer.canLearn ? "Installed, signed in, and on." : "Could not verify your computer’s address. Scan the new code instead."
        default: return "Could not check Tailscale on your computer."
        }
    }

    private func stepCard<Action: View>(number: Int, done: Bool, title: String, detail: String, @ViewBuilder action: () -> Action) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                Image(systemName: done ? "checkmark.circle.fill" : "\(number).circle")
                    .font(.system(size: 20, weight: .semibold))
                    .foregroundStyle(done ? Dial.ink : Clean.dim)
                    .accessibilityHidden(true)
                Text(title).font(Clean.title(.body))
            }
            Text(detail).font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
            action()
        }
        .cleanCard()
        .accessibilityElement(children: .contain)
    }

    private func check() async {
        guard !checking else { return }
        checking = true
        defer { checking = false }

        #if DEBUG
        if model.demo {
            let sample = AwayAnswer(
                state: "on", installed: true, signedIn: true, running: true, computer: "on",
                address: nil, awayUrl: nil, dnsName: nil, fp: nil, port: 3300, urls: [],
                canLearn: true, reason: nil, works: false, phoneSeen: nil,
                message: "Your phone could not reach your computer. Check that Tailscale is switched on on your phone and signed in with the same account as on your computer.",
                disclaimer: AwayAddressRule.disclaimer, computerLink: nil, phoneLinks: nil
            )
            answer = sample
            diagnosis = .phoneMissingOrOtherAccount
            return
        }
        #endif

        guard let client = CrewStore.shared.client else {
            diagnosis = .notAtHomeNoAway
            return
        }

        let hadAway = AwayAddressRule.hasAwayURL(client.pairing)
        let fetched = try? await client.awayStatus()
        answer = fetched

        var learnedRefusal: String?
        var activeClient = client
        var probeTarget: URL?

        if let fetched {
            // Only learn from a response received over this client's pinned TLS connection.
            let result = AwayAddressRule.learnedPairing(current: client.pairing, answer: fetched, overPinnedConnection: true)
            switch result {
            case .updated(let updated, let url):
                if (try? CrewStore.shared.saveLearnedPairing(updated)) != nil {
                    learnedNow = true
                    if let next = CrewStore.shared.client { activeClient = next }
                    probeTarget = url
                } else {
                    learnedRefusal = "Could not save your computer’s new address safely. Scan the new code on your computer."
                }
            case .unchanged:
                if let raw = fetched.awayUrl { probeTarget = AwayAddressRule.validatedAwayURL(raw) }
            case .refused(let reason):
                learnedRefusal = reason
            }
        } else {
            probeTarget = client.pairing.urls.first { AwayAddressRule.validatedAwayURL($0.absoluteString) != nil }
        }

        var awayReachable = false
        var awayCertMismatch = false
        if let target = probeTarget {
            let result = await activeClient.probeAway(url: target)
            awayReachable = (result == .reachable)
            awayCertMismatch = (result == .certMismatch)
        }

        diagnosis = AwayDiagnosis.diagnose(
            answer: fetched,
            awayReachable: awayReachable,
            awayCertMismatch: awayCertMismatch,
            hadAwayURL: hadAway,
            learnedRefusal: learnedRefusal
        )
    }
}
