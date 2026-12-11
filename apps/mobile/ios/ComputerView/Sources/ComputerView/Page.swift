#if canImport(UIKit) && canImport(WebKit)
import UIKit
import WebKit

/// Why a page ended without the person closing it.
enum End {
    case load, process, offOrigin
}

/// One computer's page: a web view of its own, in that computer's store, that stays on that
/// computer's origin (mobile-rfc §3).
///
/// Nothing here gives the page a way to native code: no message handler, and no script of ours
/// in the page. Native code runs nothing in the page and reads nothing it keeps. All it learns
/// is the top-level URL, a failed load, and the page's process dying. It logs nothing: a pairing
/// link's code rides in a URL.
@MainActor
final class Page: NSObject, WKNavigationDelegate, WKUIDelegate {
    let id: String
    let origin: String
    let store: String
    let webView: WKWebView
    private(set) var closed = false

    private weak var views: ComputerViews?
    private var latched: Set<Mark> = []
    private var watch: NSKeyValueObservation?
    private var asking: (@MainActor @Sendable (WKPermissionDecision) -> Void)?
    private weak var prompt: UIAlertController?

    /// The policies below are optional methods of WebKit's delegates: one whose signature drifted
    /// from the SDK's would silently not be there. So each is looked for by name when the app
    /// starts, and a build without one doesn't start.
    static var intact: Bool {
        policies.allSatisfy { instancesRespond(to: NSSelectorFromString($0)) }
    }

    private static let policies = [
        "webView:decidePolicyForNavigationAction:decisionHandler:",
        "webView:decidePolicyForNavigationResponse:decisionHandler:",
        "webView:didCommitNavigation:",
        "webView:didFinishNavigation:",
        "webView:didFailProvisionalNavigation:withError:",
        "webView:didFailNavigation:withError:",
        "webViewWebContentProcessDidTerminate:",
        "webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:",
        "webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:",
        "webView:requestDeviceOrientationAndMotionPermissionForOrigin:initiatedByFrame:decisionHandler:",
        "webView:contextMenuConfigurationForElement:completionHandler:",
    ]

    init(views: ComputerViews, id: String, origin: String, store: UUID) {
        let configuration = WKWebViewConfiguration()
        // The store first: what this view keeps is this computer's, and nothing else opens it.
        configuration.websiteDataStore = WKWebsiteDataStore(forIdentifier: store)
        // Only a view limited to the app-bound domains (Info.plist) gets service workers, and
        // WebKit then refuses any other site in it by itself.
        configuration.limitsNavigationsToAppBoundDomains = true
        // How the computer's page knows it's in the app.
        let base = configuration.applicationNameForUserAgent ?? "Mobile/15E148"
        configuration.applicationNameForUserAgent = "\(base) NovadeckApp/1"
        configuration.allowsInlineMediaPlayback = true
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false

        self.views = views
        self.id = id
        self.origin = origin
        self.store = store.uuidString.lowercased()
        webView = WKWebView(frame: .zero, configuration: configuration)
        super.init()
        webView.navigationDelegate = self
        webView.uiDelegate = self
        // A long press on a link would load its page in a preview.
        webView.allowsLinkPreview = false
        // The loader's marks are read from the URL the moment it changes (mobile-rfc §3.6).
        watch = webView.observe(\.url, options: [.new]) { [weak self] _, change in
            guard let self else { return }
            let url = change.newValue.flatMap { $0 }
            // WebKit changes a view's URL on the main thread, and nowhere else.
            MainActor.assumeIsolated { self.mark(url) }
        }
    }

    /// `url` is on the page's own origin: the caller made it from one it checked.
    func load(_ url: URL) {
        webView.load(URLRequest(url: url))
    }

    func close() {
        guard !closed else { return }
        closed = true
        watch?.invalidate()
        watch = nil
        // WebKit must hear an answer to everything it asked.
        asking?(.deny)
        asking = nil
        prompt?.dismiss(animated: false)
        webView.stopLoading()
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
        webView.removeFromSuperview()
    }

    /// A mark is latched the moment it's seen, so a reload that clears it changes nothing.
    private func mark(_ url: URL?) {
        guard !closed, let url, let views, let mark = views.navigation.mark(own: origin, url: url.absoluteString) else { return }
        // A failed pairing may come again in the same view; the other two count once.
        if mark == .unpaired || latched.insert(mark).inserted { views.marked(self, mark) }
    }

    /// The last guard: the top-level URL is always on the computer's own origin.
    private func guardTop(_ url: URL?) {
        guard !closed, let url, let views, !views.navigation.onOrigin(own: origin, url: url.absoluteString) else { return }
        webView.stopLoading()
        views.ended(self, .offOrigin)
    }

    /// A network failure ends the page. A load the app or the page itself stopped does not.
    private func failed(_ error: Error) {
        let failure = error as NSError
        guard !closed, failure.domain == NSURLErrorDomain, failure.code != NSURLErrorCancelled else { return }
        views?.ended(self, .load)
    }

