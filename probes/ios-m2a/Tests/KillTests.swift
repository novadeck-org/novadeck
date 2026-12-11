import Darwin
import WebKit
import XCTest

@testable import M2AProbe

/// A store made, written to, and the app killed a moment later. Android's WebView lists a new
/// profile lazily, so a kill in that window leaves data on disk that nothing lists, and a later
/// profile can pick it up. This asks the same of `WKWebsiteDataStore(forIdentifier:)`.
final class KillTests: ProbeCase {
    /// Everything in the app's container whose path holds the store's UUID, relative to the
    /// container, shortest first.
    private func onDisk(_ store: UUID) -> [String] {
        let home = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)
        let base = home.standardizedFileURL.path
        let needle = store.uuidString.lowercased()
        var found: [String] = []
        guard let walker = FileManager.default.enumerator(at: home, includingPropertiesForKeys: nil) else { return [] }
        for case let url as URL in walker {
            let path = url.standardizedFileURL.path
            guard path.lowercased().contains(needle) else { continue }
            found.append(path.hasPrefix(base) ? String(path.dropFirst(base.count)) : path)
        }
        return found.sorted { $0.count < $1.count }
    }

    private func roots(_ paths: [String], _ store: UUID) -> [String] {
        paths.filter { $0.lowercased().hasSuffix(store.uuidString.lowercased()) }
    }

    /// The first launch: it ends by killing its own process, as hard as the system would.
    func testWriteThenKill() async throws {
        // First another store and page, so WebKit's processes are up and the time from making
        // the store to the kill is the store's own, not a cold start's.
        let warm = await load(open(Hosts.b, store: .identifier(UUID())), Hosts.b, "/slot.html", ops: "idbw:warm")
        let store = UUID()
        let marker = short()
        let made = Date()
        let view = open(Hosts.a, store: .identifier(store))
        let page = await load(view, Hosts.a, "/slot.html", ops: "idbw:\(marker),lsw:\(marker),key")
        let written = Date().timeIntervalSince(made)
        let listed = Set(await StoreReconciler.allIdentifiers()).contains(store)
        let paths = onDisk(store)
        PhaseState.save(
            "kill",
            [
                "store": store.uuidString, "marker": marker, "key": keyID(page),
                "wrote": (page.json?["idbw"] as? Bool) == true ? "yes" : "no",
                "secondsFromStoreToWrite": String(format: "%.2f", written),
                "listedBeforeTheKill": listed ? "yes" : "no",
                "warmedUp": warm.json != nil ? "yes" : "no",
                "pathsBeforeTheKill": String(paths.count),
                "secondsFromStoreToKill": String(format: "%.2f", Date().timeIntervalSince(made)),
            ])
        kill(getpid(), SIGKILL)
    }

    /// The next start, on what the kill left.
    func testTheStartAfterTheKill() async throws {
        guard let state = PhaseState.load("kill"), let store = UUID(uuidString: state["store"] ?? "") else {
            Results.record("a store made, written to, then the app killed", "fail", ["why": "no state from the killed launch"])
            return
        }
        // Before any web view or store exists in this process.
        let listedAtStart = Set(await StoreReconciler.allIdentifiers()).contains(store)
        let pathsAtStart = onDisk(store)

        // A new UUID on the same origin, while the killed store's data is on disk.
        let stranger = UUID()
        var strangerView: ComputerView? = open(Hosts.a, store: .identifier(stranger))
        let strangerPage = await load(strangerView!, Hosts.a, "/slot.html", ops: "idbr,lsr,key")
        let strangerSeesNothing: Bool =
            strangerPage.json != nil && strangerPage.string("idbr") == nil && strangerPage.string("lsr") == nil
            && keyIsFresh(strangerPage)
        close(strangerView!)
        strangerView = nil

        // The same UUID again.
        var view: ComputerView? = open(Hosts.a, store: .identifier(store))
        let page = await load(view!, Hosts.a, "/slot.html", ops: "idbr,lsr,key")
        let markerBack: Bool = page.string("idbr") == state["marker"]
        let localBack: Bool = page.string("lsr") == state["marker"]
        let keyBack: Bool = keptKey(page, state["key"])
        close(view!)
        view = nil

        // Remove it, and look at the disk.
        var refusals: [String] = []
        var removed = false
        for _ in 0..<20 {
            if let error = await StoreReconciler.remove(store) {
                refusals.append(error)
                await pause(0.5)
            } else {
                removed = true
                break
            }
        }
        await pause(1)
        let listedAfterRemove = Set(await StoreReconciler.allIdentifiers()).contains(store)
        let pathsAfterRemove = onDisk(store)

        // A new UUID after the removal, and the old UUID made again.
        let later = UUID()
        let laterPage = await load(open(Hosts.a, store: .identifier(later)), Hosts.a, "/slot.html", ops: "idbr,lsr,key")
        let laterSeesNothing: Bool =
            laterPage.json != nil && laterPage.string("idbr") == nil && laterPage.string("lsr") == nil && keyIsFresh(laterPage)
        let againPage = await load(open(Hosts.a, store: .identifier(store)), Hosts.a, "/slot.html", ops: "idbr,lsr,key")
        let againSeesNothing: Bool =
            againPage.json != nil && againPage.string("idbr") == nil && againPage.string("lsr") == nil && keyIsFresh(againPage)

        let consistent: Bool = listedAtStart == !roots(pathsAtStart, store).isEmpty
        let pass = all(
            state["wrote"] == "yes", consistent, strangerSeesNothing, removed, !listedAfterRemove,
            pathsAfterRemove.isEmpty, laterSeesNothing, againSeesNothing)
        Results.record(
            "a store made, written to, then the app killed: listed, reopened, removed", pass ? "pass" : "fail",
            [
                "killedLaunch": state,
                "listedAtNextStart": listedAtStart,
                "onDiskAtNextStart": ["count": pathsAtStart.count, "roots": roots(pathsAtStart, store)],
                "listedMatchesDisk": consistent,
                "sameUUIDGetsItsDataBack": ["indexedDB": markerBack, "localStorage": localBack, "deviceKey": keyBack],
                "sameUUIDPage": page.evidence,
                "newUUIDSeesNothing": strangerSeesNothing, "newUUIDPage": strangerPage.evidence,
                "removeSucceeded": removed, "removeRefusals": refusals,
                "listedAfterRemove": listedAfterRemove,
                "onDiskAfterRemove": ["count": pathsAfterRemove.count, "paths": Array(pathsAfterRemove.prefix(12))],
                "newUUIDAfterRemoveSeesNothing": laterSeesNothing,
                "sameUUIDMadeAgainSeesNothing": againSeesNothing, "sameUUIDMadeAgainPage": againPage.evidence,
            ])
    }
}
