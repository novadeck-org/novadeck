import Foundation

/// Every word the native side shows: the strip around a computer's page, and the prompt for the
/// camera and the microphone. `name` is the name the person gave the computer.
enum Words {
    static let backToComputers = "Back to Computers"
    static let allow = "Allow"
    static let dontAllow = "Don't allow"

    static func wants(_ name: String, camera: Bool, mic: Bool) -> String {
        switch (camera, mic) {
        case (true, true): return "\(name) wants to use the camera and the microphone"
        case (true, false): return "\(name) wants to use the camera"
        default: return "\(name) wants to use the microphone"
        }
    }
}
