import Foundation

/// The whole list of what "clean" may touch: folders that are rebuilt by themselves.
enum CleanItem: String, CaseIterable, Sendable, Identifiable {
    case derivedData, npm, homebrew

    public var id: String { rawValue }
    public var title: String {
        switch self {
        case .derivedData: "Xcode leftovers"
        case .npm: "npm cache"
        case .homebrew: "Homebrew cache"
        }
    }
    var path: String {
        switch self {
        case .derivedData: "Library/Developer/Xcode/DerivedData"
        case .npm: ".npm/_cacache"
        case .homebrew: "Library/Caches/Homebrew"
        }
    }
}

enum CleanResult: Equatable, Sendable {
    case moved, nothing, busy, refused
    case failed(String)
}

/// Moves to the Trash, never deletes.
struct Cleaner: Sendable {
    let home: URL
    let trash: @Sendable (URL) throws -> Void

    public init(home: URL = FileManager.default.homeDirectoryForCurrentUser,
                trash: @escaping @Sendable (URL) throws -> Void = { try FileManager.default.trashItem(at: $0, resultingItemURL: nil) }) {
        (self.home, self.trash) = (home.resolvingSymlinksInPath(), trash)
    }

    public func url(_ item: CleanItem) -> URL { home.appendingPathComponent(item.path) }

    private enum Folder { case missing, linked, real }

    /// Real means a directory with no symlink anywhere between home and it.
    private func folder(_ item: CleanItem) -> Folder {
        var url = home
        for part in item.path.split(separator: "/") {
            url.appendPathComponent(String(part))
            var info = stat()
            guard lstat(url.path, &info) == 0 else { return .missing }
            guard info.st_mode & S_IFMT == S_IFDIR else { return .linked }
        }
        return .real
    }

    /// Bytes on disk, or nil when there is nothing that may be cleaned. Links are not followed.
    public func size(_ item: CleanItem) -> UInt64? {
        guard folder(item) == .real else { return nil }
        let keys: Set<URLResourceKey> = [.isRegularFileKey, .totalFileAllocatedSizeKey]
        let files = FileManager.default.enumerator(at: url(item), includingPropertiesForKeys: Array(keys))
        var total: UInt64 = 0
        while let file = files?.nextObject() as? URL {
            if Task.isCancelled { return nil }
            guard let v = try? file.resourceValues(forKeys: keys), v.isRegularFile == true else { continue }
            total += UInt64(v.totalFileAllocatedSize ?? 0)
        }
        return total
    }

    public func clean(_ item: CleanItem, buildRunning: Bool) -> CleanResult {
        switch folder(item) {
        case .missing: return .nothing
        case .linked: return .refused
        case .real: break
        }
        if item == .derivedData && buildRunning { return .busy }
        do { try trash(url(item)) } catch { return .failed(error.localizedDescription) }
        return .moved
    }
}
