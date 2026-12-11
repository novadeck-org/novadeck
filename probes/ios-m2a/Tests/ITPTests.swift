import WebKit
import XCTest

@testable import M2AProbe

/// M2a: the 7-day rule. ITP deletes a site's script-written storage (IndexedDB, localStorage,
/// service workers) when the person hasn't interacted with it for long enough. The probe moves
/// ITP's clock with WebKit's testing SPI and looks at what is left.
///
/// How the SPI counts: every day the clock passes is recorded as a day the store was in use, which
/// is the worst case for a store. And ITP removes nothing until some site in the store has had an
/// interaction, so each scenario says whether it logged one.
final class ITPTests: ProbeCase {
    /// One look at the store: ITP's clock is set to `day` (days since the first write, as the SPI
    /// takes it), statistics are processed, and the page says what is left. `thenInteract` logs
    /// an interaction after the look.
    struct Look {
        let day: Int
        var thenInteract = false
        /// After the look: focus, scroll and synthetic events from script, and a scroll and a
        /// first-responder change from native code. No person, and no logged interaction.
        var thenPoke = false
    }

    struct Scenario {
        let name: String
        let host: String
        var limited = true
        var persist = false
        var interact = true
        var serviceWorker = true
        /// Lists the site through WebKit's private `_persistedSites` before the page asks.
        var listedAsPersisted = false
        var looks: [Look] = [Look(day: 8), Look(day: 28), Look(day: 32)]
    }

    private func play(_ scenario: Scenario) async -> [String: Any] {
        let store = UUID()
        let dataStore = WKWebsiteDataStore(forIdentifier: store)
        let enabledByDefault = WebKitSPI.statisticsEnabled(dataStore)
        var forcedOn = false
        if enabledByDefault == false { forcedOn = WebKitSPI.setStatisticsEnabled(dataStore, true) }
        var steps: [String: Any] = [:]
        if scenario.listedAsPersisted {
            steps["listedAsPersisted"] = WebKitSPI.setPersistedSites(dataStore, [url(scenario.host, "/")])
        }

        let view = open(scenario.host, store: .identifier(store), limits: scenario.limited)
        let marker = short()
        var ops = scenario.serviceWorker ? "sw," : ""
        ops += "idbw:\(marker),lsw:\(marker),key"
        if scenario.persist { ops += ",persist" }
        let written = await load(view, scenario.host, "/slot.html", ops: ops)
        let key = keyID(written)

        if scenario.interact {
            steps["loggedInteractionOnDay0"] = await WebKitSPI.logUserInteraction(dataStore, url(scenario.host, "/"))
        }
        steps["processedOnDay0"] = await WebKitSPI.processStatistics(dataStore)

        var looks: [[String: Any]] = []
        var survivedByDay: [String: Bool] = [:]
        for look in scenario.looks {
            let advanced = await WebKitSPI.advanceTime(dataStore, by: Double(look.day) * 86400)
            let processed = await WebKitSPI.processStatistics(dataStore)
            await pause(1.5)
            let page = await load(view, scenario.host, "/slot.html", ops: (scenario.serviceWorker ? "swstate," : "") + "idbr,lsr,key")
            let idb: Bool = page.string("idbr") == marker
            let local: Bool = page.string("lsr") == marker
            let keyKept: Bool = keptKey(page, key)
            let worker: Bool = !scenario.serviceWorker || (page.dict("swstate")?.flag("bysw") ?? false)
            let survived = all(idb, local, keyKept, worker)
            survivedByDay["day \(look.day)"] = survived
            var entry: [String: Any] = [
                "day": look.day, "clockSet": advanced, "processed": processed, "survived": survived,
                "indexedDB": idb, "localStorage": local, "deviceKey": keyKept,
                "serviceWorker": scenario.serviceWorker ? (worker as Any) : ("not used" as Any),
            ]
            if !survived { entry["page"] = page.evidence }
            if look.thenInteract {
                entry["thenLoggedInteraction"] = await WebKitSPI.logUserInteraction(dataStore, url(scenario.host, "/"))
            }
            if look.thenPoke {
                let poked = await load(view, scenario.host, "/slot.html", ops: "poke")
                view.webView.scrollView.setContentOffset(CGPoint(x: 0, y: 120), animated: false)
                let responder = view.webView.becomeFirstResponder()
                await pause(0.5)
                entry["thenPoked"] = [
                    "page": poked.dict("poke").map { $0 as Any } ?? poked.evidence,
                    "nativeScrollY": Double(view.webView.scrollView.contentOffset.y),
                    "nativeFirstResponder": responder,
                ]
                entry["processedAfterPoke"] = await WebKitSPI.processStatistics(dataStore)
            }
            looks.append(entry)
        }
        return [
            "scenario": scenario.name, "host": scenario.host, "limitedToAppBound": scenario.limited,
            "itpEnabledByDefault": enabledByDefault.map { $0 as Any } ?? "no SPI", "itpForcedOn": forcedOn,
            "persist": written.dict("persist").map { $0 as Any } ?? "not asked",
            "wrote": written.json != nil, "steps": steps, "looks": looks, "survived": survivedByDay,
        ]
    }

    /// `main`: app-bound slots, as the app would run them.
    func testSevenDayRuleOnAppBoundSlots() async throws {
        let hosts = Hosts.numbered
        let scenarios = [
            Scenario(name: "interacted on day 0", host: hosts[0]),
            Scenario(name: "interacted on day 0, persist() called", host: hosts[1], persist: true),
            Scenario(name: "never interacted", host: hosts[2], interact: false),
        ]
        await recordScenarios("7-day rule: app-bound slots, ITP's clock moved with the testing SPI", scenarios)
    }

    /// What resets the 30 days, and what doesn't.
    func testWhatCountsAsInteraction() async throws {
        let hosts = Hosts.numbered
        let scenarios = [
            Scenario(
                name: "interacted on day 0 and again on day 28", host: hosts[3],
                looks: [Look(day: 28, thenInteract: true), Look(day: 50), Look(day: 62)]),
            Scenario(
                name: "interacted on day 0; on day 28 only focus, scroll and synthetic events", host: hosts[4],
                looks: [Look(day: 28, thenPoke: true), Look(day: 50)]),
            Scenario(
                name: "interacted on day 0, listed through the private _persistedSites, persist() called",
                host: hosts[5], persist: true, listedAsPersisted: true),
        ]
        await recordScenarios("7-day rule: what counts as an interaction, and the private persisted list", scenarios)
    }

    private func recordScenarios(_ item: String, _ scenarios: [Scenario]) async {
        var outcomes: [[String: Any]] = []
        var summary: [String: Any] = [:]
        for scenario in scenarios {
            let outcome = await play(scenario)
            summary[scenario.name] = outcome["survived"] ?? "?"
            outcomes.append(outcome)
        }
        Results.record(item, "info", ["survived": summary, "scenarios": outcomes])
    }

    /// `nokey`: the same steps on a site that isn't app-bound, where ITP is expected to delete.
    /// If nothing is deleted here either, the run above can't tell "exempt" from "the SPI did nothing".
    func testSevenDayRuleControl() async throws {
        let scenarios = [
            Scenario(name: "control: not app-bound, interacted on day 0", host: Hosts.a, limited: false, serviceWorker: false),
            Scenario(
                name: "control: not app-bound, interacted on day 0, persist() called", host: Hosts.b, limited: false,
                persist: true, serviceWorker: false),
        ]
        await recordScenarios("control: 7-day rule on a site that isn't app-bound", scenarios)
    }
}
