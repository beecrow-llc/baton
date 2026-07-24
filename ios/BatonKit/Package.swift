// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "BatonKit",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "BatonKit", targets: ["BatonKit"])
    ],
    targets: [
        .target(name: "BatonKit"),
        .testTarget(name: "BatonKitTests", dependencies: ["BatonKit"]),
    ]
)
