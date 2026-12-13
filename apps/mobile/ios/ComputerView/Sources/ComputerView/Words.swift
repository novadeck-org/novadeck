import Foundation

/// The pool's camera and microphone prompts.
enum Words {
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
