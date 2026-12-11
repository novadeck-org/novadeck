import Security
import WebKit
import XCTest

@testable import M2AProbe

/// What one launch of the app leaves for the next: a JSON file in the job's out/ folder, which
/// every simulator on the runner can read. The app's own state (the list, the Keychain item, the
/// stores) stays where the app keeps it.
@MainActor
enum PhaseState {
    static func file(_ name: String) -> URL? {
        guard let out = Results.environment["M2A_OUT"] else { return nil }
        return URL(fileURLWithPath: out).appendingPathComponent("state-\(name).json")
    }

    static func save(_ name: String, _ state: [String: String]) {
        guard let file = file(name), let data = try? JSONSerialization.data(withJSONObject: state, options: [.sortedKeys])
        else { return }
        try? data.write(to: file)
    }

    static func load(_ name: String) -> [String: String]? {
        guard let file = file(name), let data = try? Data(contentsOf: file) else { return nil }
        return try? JSONSerialization.jsonObject(with: data) as? [String: String]
    }
}

extension ProbeCase {
    /// Where the app keeps its list: in its container, as the real one will.
    func bookFile(_ name: String) -> URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("M2AProbe", isDirectory: true)
            .appendingPathComponent("\(name).json")
    }

    func keyID(_ outcome: PageOutcome) -> String { outcome.dict("key")?.text("id") ?? "" }
    /// A page that found the key it expected, already there.
    func keptKey(_ outcome: PageOutcome?, _ expected: String?) -> Bool {
        guard let outcome, let expected, !expected.isEmpty else { return false }
        return !keyIsFresh(outcome) && keyID(outcome) == expected
    }
    func all(_ conditions: Bool...) -> Bool { !conditions.contains(false) }
    func keyIsFresh(_ outcome: PageOutcome) -> Bool { outcome.dict("key")?.flag("fresh") ?? true }

    func describe(_ outcome: StartOutcome) -> String {
        switch outcome {
        case .firstStart: return "firstStart"
        case .finishedFirstStart: return "finishedFirstStart"
        case .match: return "match"
        case .restored(let retired): return "restored(\(retired.count) retired)"
        case .unreadable(let status): return "unreadable(\(status))"
        }
    }

    func describe(_ reading: MarkerReading) -> String {
        switch reading {
        case .present: return "present"
        case .absent: return "absent"
        case .unreadable(let status): return "unreadable(\(status))"
        }
    }
}

let markerService = "dev.novadeck.probe.m2a.install-marker"

/// The first launch on the first simulator: a fresh install.
final class Phase1Tests: ProbeCase {
    /// The install marker's first start, then two computers paired. The next launches check an
    /// ordinary cold start (Phase2Tests) and a restore onto a second device (RestoreTests).
    func testFirstStartAndPairing() async throws {
        // A Keychain item outlives the app's removal, so the test starts by clearing its own.
        let marker = KeychainMarker(service: markerService)
        marker.delete()
        try? FileManager.default.removeItem(at: bookFile("computers"))
        let book = try ComputerBook(file: bookFile("computers"))

        let outcome = try Startup.run(book: book, marker: marker)
        let reading = marker.read()
        let storeA = try book.pair(id: "a", origin: origin(Hosts.a).description, name: "Computer A")
        let storeB = try book.pair(id: "b", origin: origin(Hosts.b).description, name: "Computer B")
        let markerA = short()
        let markerB = short()
        let pageA = await load(open(Hosts.a, store: .identifier(storeA)), Hosts.a, "/slot.html", ops: "sw,idbw:\(markerA),key")
        let pageB = await load(open(Hosts.b, store: .identifier(storeB)), Hosts.b, "/slot.html", ops: "sw,idbw:\(markerB),key")
        let again = try Startup.run(book: try ComputerBook(file: bookFile("computers")), marker: marker)

        PhaseState.save(
            "marker",
            [
                "deviceID": book.state.deviceID ?? "", "storeA": storeA.uuidString, "storeB": storeB.uuidString,
                "keyA": keyID(pageA), "keyB": keyID(pageB), "markerA": markerA, "markerB": markerB,
            ])
        let listHoldsID: Bool = reading == MarkerReading.present(book.state.deviceID ?? "-")
        let pass = all(outcome == StartOutcome.firstStart, listHoldsID, again == StartOutcome.match, keyIsFresh(pageA), keyIsFresh(pageB))
        Results.record(
            "install marker: a first start writes the marker, then the list", pass ? "pass" : "fail",
            [
                "start": describe(outcome), "markerAfter": describe(reading), "secondStart": describe(again),
                "keychainItem": marker.describe(), "listHoldsTheMarkerID": listHoldsID,
                "computerA": pageA.evidence, "computerB": pageB.evidence,
            ])
    }

