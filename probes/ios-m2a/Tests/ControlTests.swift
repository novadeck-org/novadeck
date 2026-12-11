import WebKit
import XCTest

@testable import M2AProbe

/// Negative controls, in builds whose Info.plist differs from the real one.
final class ControlTests: ProbeCase {
    /// `nokey`: no WKAppBoundDomains at all. A slot's page loads in an ordinary view; does its
    /// worker register? (If it does, the main result wouldn't be showing app-bound domains at work.)
    func testServiceWorkerWithoutTheKey() async throws {
        let bound = await webKitAppBoundDomains()
        let free = open(Hosts.a, store: .identifier(UUID()), limits: false)
        let freeOutcome = await load(free, Hosts.a, "/slot.html", ops: "sw", timeout: 30)
        let limited = open(Hosts.a, store: .identifier(UUID()), limits: true)
        let limitedOutcome = await load(limited, Hosts.a, "/slot.html", ops: "sw", timeout: 30)
        let worked = serviceWorkerWorked(freeOutcome) || serviceWorkerWorked(limitedOutcome)
        Results.record(
            "control: service worker with no WKAppBoundDomains key", worked ? "info" : "pass",
            [
                "webKitAppBoundDomains": bound, "serviceWorkerWorked": worked,
                "unlimitedView": freeOutcome.evidence, "limitedView": limitedOutcome.evidence,
            ])
    }

    /// `main`, but a slot opened in a view that isn't limited to app-bound domains.
    func testServiceWorkerInAnUnlimitedView() async throws {
        let free = open(Hosts.a, store: .identifier(UUID()), limits: false)
        let outcome = await load(free, Hosts.a, "/slot.html", ops: "sw", timeout: 30)
        Results.record(
            "control: slot in a view not limited to app-bound domains",
            "info", ["serviceWorkerWorked": serviceWorkerWorked(outcome), "page": outcome.evidence])
    }
}
