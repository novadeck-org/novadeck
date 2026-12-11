import UIKit
import WebKit

/// A computer's view: one `WKWebView` on its own data store, limited to app-bound domains, with
/// the app's user-agent token. Plain WebKit, no Capacitor (mobile-rfc §3).
///
/// Native code here never injects or evaluates script and never reads the page's storage. The
/// tests learn what a page did from its title.
@MainActor
final class ComputerView: NSObject, WKNavigationDelegate {
    enum Store {
        case identifier(UUID)
        case standard
    }

    let origin: Origin
    let webView: WKWebView
    let channel: Channel?
    private(set) var failures: [String] = []
    private(set) var finished = 0
    private(set) var terminations = 0

    init(store: Store, origin: Origin, limitsToAppBound: Bool, installChannel: Bool = false, in parent: UIView) {
        let configuration = WKWebViewConfiguration()
        switch store {
        case .identifier(let id):
            configuration.websiteDataStore = WKWebsiteDataStore(forIdentifier: id)
        case .standard:
            configuration.websiteDataStore = WKWebsiteDataStore.default()
        }
        configuration.limitsNavigationsToAppBoundDomains = limitsToAppBound
        let base = configuration.applicationNameForUserAgent ?? "Mobile/15E148"
        configuration.applicationNameForUserAgent = "\(base) NovadeckApp/1"

        let channel = installChannel ? Channel(canonical: origin) : nil
        if let channel {
            configuration.userContentController.addScriptMessageHandler(channel, contentWorld: .page, name: Channel.name)
        }

        self.origin = origin
        self.channel = channel
        self.webView = WKWebView(frame: CGRect(x: 0, y: 240, width: 320, height: 320), configuration: configuration)
        super.init()
        channel?.webView = webView
        webView.navigationDelegate = self
        parent.addSubview(webView)
    }

    func load(_ url: URL) {
        failures.removeAll()
        webView.load(URLRequest(url: url))
    }

    /// Closes the view. The store can be removed only once every view on it is released, so the
    /// caller must also drop its reference.
    func close() {
        webView.stopLoading()
        webView.navigationDelegate = nil
        if channel != nil {
            webView.configuration.userContentController.removeScriptMessageHandler(forName: Channel.name, contentWorld: .page)
        }
        channel?.webView = nil
        webView.removeFromSuperview()
    }

    private func describe(_ error: Error) -> String {
        let ns = error as NSError
        return "\(ns.domain) \(ns.code): \(ns.localizedDescription)"
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        finished += 1
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failures.append(describe(error))
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failures.append(describe(error))
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        terminations += 1
    }
}