    /// A first start that dies between writing the marker and the list. Its only state is the
    /// Keychain item and the list file, so the next start is modelled by reading both afresh.
    func testInterruptedFirstStart() async throws {
        let marker = KeychainMarker(service: markerService + ".interrupted")
        marker.delete()
        try? FileManager.default.removeItem(at: bookFile("interrupted"))

        var interrupted = false
        do {
            _ = try Startup.run(book: try ComputerBook(file: bookFile("interrupted")), marker: marker, interruptAfterMarker: true)
        } catch {
            interrupted = true
        }
        let between = marker.read()
        let listBetween = try ComputerBook(file: bookFile("interrupted")).state

        let book = try ComputerBook(file: bookFile("interrupted"))
        let finished = try Startup.run(book: book, marker: marker)
        let after = try Startup.run(book: try ComputerBook(file: bookFile("interrupted")), marker: marker)
        let sameID: Bool = between == MarkerReading.present(book.state.deviceID ?? "-")
        let pass = all(
            interrupted, between != MarkerReading.absent, listBetween.deviceID == nil,
            finished == StartOutcome.finishedFirstStart, sameID, after == StartOutcome.match)
        marker.delete()
        Results.record(
            "install marker: an interrupted first start finishes cleanly", pass ? "pass" : "fail",
            [
                "interruptedBetweenTheTwoWrites": interrupted, "markerThen": describe(between),
                "listHadAnID": listBetween.deviceID != nil, "nextStart": describe(finished),
                "startAfterThat": describe(after), "sameIDInBoth": sameID,
                "note": "one process: each start reads the Keychain item and the list file afresh",
            ])
    }

    /// The branch a locked phone takes, with the read's error injected. A real locked start
    /// can't be made in a simulator: it has no passcode, so the Keychain is never locked.
    func testUnreadableMarkerChangesNothing() async throws {
        struct Locked: MarkerStore {
            func read() -> MarkerReading { .unreadable(errSecInteractionNotAllowed) }
            func write(_ id: String) -> Int32 { errSecInteractionNotAllowed }
        }
        let marker = KeychainMarker(service: markerService + ".locked")
        marker.delete()
        try? FileManager.default.removeItem(at: bookFile("locked"))
        let book = try ComputerBook(file: bookFile("locked"))
        _ = try Startup.run(book: book, marker: marker)
        let store = try book.pair(id: "a", origin: origin(Hosts.a).description, name: "Computer A")
        let before = book.state

        let locked = try Startup.run(book: try ComputerBook(file: bookFile("locked")), marker: Locked())
        let during = try ComputerBook(file: bookFile("locked")).state
        let unlockedBook = try ComputerBook(file: bookFile("locked"))
        let unlocked = try Startup.run(book: unlockedBook, marker: marker)
        let kept: Bool = unlockedBook.storeToOpen(for: "a") == store && unlockedBook.state.deviceID == before.deviceID
        let pass = all(
            locked == StartOutcome.unreadable(errSecInteractionNotAllowed), !locked.storesMayOpen, during == before,
            unlocked == StartOutcome.match, kept)
        marker.delete()
        Results.record(
            "install marker: an unreadable marker changes nothing (error injected)", pass ? "pass" : "fail",
            [
                "startWhileUnreadable": describe(locked), "storesMayOpen": locked.storesMayOpen,
                "listUnchanged": during == before, "startOnceReadable": describe(unlocked),
                "storeAndDeviceIDKept": kept,
            ])
        Results.record(
            "install marker: an ordinary start while the phone is locked", "n/a",
            ["why": "a simulator has no passcode and never locks its Keychain; needs a real iPhone (M2b)"])
    }

