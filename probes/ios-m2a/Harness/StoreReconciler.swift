import Foundation
import WebKit

/// Deletes retired stores, and only those: a store whose UUID isn't in the app's registry is
/// never touched, whatever WebKit lists.
@MainActor
enum StoreReconciler {
    struct Report {
        var attempted: [String] = []
        var errors: [String: String] = [:]
        var confirmedGone: [String] = []
        var stillThere: [String] = []
        var knownAfter: [String] = []

        var json: [String: Any] {
            [
                "attempted": attempted, "errors": errors, "confirmedGone": confirmedGone,
                "stillThere": stillThere, "identifierStoresKnownAfter": knownAfter,
            ]
        }
    }

    static func allIdentifiers() async -> [UUID] {
        await withCheckedContinuation { continuation in
            WKWebsiteDataStore.fetchAllDataStoreIdentifiers { identifiers in
                continuation.resume(returning: identifiers)
            }
        }
    }

    /// Asks WebKit to delete one store. Nil when it says it did.
    static func remove(_ store: UUID) async -> String? {
        await withCheckedContinuation { continuation in
            WKWebsiteDataStore.remove(forIdentifier: store) { error in
                if let error {
                    let ns = error as NSError
                    continuation.resume(returning: "\(ns.domain) \(ns.code): \(ns.localizedDescription)")
                } else {
                    continuation.resume(returning: nil)
                }
            }
        }
    }

    /// Retries every retired store, then clears the record of each one WebKit no longer lists.
    static func reconcile(_ book: ComputerBook) async -> Report {
        var report = Report()
        let retired = book.retired
        for store in retired {
            report.attempted.append(store.uuidString)
            if let error = await remove(store) { report.errors[store.uuidString] = error }
        }
        let known = Set(await allIdentifiers())
        report.knownAfter = known.map { $0.uuidString }.sorted()
        for store in retired {
            if known.contains(store) {
                report.stillThere.append(store.uuidString)
            } else {
                try? book.forget(store)
                report.confirmedGone.append(store.uuidString)
            }
        }
        return report
    }
}
