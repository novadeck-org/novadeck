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
    struct Scenario {
        let name: String
        let host: String
        let limited: Bool
        let persist: Bool
        let interact: Bool
        let serviceWorker: Bool
    }

    private func play(_ scenario: Scenario, days: [Int]) async -> [String: Any] {
        let store = UUID()
        let dataStore = WKWebsiteDataStore(forIdentifier: store)
        let enabledByDefault = WebKitSPI.statisticsEnabled(dataStore)
        var forcedOn = false
        if enabledByDefault == false { forcedOn = WebKitSPI.setStatisticsEnabled(dataStore, true) }

        let view = open(scenario.host, store: .identifier(store), limits: scenario.limited)
        let marker = short()
        var ops = scenario.serviceWorker ? "sw," : ""
        ops += "idbw:\(marker),lsw:\(marker),key"
        if scenario.persist { ops += ",persist" }
        let written = await load(view, scenario.host, "/slot.html", ops: ops)
        let key = keyID(written)

        var steps: [String: Any] = [:]
        if scenario.interact {
            steps["loggedInteraction"] = await WebKitSPI.logUserInteraction(dataStore, url(scenario.host, "/"))
        }
        steps["processedAtDay0"] = await WebKitSPI.processStatistics(dataStore)

        var checkpoints: [[String: Any]] = []
        var survivedAll = true
        for day in days {
            let advanced = await WebKitSPI.advanceTime(dataStore, by: Double(day) * 86400)
            let processed = await WebKitSPI.processStatistics(dataStore)
            await pause(1.5)
            let page = await load(view, scenario.host, "/slot.html", ops: (scenario.serviceWorker ? "swstate," : "") + "idbr,lsr,key")
            let idb = page.string("idbr") == marker
            let local = page.string("lsr") == marker
            let keyKept = !keyIsFresh(page) && keyID(page) == key
            let worker = !scenario.serviceWorker || (page.dict("swstate")?.flag("bysw") ?? false)
            survivedAll = survivedAll && idb && local && keyKept && worker
            checkpoints.append([
                "day": day, "clockAdvanced": advanced, "processed": processed,
                "indexedDB": idb, "localStorage": local, "deviceKey": keyKept,
                "serviceWorker": scenario.serviceWorker ? (worker as Any) : ("not used" as Any),
                "page": page.evidence,
            ])
        }
        return [
            "scenario": scenario.name, "host": scenario.host, "limitedToAppBound": scenario.limited,
            "itpEnabledByDefault": enabledByDefault.map { $0 as Any } ?? "no SPI", "itpForcedOn": forcedOn,
            "persist": written.dict("persist").map { $0 as Any } ?? "not asked", "written": written.evidence,
            "steps": steps, "checkpoints": checkpoints, "everythingSurvived": survivedAll,
        ]
    }

    /// `main`: app-bound slots, as the app would run them.
    func testSevenDayRuleOnAppBoundSlots() async throws {
        let scenarios = [
            Scenario(name: "interacted on day 0, no persist()", host: Hosts.numbered[0], limited: true, persist: false, interact: true, serviceWorker: true),
            Scenario(name: "interacted on day 0, persist() called", host: Hosts.numbered[1], limited: true, persist: true, interact: true, serviceWorker: true),
            Scenario(name: "never interacted", host: Hosts.numbered[2], limited: true, persist: false, interact: false, serviceWorker: true),
        ]
        var outcomes: [[String: Any]] = []
        for scenario in scenarios { outcomes.append(await play(scenario, days: [8, 40])) }
        let survived = outcomes.map { $0["everythingSurvived"] as? Bool ?? false }
        Results.record(
            "7-day rule: app-bound slots, ITP's clock moved 8 and 40 days",
            survived.allSatisfy { $0 } ? "pass" : "fail",
            ["survivedByScenario": survived, "scenarios": outcomes])
    }

    /// `nokey`: the same steps on a site that isn't app-bound, where ITP is expected to delete.
    /// If nothing is deleted here either, the run above can't tell "exempt" from "the SPI did nothing".
    func testSevenDayRuleControl() async throws {
        let scenarios = [
            Scenario(name: "control: not app-bound, interacted on day 0", host: Hosts.a, limited: false, persist: false, interact: true, serviceWorker: false),
            Scenario(name: "control: not app-bound, interacted on day 0, persist() called", host: Hosts.b, limited: false, persist: true, interact: true, serviceWorker: false),
        ]
        var outcomes: [[String: Any]] = []
        for scenario in scenarios { outcomes.append(await play(scenario, days: [8, 40])) }
        let survived = outcomes.map { $0["everythingSurvived"] as? Bool ?? false }
        Results.record(
            "control: 7-day rule on a site that isn't app-bound", "info",
            ["survivedByScenario": survived, "scenarios": outcomes])
    }
}
