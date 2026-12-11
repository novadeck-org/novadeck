import WebKit
import XCTest

@testable import M2AProbe

/// M2a: a Capacitor web view beside the computer views, with the key present. What counts is what
/// native code saw: the page called a plugin, got the native answer, and sent it back.
final class CapacitorTests: ProbeCase {
    private func run(limits: Bool) async -> (shell: [String: Any], worked: Bool) {
        let shell = CapacitorShell(limitsToAppBound: limits, in: root)
        defer { shell.close() }
        let page = await report(id: nil, timeout: 20, title: { shell.title })
        let log = shell.log
        return (
            [
                "limitsNavigationsToAppBoundDomains": shell.limits,
                "url": shell.url ?? "",
                "page": page.evidence,
                "nativeSawEcho": log.echoCalls,
                "nativeSawReport": log.reportCalls,
                "nonceCameBack": log.reportedNonce == log.nonce,
            ], log.roundTrip
        )
    }

    /// `main`: the key is present, `localhost` is listed, the shell's view is limited to app-bound
    /// domains. Two computer views are open beside it, each on its own store.
    func testBridgeBesideComputerViews() async throws {
        let viewA = open(Hosts.a, store: .identifier(UUID()))
        let viewB = open(Hosts.b, store: .identifier(UUID()))
        let slotA = await load(viewA, Hosts.a, "/slot.html", ops: "sw")
        let slotB = await load(viewB, Hosts.b, "/slot.html", ops: "sw")
        let (shell, worked) = await run(limits: true)
        // What a computer's page can see of the shell: nothing.
        let noBridgeInComputers =
            slotA.string("cap") == "undefined" && slotB.string("cap") == "undefined"
            && !(slotA.json?.flag("bridge") ?? true) && !(slotB.json?.flag("bridge") ?? true)
        Results.record(
            "Capacitor bridge with the key present (\(variant))", worked ? "pass" : "fail",
            [
                "shell": shell,
                "computerViewsWorkBeside": serviceWorkerWorked(slotA) && serviceWorkerWorked(slotB),
                "computerPagesSeeNoCapacitor": noBridgeInComputers,
                "userAgentTokenInComputerViews": (slotA.json?.flag("ua") ?? false) && (slotB.json?.flag("ua") ?? false),
            ])
    }

    /// The same shell with the key present but its view NOT limited to app-bound domains: WebKit
    /// bug 227589 says the bridge can't work then. A control that the pass above means something.
    func testBridgeWithoutTheLimit() async throws {
        let (shell, worked) = await run(limits: false)
        Results.record(
            "control: Capacitor bridge, view not limited (\(variant))", "info",
            ["bridgeWorked": worked, "shell": shell])
    }

    /// Runs in `no-localhost` (key present, `localhost` not listed) and in `nokey`.
    func testBridgeInThisVariant() async throws {
        let (limited, limitedWorked) = await run(limits: true)
        let (free, freeWorked) = await run(limits: false)
        Results.record(
            "control: Capacitor bridge in the \(variant) build", "info",
            [
                "limited": limited, "limitedWorked": limitedWorked,
                "unlimited": free, "unlimitedWorked": freeWorked,
            ])
    }
}
