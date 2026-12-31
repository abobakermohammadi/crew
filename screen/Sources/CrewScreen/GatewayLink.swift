// The unix socket to the gateway. The helper only ever connects out, to one fixed path.
import Foundation

final class GatewayLink: @unchecked Sendable {
    private let fd: Int32
    private let writer = DispatchQueue(label: "crew.screen.write")
    private let lock = NSLock()
    private var pending = 0

    var onMessage: (ScreenMessage) -> Void = { _ in }
    var onSealed: (Data) -> Void = { _ in }
    var onClose: () -> Void = {}

    init?(path: String) {
        var info = stat()
        guard lstat(path, &info) == 0, info.st_mode & S_IFMT == S_IFSOCK, info.st_uid == getuid() else { return nil }
        fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { return nil }
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let bytes = Array(path.utf8)
        guard bytes.count < MemoryLayout.size(ofValue: address.sun_path) else { return nil }
        withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: bytes) }
        let ok = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
        var uid = uid_t(), gid = gid_t()
        guard ok == 0, getpeereid(fd, &uid, &gid) == 0, uid == getuid() else { close(fd); return nil }
    }

    func start() {
        let thread = Thread { [self] in
            var reader = HostFrame.Reader()
            var chunk = [UInt8](repeating: 0, count: 16 * 1024)
            while true {
                let n = read(fd, &chunk, chunk.count)
                if n <= 0 { break }
                guard let frames = reader.feed(Data(chunk[0..<n])) else { break }
                for frame in frames {
                    if frame.type == HostFrame.sealed {
                        DispatchQueue.main.async { self.onSealed(frame.payload) }
                    } else if frame.type == HostFrame.json, let message = try? JSONDecoder().decode(ScreenMessage.self, from: frame.payload) {
                        DispatchQueue.main.async { self.onMessage(message) }
                    }
                }
            }
            DispatchQueue.main.async { self.onClose() }
        }
        thread.start()
    }

    func send(_ message: ScreenMessage) {
        guard let data = try? JSONEncoder().encode(message) else { return }
        write(HostFrame.pack(HostFrame.json, data))
    }

    /// False when the gateway is not keeping up: the picture is then dropped, not queued.
    var canTakeVideo: Bool { lock.withLock { pending < 1_500_000 } }

    private let order = NSLock()

    /// Sealing and queueing happen together, so the counters leave in order. Nothing goes out unsealed.
    func sendSealed(_ gate: HostGate, flags: UInt8, seq: UInt32 = 0, body: Data) {
        order.withLock {
            if let data = gate.seal(flags: flags, seq: seq, body) { write(HostFrame.pack(HostFrame.video, data)) }
        }
    }

    private func write(_ data: Data) {
        lock.withLock { pending += data.count }
        writer.async { [self] in
            data.withUnsafeBytes { raw in
                var at = 0
                while at < raw.count {
                    let n = Darwin.write(fd, raw.baseAddress! + at, raw.count - at)
                    if n <= 0 { break }
                    at += n
                }
            }
            lock.withLock { pending -= data.count }
        }
    }

    /// Waits for what is already queued, so a last word arrives before exit.
    func flush() { writer.sync {} }
}
