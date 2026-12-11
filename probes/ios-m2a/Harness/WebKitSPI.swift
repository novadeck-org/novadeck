import WebKit

/// Probe-only wrappers over the SPI declared in SPI.h. Each checks that the runtime has the
/// selector, and returns nil (or false) when it doesn't, so a missing one is a finding.
@MainActor
enum WebKitSPI {
    static func has(_ store: WKWebsiteDataStore, _ selector: String) -> Bool {
        store.responds(to: NSSelectorFromString(selector))
    }

    /// The app-bound list as WebKit parsed it from Info.plist.
    static func appBoundDomains(_ store: WKWebsiteDataStore) async -> [String]? {
        guard has(store, "_appBoundDomains:") else { return nil }
        return await withCheckedContinuation { continuation in
            store._appBoundDomains { domains in
                continuation.resume(returning: domains.sorted())
            }
        }
    }

    static func statisticsEnabled(_ store: WKWebsiteDataStore) -> Bool? {
        guard has(store, "_resourceLoadStatisticsEnabled") else { return nil }
        return store._resourceLoadStatisticsEnabled
    }

    static func setStatisticsEnabled(_ store: WKWebsiteDataStore, _ enabled: Bool) -> Bool {
        guard has(store, "_setResourceLoadStatisticsEnabled:") else { return false }
        store._resourceLoadStatisticsEnabled = enabled
        return true
    }

    /// Moves ITP's clock forward. WebKit counts each day it passes as a day the store was in use.
    static func advanceTime(_ store: WKWebsiteDataStore, by seconds: TimeInterval) async -> Bool {
        guard has(store, "_setResourceLoadStatisticsTimeAdvanceForTesting:completionHandler:") else { return false }
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            store._setResourceLoadStatisticsTimeAdvanceForTesting(seconds) {
                continuation.resume()
            }
        }
        return true
    }

    /// Runs ITP's classification and data removal now.
    static func processStatistics(_ store: WKWebsiteDataStore) async -> Bool {
        guard has(store, "_processStatisticsAndDataRecords:") else { return false }
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            store._processStatisticsAndDataRecords {
                continuation.resume()
            }
        }
        return true
    }

    /// Tells ITP the person interacted with this site just now.
    static func logUserInteraction(_ store: WKWebsiteDataStore, _ url: URL) async -> Bool {
        guard has(store, "_logUserInteraction:completionHandler:") else { return false }
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            store._logUserInteraction(url) {
                continuation.resume()
            }
        }
        return true
    }

    static func persistedSites(_ store: WKWebsiteDataStore) -> [String]? {
        guard has(store, "_persistedSites") else { return nil }
        return store._persistedSites.map { $0.absoluteString }
    }

    static func setPersistedSites(_ store: WKWebsiteDataStore, _ sites: [URL]) -> Bool {
        guard has(store, "_setPersistedSites:") else { return false }
        store._persistedSites = sites
        return true
    }
}
