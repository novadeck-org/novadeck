import WebKit
import XCTest

@testable import M2AProbe

/// M2a: where identifier stores live, whether a backup would take them, and `persist()`.
final class StorageTests: ProbeCase {
    private func excluded(_ url: URL) -> Bool? {
        try? url.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup
    }

    private func relative(_ url: URL, to home: URL) -> String {
        let path = url.standardizedFileURL.path
        let base = home.standardizedFileURL.path
        return path.hasPrefix(base) ? String(path.dropFirst(base.count)) : path
    }

    /// Everything in the app's container whose path holds the store's UUID.
    private func survey(_ store: UUID, home: URL) -> (roots: [URL], entries: [[String: Any]]) {
        var roots: [URL] = []
        var entries: [[String: Any]] = []
        let keys: [URLResourceKey] = [.isDirectoryKey, .isExcludedFromBackupKey, .fileSizeKey]
        guard let walker = FileManager.default.enumerator(at: home, includingPropertiesForKeys: keys) else { return ([], []) }
        let needle = store.uuidString.lowercased()
        for case let url as URL in walker {
            let path = url.path.lowercased()
            guard path.contains(needle) else { continue }
            if url.lastPathComponent.lowercased() == needle { roots.append(url) }
            let values = try? url.resourceValues(forKeys: Set(keys))
            let below = path.components(separatedBy: needle).last ?? ""
            let depth = below.split(separator: "/").count
            if depth <= 3 && entries.count < 70 {
                entries.append([
                    "path": relative(url, to: home),
                    "dir": values?.isDirectory ?? false,
                    "excludedFromBackup": values?.isExcludedFromBackup ?? false,
                ])
            }
        }
        return (roots, entries)
    }

    func testWhereIdentifierStoresLive() async throws {
        let home = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)
        let store = UUID()
        var view: ComputerView? = open(Hosts.a, store: .identifier(store))
        let page = await load(view!, Hosts.a, "/slot.html", ops: "sw,idbw:stored,lsw:stored,key")
        await pause(2)
        let first = survey(store, home: home)
        let roots = first.roots.map { relative($0, to: home) }
        let inCaches = !roots.isEmpty && roots.allSatisfy { $0.hasPrefix("/Library/Caches/") }
        let inTmp = !roots.isEmpty && roots.allSatisfy { $0.hasPrefix("/tmp/") }

        let rootsExcludedBefore: [Bool] = first.roots.map { excluded($0) ?? false }

        // Can the app leave a store out of a backup itself? Mark each root, then use the store
        // again from a new view and see whether the mark is still there.
        var markErrors: [String] = []
        for var root in first.roots {
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            do { try root.setResourceValues(values) } catch { markErrors.append(error.localizedDescription) }
        }
        let markedNow = first.roots.map { excluded($0) ?? false }
        close(view!)
        view = nil
        let again = open(Hosts.a, store: .identifier(store))
        let second = await load(again, Hosts.a, "/slot.html", ops: "swstate,idbw:again,idbr,key")
        await pause(2)
        let markedLater = first.roots.map { excluded($0) ?? false }
        let after = survey(store, home: home)
        let excludedLater: [String] = after.entries.compactMap { entry in
            (entry["excludedFromBackup"] as? Bool) == true ? entry["path"] as? String : nil
        }
        let canMark: Bool = markErrors.isEmpty && !markedNow.isEmpty && markedNow.allSatisfy { $0 }
        let markKept: Bool = !markedLater.isEmpty && markedLater.allSatisfy { $0 }

        Results.record(
            "where identifier stores live, and whether a backup takes them", "info",
            [
                "store": store.uuidString,
                "roots": roots,
                "rootsExcludedByWebKit": rootsExcludedBefore,
                "underLibraryCaches": inCaches, "underTmp": inTmp,
                "entries": first.entries,
                "appCanMarkARootExcluded": canMark,
                "markErrors": markErrors,
                "markStillThereAfterReuse": markKept,
                "excludedAfterReuse": excludedLater,
                "page": page.evidence, "pageAfterReuse": second.evidence,
                "note": "a simulator makes no iCloud or Quick Start backup: this is the path and the exclusion flag, not a backup's contents",
            ])
    }

    /// `navigator.storage.persist()` in a computer view, and again on a second visit.
    func testPersist() async throws {
        let store = UUID()
        let dataStore = WKWebsiteDataStore(forIdentifier: store)
        let sitesBefore = WebKitSPI.persistedSites(dataStore)
        let view = open(Hosts.a, store: .identifier(store))
        let first = await load(view, Hosts.a, "/slot.html", ops: "persist,est")
        let second = await load(view, Hosts.a, "/slot.html", ops: "persist")
        let sitesAfter = WebKitSPI.persistedSites(dataStore)
        let granted = first.dict("persist")?.flag("granted") ?? false
        let remembered = second.dict("persist")?.flag("before") ?? false
        Results.record(
            "navigator.storage.persist() in a computer view", granted ? "pass" : "info",
            [
                "granted": granted, "persistedOnTheNextVisit": remembered,
                "first": first.evidence, "second": second.evidence,
                "persistedSitesSPIBefore": sitesBefore ?? ["<no SPI>"], "persistedSitesSPIAfter": sitesAfter ?? ["<no SPI>"],
            ])
    }
}
