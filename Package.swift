// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "Atelier",
    platforms: [.macOS("14.0")],
    targets: [
        .executableTarget(name: "Atelier", path: "Sources/Atelier")
    ]
)
