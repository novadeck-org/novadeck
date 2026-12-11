import Capacitor
import UIKit
import WebKit

// The shell's stand-in: Capacitor's own view controller, loading App/public from the bundle at
// capacitor://localhost, with one plugin the page calls. This is the positive control for
// "the Capacitor bridge works with the WKAppBoundDomains key present" (mobile-rfc, M2a).
//
// Nothing else in the harness imports Capacitor: the computer view is plain WebKit.

/// What native code saw of the bridge. The tests read this, never the page. Main thread only.
final class BridgeLog {
    var echoCalls = 0
    var reportCalls = 0
    var nonce = UUID().uuidString
    var reportedNonce: String?

    var roundTrip: Bool { echoCalls > 0 && reportedNonce == nonce }
}

@objc(ProbeEchoPlugin)
final class ProbeEchoPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ProbeEchoPlugin"
    let jsName = "ProbeEcho"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "echo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "report", returnType: CAPPluginReturnPromise),
    ]

    var log: BridgeLog?

    @objc func echo(_ call: CAPPluginCall) {
        let value = call.getString("value") ?? ""
        DispatchQueue.main.async {
            self.log?.echoCalls += 1
            call.resolve(["value": value, "nonce": self.log?.nonce ?? ""])
        }
    }

    @objc func report(_ call: CAPPluginCall) {
        let nonce = call.getString("nonce") ?? ""
        DispatchQueue.main.async {
            self.log?.reportCalls += 1
            self.log?.reportedNonce = nonce
            call.resolve()
        }
    }
}

final class ShellViewController: CAPBridgeViewController {
    var limitsToAppBound = true
    let log = BridgeLog()

    override func instanceDescriptor() -> InstanceDescriptor {
        let descriptor = super.instanceDescriptor()
        descriptor.limitsNavigationsToAppBoundDomains = limitsToAppBound
        return descriptor
    }

    override func capacitorDidLoad() {
        let plugin = ProbeEchoPlugin()
        plugin.log = log
        bridge?.registerPluginInstance(plugin)
    }
}

/// The shell as the tests use it, with no Capacitor type in sight.
@MainActor
final class CapacitorShell {
    private let controller: ShellViewController

    init(limitsToAppBound: Bool, in parent: UIViewController) {
        controller = ShellViewController()
        controller.limitsToAppBound = limitsToAppBound
        parent.addChild(controller)
        controller.view.frame = CGRect(x: 0, y: 0, width: 320, height: 240)
        parent.view.addSubview(controller.view)
        controller.didMove(toParent: parent)
    }

    var log: BridgeLog { controller.log }
    var title: String? { controller.webView?.title }
    var url: String? { controller.webView?.url?.absoluteString }
    var limits: Bool { controller.webView?.configuration.limitsNavigationsToAppBoundDomains ?? false }

    func close() {
        controller.willMove(toParent: nil)
        controller.view.removeFromSuperview()
        controller.removeFromParent()
    }
}
