import WebKit
import XCTest

@testable import M2AProbe

/// M2a: the suffix check. `workers.dev` is on the Public Suffix List, so a host under it stands in
/// for a slot if `novadeck.link` were listed too. The same loads run in two builds:
///   suffix-only  WKAppBoundDomains = localhost, workers.dev               expect: refused
///   suffix-full  WKAppBoundDomains = localhost, relay.m2a-probe.workers.dev   expect: works
/// The test records what happens; RESULTS.md compares the two builds.
final class SuffixTests: ProbeCase {
    func testHostUnderAListedSuffix() async throws {
        let bound = await webKitAppBoundDomains()
        let server = await serverAnswers(Hosts.suffixed)

        // As the app would open it: limited to app-bound domains.
        let limited = open(Hosts.suffixed, store: .identifier(UUID()))
        let limitedOutcome = await load(limited, Hosts.suffixed, "/slot.html", ops: "sw", timeout: 30)

        // Another host of the same registrable domain, and one of another domain under the suffix.
        let sibling = open(Hosts.suffixedSibling, store: .identifier(UUID()))
        let siblingOutcome = await load(sibling, Hosts.suffixedSibling, "/slot.html", ops: "sw", timeout: 30)
        let stranger = open(Hosts.suffixedStranger, store: .identifier(UUID()))
        let strangerOutcome = await load(stranger, Hosts.suffixedStranger, "/slot.html", ops: "sw", timeout: 30)

        // And in a view that isn't limited, where any page loads: does a registration get through?
        let free = open(Hosts.suffixed, store: .identifier(UUID()), limits: false)
        let freeOutcome = await load(free, Hosts.suffixed, "/slot.html", ops: "sw", timeout: 30)

        let worked = serviceWorkerWorked(limitedOutcome)
        let expected: Bool? = variant == "suffix-only" ? false : variant == "suffix-full" ? true : nil
        Results.record(
            "suffix check: \(variant)",
            expected == nil ? "info" : worked == expected ? "pass" : "fail",
            [
                "webKitAppBoundDomains": bound,
                "server": server,
                "serviceWorkerWorked": worked,
                "expectedToWork": expected.map { $0 as Any } ?? "n/a",
                "limitedView": limitedOutcome.evidence,
                "siblingHostSameRegistrableDomain": siblingOutcome.evidence,
                "otherDomainUnderTheSuffix": strangerOutcome.evidence,
                "unlimitedView": freeOutcome.evidence,
            ])
    }
}
