import Capacitor
import SwiftUI

/// The shell: Capacitor's own view controller, showing the page the app ships with, and the one
/// plugin that page calls.
final class ShellViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(ComputerViewPlugin())
    }
}

struct CapacitorView: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> ShellViewController {
        ShellViewController()
    }

    func updateUIViewController(_ shell: ShellViewController, context: Context) {}
}
