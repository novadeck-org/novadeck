import Capacitor
import ComputerView
import UIKit

/// `ComputerView` as the shell calls it (apps/mobile/src/computers/plugin.ts). It only carries:
/// what each call does is in the `ComputerView` package, which knows nothing of Capacitor.
///
/// No call takes a link, and no answer or event carries one.
@objc(ComputerViewPlugin)
final class ComputerViewPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ComputerViewPlugin"
    let jsName = "ComputerView"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "scan", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "paste", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pasteControl", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "overList", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openInBrowser", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "close", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "list", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "rename", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stores", returnType: CAPPluginReturnPromise),
    ]

    private var views: ComputerViews?

    // Said in fixed words: an error's own text could quote what it choked on.
    private let failed = "ComputerView couldn't do that"

    override func load() {
        onMain {
            self.views = ComputerViews(
                // A computer's screen covers the shell from beside it, in what holds the shell.
                host: { [weak self] in self?.bridge?.viewController?.parent },
                tell: { [weak self] told in self?.tell(told) })
        }
    }

    /// Capacitor calls a plugin off the main thread; the views are the main thread's.
    private func onMain(_ step: @escaping @MainActor () -> Void) {
        DispatchQueue.main.async { MainActor.assumeIsolated(step) }
    }

    /// A call's step runs once the app's cold start is done, so nothing opens before it.
    private func whenReady(_ call: CAPPluginCall, _ step: @escaping @MainActor (ComputerViews) throws -> Void) {
        onMain {
            guard let views = self.views else { return call.unavailable() }
            views.whenReady {
                do {
                    try step(views)
                } catch {
                    call.reject(self.failed)
                }
            }
        }
    }

    private struct Missing: Error {}

    private func id(_ call: CAPPluginCall) throws -> String {
        guard let id = call.getString("id") else { throw Missing() }
        return id
    }

    private func number(_ value: Any?) -> CGFloat? {
        (value as? NSNumber).map { CGFloat($0.doubleValue) }
    }

    private func answer(_ outcome: AddOutcome) -> [String: Any] {
        switch outcome {
        case .opened(let id, let origin, let already):
            return ["outcome": "opened", "id": id, "origin": origin, "already": already]
        case .refused(let why, let host):
            var refused: [String: Any] = ["outcome": "refused", "why": why]
            if let host { refused["host"] = host }
            return refused
        case .failed:
            return ["outcome": "failed"]
        }
    }

    // The scanner is its own change. Until then the Paste button is the way in.
    @objc func scan(_ call: CAPPluginCall) {
        call.unimplemented("Scanning isn't built yet")
    }

    // Android only: a read of the clipboard without the system's own button asks "Allow Paste?"
    // every time.
    @objc func paste(_ call: CAPPluginCall) {
        call.unimplemented("iOS pastes with the system's Paste button")
    }

    // Android only: iOS has no Back key to hand to the shell, so there is nothing to keep.
    @objc func overList(_ call: CAPPluginCall) {
        call.resolve()
    }

    @objc func pasteControl(_ call: CAPPluginCall) {
        let rect = call.getObject("rect")
        whenReady(call) { views in
            guard let shell = self.webView else { throw Missing() }
            if let rect {
                guard let x = self.number(rect["x"]), let y = self.number(rect["y"]),
                    let width = self.number(rect["width"]), let height = self.number(rect["height"])
                else { throw Missing() }
                views.pasteControl(over: shell, rect: CGRect(x: x, y: y, width: width, height: height))
            } else {
                views.pasteControl(over: shell, rect: nil)
            }
            call.resolve()
        }
    }

    @objc func openInBrowser(_ call: CAPPluginCall) {
        whenReady(call) { views in
            if views.openInBrowser() { call.resolve() } else { call.reject("There's no link to open") }
        }
    }

    @objc func open(_ call: CAPPluginCall) {
        whenReady(call) { views in
            if views.open(try self.id(call)) { call.resolve() } else { call.reject("That computer can't open") }
        }
    }

    @objc func close(_ call: CAPPluginCall) {
        whenReady(call) { views in
            views.close(try self.id(call))
            call.resolve()
        }
    }

    @objc func clear(_ call: CAPPluginCall) {
        whenReady(call) { views in
            views.clear(try self.id(call)) { result in
                switch result {
                case .success(let gone): call.resolve(["gone": gone])
                case .failure: call.reject(self.failed)
                }
            }
        }
    }

    @objc func list(_ call: CAPPluginCall) {
        whenReady(call) { views in
            let computers: [[String: Any]] = views.keeper.listed().map { row in
                ["id": row.id, "origin": row.origin, "name": row.name, "added": row.added, "state": row.state]
            }
            var listed: [String: Any] = ["computers": computers]
            if views.keeper.blocked == .locked { listed["blocked"] = "locked" }
            call.resolve(listed)
        }
    }

    @objc func rename(_ call: CAPPluginCall) {
        whenReady(call) { views in
            guard let name = call.getString("name") else { throw Missing() }
            try views.keeper.rename(try self.id(call), to: name)
            call.resolve()
        }
    }

    @objc func stores(_ call: CAPPluginCall) {
        whenReady(call) { views in
            let stores: [[String: Any]] = views.keeper.stores().map { store in
                ["id": store.id, "state": store.removing ? "removing" : "kept"]
            }
            call.resolve(["stores": stores])
        }
    }

    private func tell(_ told: Told) {
        switch told {
        case .added(let outcome): notifyListeners("added", data: answer(outcome))
        case .paired(let id): notifyListeners("paired", data: ["id": id])
        case .reachedApp(let id): notifyListeners("reachedApp", data: ["id": id])
        case .closed(let id, let why): notifyListeners("closed", data: ["id": id, "why": why])
        case .failed(let id, let kind): notifyListeners("failed", data: ["id": id, "kind": kind])
        }
    }
}
