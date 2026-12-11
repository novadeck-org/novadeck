import WebKit
import XCTest

@testable import M2AProbe

/// M2a: identifier stores together with app-bound domains. Runs in the `main` variant, whose
/// app-bound list is `localhost` and `novadeck.link`.
final class StoreTests: ProbeCase {
    func testPreconditions() async throws {
        let answer = await serverAnswers(Hosts.a)
        let bound = await webKitAppBoundDomains()
        Results.record(
            "precondition: server and app-bound list", answer["status"] as? Int == 200 ? "pass" : "fail",
            [
                "server": answer, "webKitAppBoundDomains": bound,
                "webKitVersion": Bundle(for: WKWebView.self).object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?",
                "device": UIDevice.current.name,
            ])
    }

    /// Two slots under the one `novadeck.link` entry, each in its own identifier store, each with
    /// a working service worker. Then the walls: the same origin in the other store sees nothing,
    /// and a store opened again still has its worker, marker and key.
    func testTwoSlotsInTwoStores() async throws {
        let storeA = UUID()
        let storeB = UUID()
        let markerA = short()
        let markerB = short()

        let viewA = open(Hosts.a, store: .identifier(storeA))
        let viewB = open(Hosts.b, store: .identifier(storeB))
        let firstA = await load(viewA, Hosts.a, "/slot.html", ops: "sw,idbw:\(markerA),idbr,key")
        let firstB = await load(viewB, Hosts.b, "/slot.html", ops: "sw,idbw:\(markerB),idbr,key")
        // A page the server doesn't have: only the worker can serve it, as it serves /app/.
        let appA = await load(viewA, Hosts.a, "/__sw/app")
        let appB = await load(viewB, Hosts.b, "/__sw/app")

        // Slot A's origin, opened in B's store.
        let stranger = open(Hosts.a, store: .identifier(storeB))
        let other = await load(stranger, Hosts.a, "/slot.html", ops: "swstate,idbr,key")

        // Slot A again, in a new view on its own store.
        close(viewA)
        let again = open(Hosts.a, store: .identifier(storeA))
        let secondA = await load(again, Hosts.a, "/slot.html", ops: "swstate,idbr,key")

        let workers = serviceWorkerWorked(firstA) && serviceWorkerWorked(firstB)
        let distinct = firstA.dict("sw")?.text("swid") != nil
            && firstA.dict("sw")?.text("swid") != firstB.dict("sw")?.text("swid")
        let served = (appA.json?.flag("swpage") ?? false) && (appB.json?.flag("swpage") ?? false)
        let walled = !(other.dict("swstate")?.flag("ctl0") ?? true)
            && !(other.dict("swstate")?.flag("bysw") ?? true)
            && other.json?["idbr"] is NSNull
            && (other.dict("key")?.flag("fresh") ?? false)
            && other.dict("key")?.text("id") != firstA.dict("key")?.text("id")
        let kept = (secondA.dict("swstate")?.flag("ctl0") ?? false)
            && secondA.dict("swstate")?.text("swid") == firstA.dict("sw")?.text("swid")
            && secondA.string("idbr") == markerA
            && !(secondA.dict("key")?.flag("fresh") ?? true)
            && secondA.dict("key")?.text("id") == firstA.dict("key")?.text("id")

        Results.record(
            "two slots, two identifier stores, one app-bound entry",
            workers && distinct && served && walled && kept ? "pass" : "fail",
            [
                "storeA": storeA.uuidString, "storeB": storeB.uuidString,
                "checks": [
                    "workersWork": workers, "workersDistinct": distinct, "workerServesPage": served,
                    "sameOriginOtherStoreSeesNothing": walled, "reopenedStoreKeepsWorkerMarkerKey": kept,
                ],
                "slotA": firstA.evidence, "slotB": firstB.evidence,
                "appA": appA.evidence, "appB": appB.evidence,
                "slotAInStoreB": other.evidence, "slotAReopened": secondA.evidence,
            ])
    }

    /// Four or more computers in as many stores: six, all open at once, each with its own worker.
    func testSixStores() async throws {
        var outcomes: [[String: Any]] = []
        var opened: [(ComputerView, String)] = []
        var allWorked = true
        for host in Hosts.numbered {
            let store = UUID()
            let view = open(host, store: .identifier(store))
            let outcome = await load(view, host, "/slot.html", ops: "sw")
            allWorked = allWorked && serviceWorkerWorked(outcome)
            outcomes.append(["host": host, "store": store.uuidString, "first": outcome.evidence])
            opened.append((view, host))
        }
        // With all six still open, each is asked again: is its worker still the one in control?
        var stillControlled = true
        for (index, (view, host)) in opened.enumerated() {
            let outcome = await load(view, host, "/slot.html", ops: "swstate")
            let controlled = (outcome.dict("swstate")?.flag("ctl0") ?? false) && (outcome.dict("swstate")?.flag("bysw") ?? false)
            stillControlled = stillControlled && controlled
            outcomes[index]["whileAllOpen"] = outcome.evidence
        }
        let known = await allStoreIdentifiers()
        Results.record(
            "six computers in six identifier stores", allWorked && stillControlled ? "pass" : "fail",
            ["stores": outcomes, "identifierStoresKnownToWebKit": known.count])
    }

    /// The control for the per-store claim: five slots in ONE identifier store. WebKit's cap is
    /// three registrations per store (SWServer.cpp), so the fourth should be refused here, which
    /// is what six stores avoid.
    func testFiveSlotsInOneStore() async throws {
        let store = UUID()
        var outcomes: [[String: Any]] = []
        var worked: [Bool] = []
        for host in Hosts.numbered.prefix(5) {
            let view = open(host, store: .identifier(store))
            let outcome = await load(view, host, "/slot.html", ops: "sw")
            worked.append(serviceWorkerWorked(outcome))
            outcomes.append(["host": host, "sw": outcome.dict("sw") ?? outcome.evidence])
        }
        let firstThree = worked.prefix(3).allSatisfy { $0 }
        let laterRefused = worked.suffix(2).contains(false)
        Results.record(
            "control: five slots in one store (the cap of three)",
            firstThree && laterRefused ? "pass" : "info",
            ["store": store.uuidString, "worked": worked, "slots": outcomes])
    }

    func allStoreIdentifiers() async -> [UUID] {
        await withCheckedContinuation { continuation in
            WKWebsiteDataStore.fetchAllDataStoreIdentifiers { identifiers in
                continuation.resume(returning: identifiers)
            }
        }
    }
}