    /// Ownership: an active computer, two removed ones, and a store the app never registered.
    /// One removed store is deleted while its view is still open, then again once it's closed;
    /// the other is retired with no delete call at all, as if the app died after the write.
    func testOwnershipSetUp() async throws {
        try? FileManager.default.removeItem(at: bookFile("registry"))
        let book = try ComputerBook(file: bookFile("registry"))
        let active = try book.pair(id: "active", origin: origin(Hosts.numbered[0]).description, name: "Active")
        let removed = try book.pair(id: "removed", origin: origin(Hosts.numbered[1]).description, name: "Removed")
        let orphaned = try book.pair(id: "orphaned", origin: origin(Hosts.numbered[2]).description, name: "Removed, never deleted")
        let unrelated = UUID()

        let activePage = await load(
            open(Hosts.numbered[0], store: .identifier(active)), Hosts.numbered[0], "/slot.html", ops: "sw,idbw:active,key")
        var removedView: ComputerView? = open(Hosts.numbered[1], store: .identifier(removed))
        _ = await load(removedView!, Hosts.numbered[1], "/slot.html", ops: "sw,idbw:removed,key")
        var orphanedView: ComputerView? = open(Hosts.numbered[2], store: .identifier(orphaned))
        _ = await load(orphanedView!, Hosts.numbered[2], "/slot.html", ops: "sw,idbw:orphaned,key")
        var unrelatedView: ComputerView? = open(Hosts.numbered[3], store: .identifier(unrelated))
        let unrelatedPage = await load(unrelatedView!, Hosts.numbered[3], "/slot.html", ops: "sw,idbw:unrelated,key")

        // Remove, with the view still open: the row goes first, then the delete is tried.
        try book.remove(id: "removed")
        let cannotOpen = book.storeToOpen(for: "removed") == nil
        let whileOpen = await StoreReconciler.remove(removed)
        close(removedView!)
        removedView = nil
        var afterClose: [String] = []
        var deletedInThisRun = false
        for _ in 0..<12 {
            await pause(0.5)
            if let error = await StoreReconciler.remove(removed) {
                afterClose.append(error)
            } else {
                deletedInThisRun = true
                break
            }
        }
        let knownAfterRemove = Set(await StoreReconciler.allIdentifiers())

        // The other removed computer: retired, its view closed, and no delete call made.
        close(orphanedView!)
        orphanedView = nil
        try book.remove(id: "orphaned")
        close(unrelatedView!)
        unrelatedView = nil

        PhaseState.save(
            "registry",
            [
                "active": active.uuidString, "removed": removed.uuidString, "orphaned": orphaned.uuidString,
                "unrelated": unrelated.uuidString, "activeKey": keyID(activePage), "unrelatedKey": keyID(unrelatedPage),
            ])
        Results.record(
            "remove: recorded first, then deleted; a store in use can't be deleted", "info",
            [
                "rowUnopenableAtOnce": cannotOpen,
                "deleteWhileItsViewIsOpen": whileOpen ?? "no error",
                "deleteAfterClosingTheView": deletedInThisRun ? "deleted in the same run" : "still refused",
                "refusalsAfterClose": afterClose,
                "attemptsAfterClose": afterClose.count + (deletedInThisRun ? 1 : 0),
                "stillListedByWebKit": knownAfterRemove.contains(removed),
                "retiredInRegistry": book.retired.map { $0.uuidString },
            ])
    }
}

