import Foundation
import WebKit

/// The one closed channel between a computer's page and the app (mobile-rfc §3.1), in the form the
/// design names for iOS: a single `WKScriptMessageHandlerWithReply` on the view's own content
/// controller. iOS shows a handler to every frame, so the handler itself decides: a message is
/// dispatched only from the main frame, on the view's own origin, while the view is still there.
/// Everything else is refused and counted.
///
/// The probe's message list has one harmless entry, `{v: 1, t: "ping"}`. The scaffold installs no
/// handler at all.
@MainActor
final class Channel: NSObject, WKScriptMessageHandlerWithReply {
    static let name = "channel"

    struct Entry {
        let tag: String
        let isMainFrame: Bool
        let frameOrigin: String
        let frameURL: String
        let viewOrigin: String
        let verdict: String

        var json: [String: Any] {
            [
                "tag": tag, "mainFrame": isMainFrame, "frameOrigin": frameOrigin, "frameURL": frameURL,
                "viewOrigin": viewOrigin, "verdict": verdict,
            ]
        }
    }

    let canonical: Origin
    weak var webView: WKWebView?
    private(set) var entries: [Entry] = []

    var dispatched: Int { entries.filter { $0.verdict == "dispatched" }.count }
    var refused: Int { entries.count - dispatched }

    init(canonical: Origin) {
        self.canonical = canonical
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage,
        replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void
    ) {
        let frame = message.frameInfo
        let frameOrigin = Origin(frame.securityOrigin)
        let viewOrigin = message.webView?.url.flatMap { Origin(url: $0) }
        let body = message.body as? [String: Any]
        let tag = body?["tag"] as? String ?? "?"

        let verdict: String
        if webView == nil || message.webView !== webView {
            verdict = "refused:view-gone"
        } else if !frame.isMainFrame {
            verdict = "refused:not-main-frame"
        } else if frameOrigin != canonical {
            verdict = "refused:frame-origin"
        } else if viewOrigin != canonical {
            verdict = "refused:view-origin"
        } else if (body?["v"] as? Int) != 1 || (body?["t"] as? String) != "ping" {
            verdict = "refused:unknown-message"
        } else {
            verdict = "dispatched"
        }

        entries.append(
            Entry(
                tag: tag,
                isMainFrame: frame.isMainFrame,
                frameOrigin: "\(frame.securityOrigin.`protocol`)://\(frame.securityOrigin.host):\(frame.securityOrigin.port)",
                frameURL: frame.request.url?.absoluteString ?? "",
                viewOrigin: viewOrigin?.description ?? "none",
                verdict: verdict
            )
        )

        if verdict == "dispatched" {
            replyHandler(["v": 1, "t": "pong"], nil)
        } else {
            // A refused message learns nothing but that it was refused.
            replyHandler(nil, "refused")
        }
    }
}
