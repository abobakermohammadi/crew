import Foundation
import Testing
@testable import Crew

/// A pretend home folder in the temporary directory. "Trash" is a folder inside it.
private struct Home {
    let root: URL, trash: URL
    let fm = FileManager.default

    init() throws {
        root = fm.temporaryDirectory.appendingPathComponent("crew-clean-\(UUID().uuidString)").resolvingSymlinksInPath()
        trash = root.appendingPathComponent("trash")
        try fm.createDirectory(at: trash, withIntermediateDirectories: true)
    }

    func file(_ path: String, bytes: Int = 4096) throws {
        let url = root.appendingPathComponent(path)
        try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(repeating: 7, count: bytes).write(to: url)
    }

    func link(_ path: String, to: String) throws {
        let url = root.appendingPathComponent(path)
        try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try fm.createSymbolicLink(at: url, withDestinationURL: root.appendingPathComponent(to))
    }

    func exists(_ path: String) -> Bool { fm.fileExists(atPath: root.appendingPathComponent(path).path) }

    var cleaner: Cleaner {
        let trash = trash
        return Cleaner(home: root, trash: { try FileManager.default.moveItem(at: $0, to: trash.appendingPathComponent($0.lastPathComponent)) })
    }

    func remove() { try? fm.removeItem(at: root) }
}

private let derived = "Library/Developer/Xcode/DerivedData"

@Suite struct CleanList {
    @Test func onlyTheFixedThree() throws {
        let home = try Home()
        defer { home.remove() }
        #expect(CleanItem.allCases.map { home.cleaner.url($0).path.dropFirst(home.root.path.count + 1) }
            == [derived[...], ".npm/_cacache", "Library/Caches/Homebrew"])
    }

    @Test func sizesAndMoves() throws {
        let home = try Home()
        defer { home.remove() }
        try home.file(".npm/_cacache/a/b", bytes: 100_000)
        try home.file(".npm/keep.txt")
        #expect((home.cleaner.size(.npm) ?? 0) >= 100_000)
        #expect(home.cleaner.size(.homebrew) == nil)
        #expect(home.cleaner.clean(.npm, buildRunning: false) == .moved)
        #expect(!home.exists(".npm/_cacache"))
        #expect(home.exists("trash/_cacache/a/b"))
        #expect(home.exists(".npm/keep.txt"))
    }

    @Test func derivedDataWaitsForXcodebuild() throws {
        let home = try Home()
        defer { home.remove() }
        try home.file("\(derived)/x")
        #expect(home.cleaner.clean(.derivedData, buildRunning: true) == .busy)
        #expect(home.exists("\(derived)/x"))
        #expect(home.cleaner.clean(.derivedData, buildRunning: false) == .moved)
    }

    @Test func missingFolderIsNothingToDo() throws {
        let home = try Home()
        defer { home.remove() }
        #expect(home.cleaner.clean(.homebrew, buildRunning: false) == .nothing)
    }
}

@Suite struct Symlinks {
    @Test func aLinkedFolderIsRefused() throws {
        let home = try Home()
        defer { home.remove() }
        try home.file("precious/x")
        try home.link(".npm/_cacache", to: "precious")
        #expect(home.cleaner.size(.npm) == nil)
        #expect(home.cleaner.clean(.npm, buildRunning: false) == .refused)
        #expect(home.exists("precious/x") && home.exists(".npm/_cacache"))
    }

    @Test func aLinkedParentIsRefused() throws {
        let home = try Home()
        defer { home.remove() }
        try home.file("elsewhere/_cacache/x")
        try home.link(".npm", to: "elsewhere")
        #expect(home.cleaner.clean(.npm, buildRunning: false) == .refused)
        #expect(home.exists("elsewhere/_cacache/x"))
    }

    @Test func linksInsideAreNeverFollowed() throws {
        let home = try Home()
        defer { home.remove() }
        try home.file("precious/big", bytes: 2_000_000)
        try home.file(".npm/_cacache/small", bytes: 10)
        try home.link(".npm/_cacache/out", to: "precious")
        #expect((home.cleaner.size(.npm) ?? 0) < 100_000)
        #expect(home.cleaner.clean(.npm, buildRunning: false) == .moved)
        #expect(home.exists("precious/big"))
    }
}
