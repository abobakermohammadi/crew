import AVFoundation
import CoreTransferable
import CryptoKit
import ImageIO
import Observation
import UniformTypeIdentifiers

/// One thing being sent to Chief. Lives outside the screen, so leaving it does not stop the upload.
@MainActor @Observable final class ChiefUpload {
    static let shared = ChiefUpload()
    /// The gateway's limit.
    static let maxBytes = 50 * 1024 * 1024
    static let maxSeconds = 180.0

    enum Phase: Equatable { case empty, preparing, ready, sending(Double), failed(String), sent }
    struct Item: Equatable {
        var label: String
        /// Kept across retries of this item.
        var id = UUID()
        var file: URL?
        var type = ""
        var link: String?
        var bytes = 0
    }

    private(set) var phase = Phase.empty
    private(set) var item: Item?
    @ObservationIgnored private var work: Task<Void, Never>?

    /// Also cancels whatever is running.
    func clear() {
        work?.cancel()
        work = nil
        if let file = item?.file { try? FileManager.default.removeItem(at: file) }
        item = nil
        phase = .empty
    }

    func link(_ text: String) {
        clear()
        guard let url = URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
              url.scheme == "https" || url.scheme == "http", let host = url.host() else {
            phase = .failed("That is not a web address.")
            return
        }
        item = Item(label: "link · \(host)", link: url.absoluteString)
        phase = .ready
    }

    /// Takes a copy of a picked file and makes it small enough. `source` returns a file we may delete.
    func prepare(_ source: @escaping @MainActor () async throws -> URL) {
        clear()
        phase = .preparing
        work = Task {
            var original: URL?
            do {
                let file = try await source()
                original = file
                let ready = try await Self.shrink(file)
                if ready.file != file { try? FileManager.default.removeItem(at: file) }
                try Task.checkCancellation()
                item = ready
                if ready.bytes > Self.maxBytes {
                    phase = .failed("Too big: \(Self.size(ready.bytes)). Chief takes up to \(Self.size(Self.maxBytes)).")
                } else {
                    phase = .ready
                }
            } catch {
                if let original { try? FileManager.default.removeItem(at: original) }
                if !Task.isCancelled { phase = .failed(error.localizedDescription) }
            }
        }
    }

    func send(note: String) {
        guard let item, item.bytes <= Self.maxBytes else { return }
        if AppModel.shared.demo { phase = .sent; return }
        phase = .sending(0)
        work = Task {
            do {
                guard let client = CrewStore.shared.client else { throw CrewError(message: "Not paired with your Mac.") }
                if let link = item.link {
                    try await client.chiefLink(link, note: note)
                } else if let file = item.file {
                    try await MediaUpload.send(file, type: item.type, note: note, id: item.id, pairing: client.pairing) { done in
                        Task { @MainActor in
                            if case .sending = ChiefUpload.shared.phase { ChiefUpload.shared.phase = .sending(done) }
                        }
                    }
                    try? FileManager.default.removeItem(at: file)
                }
                try Task.checkCancellation()
                phase = .sent
            } catch {
                if !Task.isCancelled { phase = .failed(error.localizedDescription) }
            }
        }
    }

