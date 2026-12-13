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
/// Only the fixed pool messages leave the live main frame. Native code injects
/// no script, reads nothing in the store and logs no link.
@MainActor
final class Page: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
    let signingOut: Bool
    private let channel: PoolChannel
    let id: String
    let origin: String
    let store: String
    let webView: WKWebView
    private(set) var closed = false
    /// Whether any page has come yet.
    private var arrived = false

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
        "webView:didStartProvisionalNavigation:",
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

    init(views: ComputerViews, id: String, origin: String, store: UUID, signingOut: Bool) {
        self.signingOut = signingOut
        channel = PoolChannel(signingOut: signingOut)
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
        webView.configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "novadeck")
        webView.navigationDelegate = self
        webView.uiDelegate = self
        // A long press on a link would load its page in a preview.
        webView.allowsLinkPreview = false
        // The loader's marks are read from the URL the moment it changes (mobile-rfc §3.6).
        watch = webView.observe(\.url, options: [.new]) { [weak self] _, change in
            guard let self else { return }
            let url = change.newValue.flatMap { $0 }
            // WebKit changes a view's URL on the main thread, and nowhere else.
            MainActor.assumeIsolated {
                if self.signingOut { self.guardTop(url) }
                else { self.mark(url) }
            }
        }
    }

    /// `url` is on the page's own origin: the caller made it from one it checked.
    func load(_ url: URL) {
        webView.load(URLRequest(url: url))
    }

    func close() {
        guard !closed else { return }
        closed = true
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "novadeck", contentWorld: .page)
        watch?.invalidate()
        watch = nil
        // WebKit must hear an answer to everything it asked.
        asking?(.deny)
        asking = nil
        if let up = prompt {
            prompt = nil
            // UIKit drops a dismissal made while the prompt is still on its way up.
            if up.isBeingPresented, let coming = up.transitionCoordinator {
                _ = coming.animate(alongsideTransition: nil) { _ in up.dismiss(animated: false) }
            } else {
                up.dismiss(animated: false)
            }
        }
        webView.stopLoading()
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
        webView.removeFromSuperview()
    }

    func userContentController(
        _ controller: WKUserContentController, didReceive message: WKScriptMessage,
        replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void
    ) {
        let frame = message.frameInfo
        let sender = (main: frame.isMainFrame, sameOrigin: own(frame.securityOrigin))
        guard sender.main, sender.sameOrigin, !closed, let views, message.name == "novadeck",
            message.webView === webView, let text = message.body as? String,
            let url = webView.url?.absoluteString, views.navigation.onOrigin(own: origin, url: url)
        else { return replyHandler("1 refused", nil) }
        let document = channel.document
        // An action can tear down the view. Wait for this callback to return,
        // then commit only if its sender still owns the same document and URL.
        DispatchQueue.main.async { [self] in
            guard channel.document == document, webView.url?.absoluteString == url,
                let answer = channel.receive(
                    text, main: sender.main, sameOrigin: sender.sameOrigin,
                    live: views.isLive(self) && views.navigation.onOrigin(own: origin, url: url),
                    atSignOut: url == origin + "/?signOut")
            else { return replyHandler("1 refused", nil) }
            if answer == "1 ok", !views.requested(self, text: text) {
                return replyHandler("1 refused", nil)
            }
            replyHandler(answer, nil)
        }
    }

    /// A mark is latched the moment it's seen, so a reload that clears it changes nothing.
    private func mark(_ url: URL?) {
        guard !closed, let url, let views, let mark = views.navigation.mark(own: origin, url: url.absoluteString) else { return }
        // A failed pairing may come again in the same view; the other two count once.
        if mark == .unpaired || latched.insert(mark).inserted { views.marked(self, mark) }
    }

    /// The last guard: the top-level URL is always on the computer's own origin.
    private func guardTop(_ url: URL?) {
        guard !closed, let url, let views else { return }
        if views.navigation.onOrigin(own: origin, url: url.absoluteString),
            !signingOut || url.absoluteString == origin + "/?signOut" { return }
        webView.stopLoading()
        views.ended(self, .offOrigin)
    }

    /// A network failure ends the page. A load the app or the page itself stopped does not,
    /// unless it was the first: then no page ever came, and the screen would stay empty.
    private func failed(_ error: Error, first: Bool) {
        let failure = error as NSError
        guard !closed else { return }
        if failure.domain == NSURLErrorDomain {
            if failure.code != NSURLErrorCancelled { views?.ended(self, .load) }
        } else if first {
            views?.ended(self, .load)
        }
    }

    /// The policy for a navigation of the main frame, or one that asks for a new window: a page's
    /// `window.open` and `target=_blank` go through it too, in this view. Returns whether the
    /// view itself should load it.
    private func stays(_ action: WKNavigationAction, tapped: Bool? = nil) -> Bool {
        guard !closed, let views, let url = action.request.url else { return false }
        // A download isn't a page. The app saves none yet.
        if action.shouldPerformDownload || (signingOut && url.absoluteString != origin + "/?signOut") { return false }
        // WebKit's word that a tap started it. A redirect hop, or a script, reports none.
        let gesture = tapped ?? (action.navigationType == .linkActivated)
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

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        if channel.interrupted() { views?.ended(self, .load) }
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        arrived = true
        guardTop(webView.url)
        mark(webView.url)
        views?.keepOutOfBackups(store)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        mark(webView.url)
        views?.keepOutOfBackups(store)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failed(error, first: !arrived)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failed(error, first: false)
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
        // A page's script gets this far only while a tap is being handled: windows can't open
        // by themselves (see the configuration). So what it opens is weighed as a tapped link is.
        if stays(navigationAction, tapped: true), let url = navigationAction.request.url { load(url) }
        return nil
    }

    // The camera and the microphone: the app's own prompt, naming the computer, the first time
    // its page asks; the answer is kept per computer. Nothing is ever granted to an origin other
    // than the page's own: WebKit names the top page's origin here, so the frame that asked is
    // checked as well, and a frame from elsewhere that the page let ask gets nothing. iOS's own
    // prompt for the app comes on top, the first time.
    func webView(
        _ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo,
        type: WKMediaCaptureType, decisionHandler: @escaping @MainActor @Sendable (WKPermissionDecision) -> Void
    ) {
        let camera = type == .camera || type == .cameraAndMicrophone
        let mic = type == .microphone || type == .cameraAndMicrophone
        guard !closed, !signingOut, let views, own(origin), own(frame.securityOrigin), let row = views.keeper.computers.row(id) else {
            return decisionHandler(.deny)
        }
        switch decide(row, camera: camera, mic: mic) {
        case .deny: decisionHandler(.deny)
        case .grant: decisionHandler(.grant)
        case .ask: ask(row.name, camera: camera, mic: mic, answer: decisionHandler)
        }
    }

    private func own(_ asker: WKSecurityOrigin) -> Bool {
        let spelled = "\(asker.protocol)://\(asker.host)" + (asker.port == 0 ? "" : ":\(asker.port)")
        return views?.navigation.onOrigin(own: origin, url: spelled) == true
    }

    private func ask(_ name: String, camera: Bool, mic: Bool, answer: @escaping @MainActor @Sendable (WKPermissionDecision) -> Void) {
        // One question at a time. A request while another waits is refused, and nothing is
        // remembered: a second prompt can't go up over the first.
        guard asking == nil, let presenter = views?.presenter(for: self) else { return answer(.deny) }
        asking = answer
        let alert = UIAlertController(title: Words.wants(name, camera: camera, mic: mic), message: Address(origin)?.host, preferredStyle: .alert)
        let settle = { [weak self] (allow: Bool) in
            guard let self, let answer = self.asking else { return }
            self.asking = nil
            self.prompt = nil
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
    // With previews off WebKit shows none; should it ask all the same, the answer is none.
    func webView(
        _ webView: WKWebView, contextMenuConfigurationForElement elementInfo: WKContextMenuElementInfo,
        completionHandler: @escaping @MainActor @Sendable (UIContextMenuConfiguration?) -> Void
    ) {
        completionHandler(nil)
    }
}
#endif
