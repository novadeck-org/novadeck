import Capacitor
import SwiftUI

/// The shell: Capacitor's own view controller, showing the page the app ships with, and the one
/// plugin that page calls.
final class ShellViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(ComputerViewPlugin())
    }
}

/// What the window shows: the shell, and over it the screen of the computer that is open. The
/// two sit side by side in here, so a computer's page is never inside the shell's own view.
final class ShellFrame: UIViewController {
    private let shell = ShellViewController()

    override func viewDidLoad() {
        super.viewDidLoad()
        addChild(shell)
        shell.view.frame = view.bounds
        shell.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(shell.view)
        shell.didMove(toParent: self)
    }

    // The bars and the ways the phone may turn stay the shell's to say, from Capacitor's config.
    override var childForStatusBarStyle: UIViewController? { shell }
    override var childForStatusBarHidden: UIViewController? { shell }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { shell.supportedInterfaceOrientations }
}

struct CapacitorView: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> ShellFrame {
        ShellFrame()
    }

    func updateUIViewController(_ frame: ShellFrame, context: Context) {}
}