/// The second launch on the first simulator: a cold start on the first launch's data.
final class Phase2Tests: ProbeCase {
    func testColdStart() async throws {
        // Before any web view exists in this process: the retry of every recorded deletion.
        guard let registry = PhaseState.load("registry") else {
            Results.record("ownership registry: only retired stores are deleted", "fail", ["why": "no state from the first launch"])
            return
        }
        let ids = ["active", "removed", "orphaned", "unrelated"].reduce(into: [String: UUID]()) {
            $0[$1] = UUID(uuidString: registry[$1] ?? "")
        }
        let book = try ComputerBook(file: bookFile("registry"))
        let knownBefore = Set(await StoreReconciler.allIdentifiers())
        let retiredBefore = book.retired.map { $0.uuidString }
        let report = await StoreReconciler.reconcile(book)
        let knownAfter = Set(await StoreReconciler.allIdentifiers())

        var activePage: PageOutcome?
        var unrelatedPage: PageOutcome?
        if let active = book.storeToOpen(for: "active") {
            activePage = await load(
                open(Hosts.numbered[0], store: .identifier(active)), Hosts.numbered[0], "/slot.html", ops: "swstate,idbr,key")
        }
        if let unrelated = ids["unrelated"] {
            unrelatedPage = await load(
                open(Hosts.numbered[3], store: .identifier(unrelated)), Hosts.numbered[3], "/slot.html", ops: "swstate,idbr,key")
        }
        let listed: (String, Set<UUID>) -> Bool = { name, set in ids[name].map { set.contains($0) } ?? false }
        let retiredGone = !listed("removed", knownAfter) && !listed("orphaned", knownAfter)
        let othersKept = listed("active", knownAfter) && listed("unrelated", knownAfter)
        let activeIntact: Bool = activePage?.string("idbr") == "active" && keptKey(activePage, registry["activeKey"])
        let unrelatedIntact: Bool = unrelatedPage?.string("idbr") == "unrelated" && keptKey(unrelatedPage, registry["unrelatedKey"])
        var listedBefore: [String: Bool] = [:]
        var listedAfter: [String: Bool] = [:]
        for name in ["active", "removed", "orphaned", "unrelated"] {
            listedBefore[name] = listed(name, knownBefore)
            listedAfter[name] = listed(name, knownAfter)
        }
        let registryPass: Bool = retiredGone && othersKept && activeIntact && unrelatedIntact && book.retired.isEmpty
        Results.record(
            "ownership registry: only retired stores are deleted", registryPass ? "pass" : "fail",
            [
                "listedBefore": listedBefore, "listedAfter": listedAfter,
                "retiredInRegistryBefore": retiredBefore, "reconcile": report.json,
                "retiredLeftInRegistry": book.retired.map { $0.uuidString },
                "activeComputer": activePage?.evidence ?? "not opened", "unrelatedStore": unrelatedPage?.evidence ?? "not opened",
            ])

        // The install marker on an ordinary cold start: a match, and the key is still there.
        guard let state = PhaseState.load("marker") else { return }
        let marker = KeychainMarker(service: markerService)
        let computers = try ComputerBook(file: bookFile("computers"))
        let outcome = try Startup.run(book: computers, marker: marker)
        var pageA: PageOutcome?
        if outcome.storesMayOpen, let storeA = computers.storeToOpen(for: "a") {
            pageA = await load(open(Hosts.a, store: .identifier(storeA)), Hosts.a, "/slot.html", ops: "swstate,idbr,key")
        }
        let sameDevice: Bool = computers.state.deviceID == state["deviceID"]
        let markerRead: Bool = pageA?.string("idbr") == state["markerA"]
        let pass = all(outcome == StartOutcome.match, sameDevice, keptKey(pageA, state["keyA"]), markerRead)
        Results.record(
            "install marker: an ordinary cold start keeps every store and the device id", pass ? "pass" : "fail",
            ["start": describe(outcome), "sameDeviceID": sameDevice, "computerA": pageA?.evidence ?? "not opened"])
    }
}

