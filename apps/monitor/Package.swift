// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "HazelMonitor",
    platforms: [
        .macOS(.v14)
    ],
    products: [
        .library(name: "MonitorCore", targets: ["MonitorCore"])
    ],
    targets: [
        .target(name: "MonitorCore"),
        .testTarget(name: "MonitorCoreTests", dependencies: ["MonitorCore"])
    ]
)
