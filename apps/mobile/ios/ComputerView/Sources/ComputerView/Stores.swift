#if canImport(UIKit) && canImport(WebKit)
import UIKit
import WebKit

/// WebKit's identifier stores: each computer's store is one, named by a UUID.
///
/// `Stores` is plain Swift, with no thread of its own; here it is the main thread's, as WebKit is.
@MainActor
final class WebKitStores: @preconcurrency Stores {
    /// WebKit must be running before its stores are listed or removed: on iOS 27.2, listing them
    /// as the first WebKit call of a process crashes inside WebKit (M2a). A view on a store that
    /// keeps nothing, with nothing loaded, starts it without touching any computer's store.
    private var waker: WKWebView?

    private func wake() {
        guard waker == nil else { return }
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        waker = WKWebView(frame: .zero, configuration: configuration)
    }

    func names(_ then: @escaping (Set<String>) -> Void) {
        wake()
        WKWebsiteDataStore.fetchAllDataStoreIdentifiers { identifiers in
            let names = Set(identifiers.map { $0.uuidString.lowercased() })
            DispatchQueue.main.async { MainActor.assumeIsolated { then(names) } }
        }
    }

    /// WebKit refuses a store that is in use, or was in this process. `names` still lists it, so
    /// its record stays and the next cold start deletes it.
    func delete(_ id: String, _ then: @escaping () -> Void) {
        guard let store = UUID(uuidString: id) else { return then() }
        wake()
        WKWebsiteDataStore.remove(forIdentifier: store) { _ in
            DispatchQueue.main.async { MainActor.assumeIsolated { then() } }
        }
    }

    /// Keeps a store's folder out of backups and transfers to another phone. WebKit keeps an
    /// identifier store under the app's Library, which a backup takes, and the mark stays once
    /// set (M2a). A store with no folder yet is marked the next time: after its page first
    /// loads, and at each start.
    func keepOutOfBackups(_ id: String) {
        guard let bundle = Bundle.main.bundleIdentifier,
            let library = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask).first
        else { return }
        var folder = library.appendingPathComponent("WebKit/\(bundle)/WebsiteDataStore/\(id.lowercased())", isDirectory: true)
        guard FileManager.default.fileExists(atPath: folder.path) else { return }
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? folder.setResourceValues(values)
    }
}
#endif