    nonisolated static func size(_ bytes: Int) -> String {
        ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file)
    }

    nonisolated private static func temporary(_ ext: String) -> URL {
        URL.temporaryDirectory.appending(path: "chief-\(UUID().uuidString).\(ext)")
    }

    /// Videos become 720p MP4, pictures a 2048 px JPEG, sound goes as it is.
    nonisolated private static func shrink(_ file: URL) async throws -> Item {
        let refusal = CrewError(message: "Chief takes pictures, videos and recordings only.")
        guard let kind = UTType(filenameExtension: file.pathExtension) else { throw refusal }
        func made(_ url: URL, _ type: String, _ label: String) -> Item {
            let bytes = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
            return Item(label: label, file: url, type: type, bytes: bytes)
        }
        if kind.conforms(to: .movie) {
            let asset = AVURLAsset(url: file)
            let seconds = try await asset.load(.duration).seconds
            guard seconds <= maxSecondsAllowed else { throw CrewError(message: "That video is over 3 minutes. Trim it first.") }
            guard let export = AVAssetExportSession(asset: asset, presetName: AVAssetExportPreset1280x720) else {
                throw CrewError(message: "That video can't be made smaller.")
            }
            let out = temporary("mp4")
            do { try await export.export(to: out, as: .mp4) } catch {
                try? FileManager.default.removeItem(at: out)
                throw error
            }
            let whole = Int(seconds.rounded())
            return made(out, "video/mp4", "video · \(whole / 60):\(String(format: "%02d", whole % 60))")
        }
        if kind.conforms(to: .image) {
            let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                                            kCGImageSourceCreateThumbnailWithTransform: true,
                                            kCGImageSourceThumbnailMaxPixelSize: 2048]
            let out = temporary("jpg")
            guard let source = CGImageSourceCreateWithURL(file as CFURL, nil),
                  let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
                  let target = CGImageDestinationCreateWithURL(out as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
                throw CrewError(message: "That picture can't be read.")
            }
            CGImageDestinationAddImage(target, image, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
            guard CGImageDestinationFinalize(target) else { throw CrewError(message: "That picture can't be read.") }
            return made(out, "image/jpeg", "photo")
        }
        if kind.conforms(to: .audio), let type = kind.preferredMIMEType { return made(file, type, "recording") }
        throw refusal
    }

    nonisolated private static var maxSecondsAllowed: Double { 180 }
}

/// A picked photo or video, copied out of the library. Needs no permission.
struct PickedMedia: Transferable {
    var url: URL
    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .movie) { try Self(copying: $0.file) }
        FileRepresentation(importedContentType: .image) { try Self(copying: $0.file) }
    }
    init(copying file: URL) throws {
        url = URL.temporaryDirectory.appending(path: "picked-\(UUID().uuidString).\(file.pathExtension)")
        try FileManager.default.copyItem(at: file, to: url)
    }
}

/// Streams a file to `/v1/chief/media` with progress, pinned to the paired certificate like `GatewayClient`.
private final class MediaUpload: NSObject, URLSessionTaskDelegate, Sendable {
    private let fingerprint: String
    private let progress: @Sendable (Double) -> Void
    private init(fingerprint: String, progress: @escaping @Sendable (Double) -> Void) {
        self.fingerprint = fingerprint.lowercased()
        self.progress = progress
    }

    private struct Failure: Decodable { var error: String }

    static func send(_ file: URL, type: String, note: String, id: UUID, pairing: Pairing,
                     progress: @escaping @Sendable (Double) -> Void) async throws {
        let delegate = MediaUpload(fingerprint: pairing.fp, progress: progress)
        let session = URLSession(configuration: .ephemeral, delegate: delegate, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        var last: Error = CrewError(message: "Can't reach your Mac.")
        for base in pairing.urls where base.scheme == "https" {
            var url = base.appending(path: "v1/chief/media")
            url.append(queryItems: [.init(name: "text", value: String(note.prefix(1000))), .init(name: "requestId", value: id.uuidString)])
            var request = URLRequest(url: url, timeoutInterval: 120)
            request.httpMethod = "POST"
            request.setValue(pairing.token, forHTTPHeaderField: "X-Crew-Token")
            request.setValue(type, forHTTPHeaderField: "Content-Type")
            do {
                let (data, response) = try await session.upload(for: request, fromFile: file)
                let code = (response as? HTTPURLResponse)?.statusCode ?? 0
                guard (200..<300).contains(code) else {
                    throw CrewError(message: (try? JSONDecoder().decode(Failure.self, from: data))?.error
                                    ?? "Your Mac answered with error \(code).")
                }
                return
            } catch let error as URLError {
                try Task.checkCancellation()
                last = CrewError(message: "The upload broke off. \(error.localizedDescription)")
                // Only try another address if this one surely never got it.
                guard [.cannotConnectToHost, .cannotFindHost, .dnsLookupFailed].contains(error.code) else { break }
            }
        }
        throw last
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust,
              let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first,
              SHA256.hash(data: SecCertificateCopyData(leaf) as Data).map({ String(format: "%02x", $0) }).joined() == fingerprint
        else { return completionHandler(.cancelAuthenticationChallenge, nil) }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64,
                    totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        if totalBytesExpectedToSend > 0 { progress(Double(totalBytesSent) / Double(totalBytesExpectedToSend)) }
    }
}
