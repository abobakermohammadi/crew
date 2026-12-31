// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "CrewScreen",
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(name: "CrewScreen"),
        .testTarget(name: "CrewScreenTests", dependencies: ["CrewScreen"]),
    ]
)
