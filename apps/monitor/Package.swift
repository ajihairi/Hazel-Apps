// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "HazelMonitor",
    platforms: [
        .macOS(.v14)
    ],
    products: [
        .library(name: "MonitorCore", targets: ["MonitorCore"]),
        .executable(name: "HazelMonitor", targets: ["HazelMonitor"])
    ],
    targets: [
        .target(name: "MonitorCore"),
        .executableTarget(name: "HazelMonitor", dependencies: ["MonitorCore"]),
        .testTarget(name: "MonitorCoreTests", dependencies: ["MonitorCore"])
    ]
)
