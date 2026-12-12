// swift-tools-version: 5.9
import PackageDescription

// `ComputerView` in plain Swift: the app's list of computers, and each computer's own web view
// (architecture/mobile-rfc.md §3). It imports nothing of Capacitor's.
//
// The files that need UIKit or WebKit compile only where those exist, so `swift test` runs the
// rest anywhere: the origin checks, the navigation policy, the list and its stores, the
// permission answers.
let package = Package(
    name: "ComputerView",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "ComputerView", targets: ["ComputerView"])
    ],
    targets: [
        .target(name: "ComputerView"),
        .testTarget(name: "ComputerViewTests", dependencies: ["ComputerView"]),
    ]
)
