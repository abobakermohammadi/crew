// swift-tools-version: 5.9
import PackageDescription

let package = Package(
  name: "Crew", platforms: [.macOS(.v14)],
  dependencies: [.package(path: "Vendor/SwiftTerm")],
  targets: [
    .executableTarget(name: "Crew", dependencies: [.product(name: "SwiftTerm", package: "SwiftTerm")], path: "Sources"),
    .testTarget(name: "DesktopTests", dependencies: ["Crew"], path: "Tests", exclude: ["Fixtures"]),
  ])
