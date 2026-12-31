import ImageIO
import UIKit

/// Feed pictures, decoded at the size they are shown. At most 40 MB stays in memory.
@MainActor enum FeedImages {
    private static let cache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.totalCostLimit = 40 * 1024 * 1024
        return cache
    }()

    static func clear() { cache.removeAllObjects() }

    static func load(_ id: String, full: Bool, maxPixel: CGFloat) async throws -> UIImage {
        let key = "\(id) \(full) \(Int(maxPixel))" as NSString
        if let image = cache.object(forKey: key) { return image }
        let data = try await AppModel.shared.feedImage(id, full: full)
        guard let image = await decode(data, maxPixel: maxPixel) else { throw CrewError(message: "That picture can't be read.") }
        cache.setObject(image, forKey: key, cost: (image.cgImage?.bytesPerRow ?? 0) * (image.cgImage?.height ?? 0))
        return image
    }

    nonisolated private static func decode(_ data: Data, maxPixel: CGFloat) async -> UIImage? {
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                                        kCGImageSourceCreateThumbnailWithTransform: true,
                                        kCGImageSourceShouldCacheImmediately: true,
                                        kCGImageSourceThumbnailMaxPixelSize: max(1, maxPixel)]
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        return UIImage(cgImage: image)
    }
}

/// Saves made by an earlier build, kept on this iPhone until the Mac has them.
@MainActor enum SavedFeed {
    private static var folder: URL { URL.applicationSupportDirectory.appending(path: "saved-feed") }
    private static var index: URL { folder.appending(path: "items.json") }

    static func items() -> [FeedItem] {
        (try? Data(contentsOf: index)).flatMap { try? JSONDecoder().decode([FeedItem].self, from: $0) } ?? []
    }

    /// Ids come from the gateway, so they never become a path as they are.
    static func imageFile(_ id: String) -> URL {
        folder.appending(path: Data(id.utf8).base64EncodedString().replacingOccurrences(of: "/", with: "_").suffix(120) + ".img")
    }

    static func remove(_ item: FeedItem) {
        try? FileManager.default.removeItem(at: imageFile(item.id))
        let rest = items().filter { $0.id != item.id }
        try? JSONEncoder().encode(rest).write(to: index, options: .completeFileProtectionUntilFirstUserAuthentication)
    }

    static func clear() { try? FileManager.default.removeItem(at: folder) }
}