    /// The policy for a navigation of the main frame, or one that asks for a new window: a page's
    /// `window.open` and `target=_blank` go through it too, in this view. Returns whether the
    /// view itself should load it.
    private func stays(_ action: WKNavigationAction) -> Bool {
        guard !closed, let views, let url = action.request.url else { return false }
        // A download isn't a page. The app saves none yet.
        if action.shouldPerformDownload { return false }
        // WebKit's word that a tap started it. A redirect hop, or a script, reports none.
        let gesture = action.navigationType == .linkActivated
        switch views.navigation.verdict(own: origin, url: url.absoluteString, gesture: gesture) {
        case .stay: return true
        case .browser:
            views.openInBrowser(url)
            return false
        case .cancel, .refuse: return false
        }
    }

    // MARK: - Navigation

    func webView(
        _ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
    ) {
        if let frame = navigationAction.targetFrame, !frame.isMainFrame {
            // A frame is the page's own policy's business, short of starting another app.
            let url = navigationAction.request.url?.absoluteString ?? ""
            decisionHandler(!closed && views?.navigation.frameMayLoad(url) == true ? .allow : .cancel)
            return
        }
        let here = stays(navigationAction)
        // No second view is ever made: what would open a window loads here, if it may load at all.
        if here, navigationAction.targetFrame == nil, let url = navigationAction.request.url {
            decisionHandler(.cancel)
            load(url)
            return
        }
        decisionHandler(here ? .allow : .cancel)
    }

    func webView(
        _ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
        decisionHandler: @escaping @MainActor @Sendable (WKNavigationResponsePolicy) -> Void
    ) {
        // What WebKit can't show would become a download.
        decisionHandler(navigationResponse.canShowMIMEType ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        guardTop(webView.url)
        mark(webView.url)
        views?.keepOutOfBackups(store)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        mark(webView.url)
        views?.keepOutOfBackups(store)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    // A computer's page can't take the app down with it.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard !closed else { return }
        views?.ended(self, .process)
    }

    // MARK: - What a page may ask for

    func webView(
        _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if stays(navigationAction), let url = navigationAction.request.url { load(url) }
        return nil
    }

    // The camera and the microphone: the app's own prompt, naming the computer, the first time
    // its page asks; the answer is kept per computer. Nothing is ever granted to an origin other
    // than the page's own. iOS's own prompt for the app comes on top, the first time.
    func webView(
        _ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo,
        type: WKMediaCaptureType, decisionHandler: @escaping @MainActor @Sendable (WKPermissionDecision) -> Void
    ) {
        let camera = type == .camera || type == .cameraAndMicrophone
        let mic = type == .microphone || type == .cameraAndMicrophone
        let asker = "\(origin.protocol)://\(origin.host)" + (origin.port == 0 ? "" : ":\(origin.port)")
        guard !closed, let views, views.navigation.onOrigin(own: self.origin, url: asker), let row = views.keeper.computers.row(id) else {
            return decisionHandler(.deny)
        }
        switch decide(row, camera: camera, mic: mic) {
        case .deny: decisionHandler(.deny)
        case .grant: decisionHandler(.grant)
        case .ask: ask(row.name, camera: camera, mic: mic, answer: decisionHandler)
        }
    }

    private func ask(_ name: String, camera: Bool, mic: Bool, answer: @escaping @MainActor @Sendable (WKPermissionDecision) -> Void) {
        // A second request while the first waits: the first is refused, and nothing is remembered.
        asking?(.deny)
        prompt?.dismiss(animated: false)
        asking = answer
        let alert = UIAlertController(title: Words.wants(name, camera: camera, mic: mic), message: Address(origin)?.host, preferredStyle: .alert)
        let settle = { [weak self] (allow: Bool) in
            guard let self, let answer = self.asking else { return }
            self.asking = nil
            // An answer that couldn't be kept isn't acted on either: the page ends, and the
            // prompt comes again next time.
            guard let views = self.views, views.kept(self, { try views.keeper.remember(self.id, camera: camera, mic: mic, allow: allow) }) else {
                return answer(.deny)
            }
            answer(allow ? .grant : .deny)
        }
        alert.addAction(UIAlertAction(title: Words.dontAllow, style: .cancel) { _ in settle(false) })
        alert.addAction(UIAlertAction(title: Words.allow, style: .default) { _ in settle(true) })
        prompt = alert
        guard let presenter = views?.presenter(for: self) else {
            asking = nil
            return answer(.deny)
        }
        presenter.present(alert, animated: true)
    }

    // Left alone, WebKit asks the person itself. A computer's page has no use for either.
    func webView(
        _ webView: WKWebView, requestDeviceOrientationAndMotionPermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo,
        decisionHandler: @escaping @MainActor @Sendable (WKPermissionDecision) -> Void
    ) {
        decisionHandler(.deny)
    }

    // No menu on a long press: its entries hand a link to other apps, or open it in a preview.
    func webView(
        _ webView: WKWebView, contextMenuConfigurationForElement elementInfo: WKContextMenuElementInfo,
        completionHandler: @escaping @MainActor @Sendable (UIContextMenuConfiguration?) -> Void
    ) {
        completionHandler(nil)
    }
}
#endif
