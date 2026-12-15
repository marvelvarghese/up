// swift-tools-version:5.9
// The mesh's relay in Swift (up-mesh MS-13): what an iPhone does for the mesh
// while Up is off screen and the page is suspended. A port of the relay half
// of packages/mesh; the app links the library, the tests and the interop peer
// run on a Mac.
import PackageDescription

let package = Package(
    name: "UpMeshCore",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [
        .library(name: "UpMeshCore", targets: ["UpMeshCore"]),
        .executable(name: "upmesh-peer", targets: ["upmesh-peer"]),
    ],
    targets: [
        .target(name: "UpMeshCore"),
        .executableTarget(name: "upmesh-peer", dependencies: ["UpMeshCore"]),
        .testTarget(name: "UpMeshCoreTests", dependencies: ["UpMeshCore"]),
    ]
)
