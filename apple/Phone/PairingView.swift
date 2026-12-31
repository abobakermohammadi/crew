import AVFoundation
import SwiftUI

struct PairingView: View {
    var model = AppModel.shared
    @Environment(\.openURL) private var openURL
    @State private var link = ""
    @State private var scanning = false
    @State private var cameraDenied = false
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                VStack(spacing: 0) {
                    PixelSky().frame(height: 110)
                    Creature(kind: .claude).frame(width: 90, height: 66)
                    GroundLine()
                }
                Text("✻ pair with your Mac").font(Theme.mono(.title3, .bold)).foregroundStyle(Theme.orange)
                    .accessibilityAddTraits(.isHeader)
                VStack(alignment: .leading, spacing: 8) {
                    Text("1. On your Mac, open Crew.")
                    Text("2. Click … at the top right, then Connect iPhone.")
                    Text("3. Scan the code here.")
                    Text("Your iPhone and Mac must reach each other on the network.").foregroundStyle(Theme.dim)
                }
                .crewBox()
                if let mac = model.connectingTo {
                    HStack(spacing: 8) {
                        TerminalSpinner()
                        Text("connecting to \(mac)…")
                    }
                    .foregroundStyle(Theme.yellow)
                    .crewBox(Theme.yellow)
                    Text("This can take 20 seconds.").foregroundStyle(Theme.dim)
                }
                if scanning {
                    QRScanner { code in
                        scanning = false
                        pair(code)
                    }
                    .frame(height: 280)
                    .clipShape(RoundedRectangle(cornerRadius: 8))
                    .accessibilityLabel("Camera. Point it at the QR code.")
                    Button("stop camera") { scanning = false }.buttonStyle(CrewButtonStyle(color: Theme.dim))
                } else {
                    Button("scan the QR code") { Task { await openCamera() } }
                        .buttonStyle(CrewButtonStyle(filled: true)).disabled(busy)
                }
                if cameraDenied {
                    Text("Camera is off for Crew.").foregroundStyle(Theme.yellow)
                    Button("open Settings") {
                        if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                    }
                    .buttonStyle(CrewButtonStyle())
                }
                Text("or paste the crew:// link").foregroundStyle(Theme.dim)
                TextField("crew://pair?d=…", text: $link)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .padding(12).frame(minHeight: 44).crewBox(Theme.dim, padding: 0)
                HStack {
                    PasteButton(payloadType: String.self) { strings in
                        Task { @MainActor in link = strings.first ?? "" }
                    }
                    .tint(Theme.orange)
                    Spacer()
                    Button("pair") { pair(link) }.buttonStyle(CrewButtonStyle()).disabled(link.isEmpty || busy)
                }
                ErrorLine(text: error)
            }
            .font(Theme.mono(.callout))
            .padding()
        }
        .disabled(model.connectingTo != nil)
        .scrollDismissesKeyboard(.interactively)
        .crewScreen()
    }

    private func openCamera() async {
        error = nil
        guard AVCaptureDevice.default(for: .video) != nil else {
            error = "No camera here. Paste the link instead."
            return
        }
        let ok = await AVCaptureDevice.requestAccess(for: .video)
        cameraDenied = !ok
        scanning = ok
    }

    private func pair(_ text: String) {
        guard let pairing = Pairing(link: text) else {
            error = "That is not a Crew pairing code."
            return
        }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do { try await model.pair(pairing) } catch { self.error = error.localizedDescription }
        }
    }
}