/// On a second simulator, after the first one's data was copied into the app's container there:
/// a restore onto another device, with the web view's bytes present and the Keychain item not.
final class RestoreTests: ProbeCase {
    func testRestoreOntoASecondDevice() async throws {
        guard let state = PhaseState.load("marker"),
            let oldA = UUID(uuidString: state["storeA"] ?? ""),
            let oldB = UUID(uuidString: state["storeB"] ?? "")
        else {
            Results.record("install marker: a restore onto a second device", "fail", ["why": "no state from the first device"])
            return
        }
        let marker = KeychainMarker(service: markerService)
        let reading = marker.read()
        let bytesPresent = Set(await StoreReconciler.allIdentifiers())
        let book = try ComputerBook(file: bookFile("computers"))
        let listCameAlong: Bool = book.state.deviceID == state["deviceID"]

        // Before any view opens.
        let outcome = try Startup.run(book: book, marker: marker)
        let rows = book.state.computers.map { "\($0.id):\($0.state.rawValue)" }
        let gateClosed = book.storeToOpen(for: "a") == nil && book.storeToOpen(for: "b") == nil
        let markerNow: MarkerReading = marker.read()
        let adopted: Bool = markerNow == MarkerReading.present(book.state.deviceID ?? "-") && book.state.deviceID != state["deviceID"]

        // What the gate keeps closed: the old store, opened directly, past the list. This is the
        // control, and it also leaves the store in use, so its deletion is deferred for real.
        var control: ComputerView? = open(Hosts.a, store: .identifier(oldA))
        let restoredBytes = await load(control!, Hosts.a, "/slot.html", ops: "swstate,idbr,key")
        let deleteWhileOpen = await StoreReconciler.remove(oldA)

        // Pair again: a fresh store id, a fresh key.
        let newA = try book.pairAgain(id: "a")
        let repaired = await load(open(Hosts.a, store: .identifier(newA)), Hosts.a, "/slot.html", ops: "sw,idbw:repaired,key")

        close(control!)
        control = nil
        let report = await StoreReconciler.reconcile(book)

        PhaseState.save(
            "restore",
            [
                "deviceID": book.state.deviceID ?? "", "newA": newA.uuidString, "newKeyA": keyID(repaired),
                "oldA": oldA.uuidString, "oldB": oldB.uuidString,
            ])
        let retiredBoth: Bool
        if case .restored(let retired) = outcome {
            retiredBoth = Set(retired) == Set([oldA.uuidString, oldB.uuidString])
        } else {
            retiredBoth = false
        }
        let newKey: Bool = keyIsFresh(repaired) && keyID(repaired) != (state["keyA"] ?? "")
        let pass = all(reading == MarkerReading.absent, retiredBoth, gateClosed, adopted, newA != oldA, newKey)
        Results.record(
            "install marker: a restore onto a second device retires every store", pass ? "pass" : "fail",
            [
                "markerOnThisDevice": describe(reading), "listCameWithTheRestore": listCameAlong,
                "storeBytesCameWithTheRestore": ["a": bytesPresent.contains(oldA), "b": bytesPresent.contains(oldB)],
                "start": describe(outcome), "rows": rows, "noStoreMayOpen": gateClosed, "listAdoptedThisDevice": adopted,
                "pairAgainGetsAFreshStore": newA != oldA, "pairAgainKey": repaired.evidence,
                "deleteOfOldStoreWhileInUse": deleteWhileOpen ?? "no error", "reconcileInTheSameRun": report.json,
            ])
        let oldMarkerRead: Bool = restoredBytes.string("idbr") == state["markerA"]
        Results.record(
            "control: what a restored store holds when opened past the gate", "info",
            [
                "page": restoredBytes.evidence,
                "markerReadable": oldMarkerRead, "oldKeyUsable": keptKey(restoredBytes, state["keyA"]),
            ])
    }

    /// The next cold start on the second device: a match, so the fresh pairing isn't retired
    /// again; the fresh key still works; the old stores are gone or can't be opened.
    func testColdStartAfterTheRestore() async throws {
        guard let state = PhaseState.load("restore"),
            let oldA = UUID(uuidString: state["oldA"] ?? ""),
            let oldB = UUID(uuidString: state["oldB"] ?? "")
        else {
            Results.record("install marker: the cold start after a restore", "fail", ["why": "no state from the restore"])
            return
        }
        let marker = KeychainMarker(service: markerService)
        let book = try ComputerBook(file: bookFile("computers"))
        let outcome = try Startup.run(book: book, marker: marker)
        let report = await StoreReconciler.reconcile(book)
        let known = Set(await StoreReconciler.allIdentifiers())
        var pageA: PageOutcome?
        let storeA = book.storeToOpen(for: "a")
        if let storeA {
            pageA = await load(open(Hosts.a, store: .identifier(storeA)), Hosts.a, "/slot.html", ops: "swstate,idbr,key")
        }
        let freshKeyWorks: Bool = keptKey(pageA, state["newKeyA"])
        let opensTheNewStore: Bool = storeA?.uuidString == state["newA"]
        let oldAInactive: Bool = book.state.owned[oldA.uuidString] != Ownership.active
        let oldBInactive: Bool = book.state.owned[oldB.uuidString] != Ownership.active
        let oldUnusable: Bool = all(opensTheNewStore, book.storeToOpen(for: "b") == nil, oldAInactive, oldBInactive)
        let pass = all(outcome == StartOutcome.match, freshKeyWorks, oldUnusable)
        Results.record(
            "install marker: after a restore and a re-pair, the fresh key survives a cold start", pass ? "pass" : "fail",
            [
                "start": describe(outcome), "freshKeyStillWorks": freshKeyWorks, "computerA": pageA?.evidence ?? "not opened",
                "computerBStillNeedsPairing": book.storeToOpen(for: "b") == nil,
                "oldStoresStillListedByWebKit": ["a": known.contains(oldA), "b": known.contains(oldB)],
                "reconcileAtColdStart": report.json,
            ])
    }
}
