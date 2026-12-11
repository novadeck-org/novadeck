import WebKit
import XCTest

@testable import M2AProbe

/// A supplement to StoreTests, against the live relay: two slot-shaped names on the real
/// `novadeck.link`, with its real certificate and its real loader and worker script. No computer
/// is behind either slot; the relay serves the loader for any slot name.
///
/// The loader's own script can't be changed, so this one test asks the page a question with
/// `callAsyncJavaScript`. That is the probe's exception, and the app's rule stays: a computer
/// view never evaluates script.
final class LiveRelayTests: ProbeCase {
    private func slotName() -> String {
        let alphabet = Array("abcdefghijklmnopqrstuvwxyz234567")
        return String((0..<26).map { _ in alphabet.randomElement()! })
    }

    private func ask(_ webView: WKWebView) async -> [String: Any] {
        let script = """
            const out = { api: "serviceWorker" in navigator, title: document.title };
            if (!out.api) return out;
            try {
              const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/app/", updateViaCache: "none" });
              out.registered = true;
              out.scope = registration.scope;
              const deadline = Date.now() + 20000;
              while (!registration.active && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
              out.active = !!registration.active;
              out.state = registration.active ? registration.active.state : null;
            } catch (error) {
              out.err = String((error && error.message) || error).slice(0, 160);
            }
            return out;
            """
        return await withCheckedContinuation { continuation in
            webView.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { result in
                switch result {
                case .success(let value):
                    continuation.resume(returning: (value as? [String: Any]) ?? ["unexpected": "\(value)"])
                case .failure(let error):
                    continuation.resume(returning: ["scriptError": "\(error.localizedDescription)"])
                }
            }
        }
    }

    func testTwoRealSlots() async throws {
        var slots: [[String: Any]] = []
        var allActive = true
        var reached = true
        for _ in 0..<2 {
            let host = "\(slotName()).novadeck.link"
            let view = ComputerView(
                store: .identifier(UUID()), origin: Origin(scheme: "https", host: host, port: 443),
                limitsToAppBound: true, in: root.view)
            views.append(view)
            view.load(URL(string: "https://\(host)/")!)
            let deadline = Date().addingTimeInterval(30)
            while view.finished == 0 && view.failures.isEmpty && Date() < deadline { await pause(0.1) }
            guard view.finished > 0 else {
                reached = false
                slots.append(["host": host, "navigation": view.failures])
                continue
            }
            let answer = await ask(view.webView)
            allActive = allActive && (answer["active"] as? Bool ?? false)
            slots.append(["host": host, "worker": answer])
        }
        Results.record(
            "live relay: two real slots on novadeck.link, each in its own store",
            !reached ? "n/a" : allActive ? "pass" : "fail", ["slots": slots])
    }
}
