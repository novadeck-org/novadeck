import Foundation

/// What reading the install marker gave.
public enum MarkerRead: Equatable {
    case absent
    case value(String)

    /// The read failed. Nothing may open and nothing may be deleted until one succeeds.
    case unreadable
}

/// The install marker: an item a backup never carries to another phone, so it tells a restored
/// list from this phone's own. `Marker.swift` is the real one, in the Keychain.
public protocol Marker {
    func read() -> MarkerRead
    func write(_ id: String) throws
}

/// Where the list is kept. `save` is one atomic write.
public protocol ListFile {
    func load() throws -> Computers
    func save(_ computers: Computers) throws
}

/// WebKit's identifier stores, as the keeper's caller needs them. `Stores.swift` is the real one.
/// Both answer on the thread that asked.
public protocol Stores {
    /// Every identifier store WebKit lists now.
    func names(_ then: @escaping (Set<String>) -> Void)

    /// Asks WebKit to delete the store. It may refuse; `names` says whether it went.
    func delete(_ id: String, _ then: @escaping () -> Void)
}

/// Why no computer may open.
public enum Blocked: Equatable {
    /// The phone hasn't been unlocked since it started, so the marker can't be read.
    case locked
}

/// How a cold start's marker check came out.
public enum Start: Equatable {
    case first, match, restore, unreadable
}

/// A link's computer, ready to open.
public struct Added: Equatable {
    public let row: Row
    /// Listed and paired already: it opens as it is, and the link goes unused.
    public let already: Bool
}

public enum KeeperError: Error {
    /// The marker can't be read, so nothing may be added or opened.
    case blocked
}

/// Keeps the list and the stores behind it in step, through every crash (mobile-rfc §3.2): the
/// install marker, the ownership registry, and Remove, which is recorded first and deleted
/// after. It decides and records. Asking WebKit what it lists, and to delete, is the caller's:
/// `settle` takes the one and names the other.
///
/// One keeper lives as long as the process. A store this process opened is never counted as
/// gone by it: WebKit refuses to delete one, or deletes it late, so its record waits for the
/// next start (M2a).
public final class Keeper {
    private let file: ListFile
    private let marker: Marker
    private let newId: () -> String
    private let now: () -> Int64

    public private(set) var computers = Computers()
    public private(set) var blocked: Blocked?
    private var started: Start?

    /// Stores a view of this process opened.
    private var opened: Set<String> = []

    public init(file: ListFile, marker: Marker, newId: @escaping () -> String, now: @escaping () -> Int64) {
        self.file = file
        self.marker = marker
        self.newId = newId
        self.now = now
    }

    private func save(_ next: Computers) throws {
        try file.save(next)
        computers = next
    }

    /// The cold start, before any computer's store is touched: the list, then the marker. It
    /// runs once per process, unless the phone was locked: then it changed nothing, and runs
    /// again when asked.
    @discardableResult
    public func start() -> Start {
        if let started, started != .unreadable { return started }
        let outcome = (try? checkMarker()) ?? .unreadable
        started = outcome
        blocked = outcome == .unreadable ? .locked : nil
        return outcome
    }

    /// The marker's three outcomes. A match changes nothing. A marker that is definitely absent
    /// or different means the list came from a backup: one write retires every store it names
    /// and adopts this device, so a restored store is never opened, even while its deletion
    /// waits. A list or a marker that can't be read changes nothing.
    private func checkMarker() throws -> Start {
        let loaded = try file.load()
        let found: String?
        switch marker.read() {
        case .unreadable: return .unreadable
        case .absent: found = nil
        case .value(let id): found = id
        }
        computers = loaded
        if let listed = loaded.deviceId, listed == found { return .match }
        // The marker first, then the list: an interruption between them is finished next time.
        let id: String
        if let found {
            id = found
        } else {
            id = newId()
            try marker.write(id)
        }
        if loaded.deviceId == nil, loaded.pool == nil, loaded.stores.isEmpty {
            try save(loaded.with { $0.deviceId = id })
            return .first
        }
        try save(
            loaded.with {
                $0.deviceId = id
                // A row that was being removed is gone for good; its store is in the records.
                $0.pool = loaded.pool.flatMap { row in
                    guard !row.disabled else { return nil }
                    return row.with {
                        $0.storeId = nil
                        $0.pairAgain = true
                        $0.permanent = true
                    }
                }
                $0.deletions = unique(loaded.deletions + [loaded.pool?.storeId].compactMap { $0 })
            })
        return .restore
    }

    private func unique(_ ids: [String]) -> [String] {
        var seen: Set<String> = []
        return ids.filter { seen.insert($0).inserted }
    }

    /// Brings the records in step with the stores WebKit lists now, and names the stores to ask
    /// it to delete. Called at each cold start before any store is opened, and after a Remove:
    /// once with what WebKit lists, and once more after the deletes it named were tried.
    ///
    /// A store of the app's own that no row holds is deleted like a removed one. A record is
    /// cleared once WebKit no longer lists its store. Only ids in the registry are ever named.
    public func settle(listed: Set<String>) throws -> [String] {
        guard blocked == nil, started != nil else { return [] }
        let held = computers.pool?.storeId
        let orphans = computers.stores.filter { held != $0 && !computers.deletions.contains($0) }
        let recorded = computers.deletions + orphans
        let gone = Set(recorded.filter { !listed.contains($0) && !opened.contains($0) })
        let next = computers.with {
            $0.deletions = recorded.filter { !gone.contains($0) }
            $0.stores = computers.stores.filter { !gone.contains($0) }
            if let row = computers.pool, row.disabled, row.storeId.map(gone.contains) == true { $0.pool = nil }
        }
        if next != computers { try save(next) }
        return next.deletions.filter { !opened.contains($0) && computers.stores.contains($0) }
    }

    /// Settles with WebKit itself: what it lists, the deletes that names, and what it lists
    /// after. `done` hears of a list that couldn't be saved.
    public func settle(with stores: Stores, then done: @escaping (Error?) -> Void) {
        stores.names { listed in
            do {
                let pending = try self.settle(listed: listed)
                guard !pending.isEmpty else { return done(nil) }
                self.delete(pending[...], from: stores) {
                    stores.names { after in
                        do {
                            _ = try self.settle(listed: after)
                            done(nil)
                        } catch {
                            done(error)
                        }
                    }
                }
            } catch {
                done(error)
            }
        }
    }

    private func delete(_ ids: ArraySlice<String>, from stores: Stores, then done: @escaping () -> Void) {
        guard let id = ids.first else { return done() }
        stores.delete(id) { self.delete(ids.dropFirst(), from: stores, then: done) }
    }

    /// A view of this process is about to open the store.
    public func opening(_ store: String) {
        opened.insert(store)
    }

    public var current: Row? {
        guard let row = computers.pool, !row.disabled else { return nil }
        return row
    }

    public func listed() -> [Row] {
        [current].compactMap { $0 }
    }

    /// Whether a row may open now: nothing blocks the app, the row isn't being removed, and its
    /// store is one the registry records and no deletion waits on. A list that names any other
    /// store was damaged or edited, and opening it would make a store nobody wrote down.
    public func mayOpen(_ row: Row) -> Bool {
        guard blocked == nil, started != nil, current?.id == row.id, let store = row.storeId, current?.storeId == store else { return false }
        return computers.stores.contains(store) && !computers.deletions.contains(store)
    }

    /// The row a link's computer opens in, saved before anything loads, so a key the loader
    /// makes is never orphaned. There is one row for an origin: a computer listed and paired
    /// opens as it is; one not finished takes the new link in the store it has; one that must
    /// pair again, or a new one, gets a new store.
    ///
    /// The new store's id goes into the registry in a write of its own, and the row in the
    /// next. So by the time the store is made, the list and the copy one save behind it
    /// (`Files.swift`) both hold its id: if the file is damaged and the copy is used, the store
    /// is still the app's, no row holds it, and the next start deletes it.
    public func add(origin: String) throws -> Added {
        guard blocked == nil, started != nil else { throw KeeperError.blocked }
        let row = current
        guard !computers.unconfirmed, row == nil || row?.origin == origin else { throw KeeperError.blocked }
        if let row, row.permanent, !row.pairAgain { return Added(row: row, already: true) }
        if let row, row.storeId != nil { return Added(row: row, already: false) }
        let store = newId()
        let next =
            row?.with { $0.storeId = store }
            ?? Row(id: newId(), name: "Novadeck", origin: origin, storeId: store, permanent: false, added: now())
        try save(computers.with { $0.stores = computers.stores + [store] })
        try save(
            computers.with {
                $0.pool = next
            })
        return Added(row: next, already: false)
    }

    /// The loader signed in, or the computer's own page opened: the row is here to stay.
    public func paired(_ id: String) throws {
        guard let row = computers.row(id), !(row.permanent && !row.pairAgain) else { return }
        try save(
            computers.withRow(id) {
                $0.permanent = true
                $0.pairAgain = false
            })
    }

    /// The loader said this pairing failed for good. A row that never finished goes, with its
    /// store. One that must pair again keeps its place and loses the store this attempt used. A
    /// paired row ignores it. Returns whether anything changed; the caller then settles.
    public func unpaired(_ id: String) throws -> Bool {
        guard let row = computers.row(id), !row.disabled, !(row.permanent && !row.pairAgain) else { return false }
        if !row.pairAgain {
            try remove(id)
            return true
        }
        guard let store = row.storeId else { return false }
        try save(
            computers.withRow(id) { $0.storeId = nil }.with { $0.deletions = unique($0.deletions + [store]) })
        return true
    }

    /// Record the warning and retire the store together, before loading the sign-out page.
    /// After a crash the next start still reports that the old pool may not have heard.
    public func beginUnpair(_ id: String) throws -> Row {
        guard let row = current, row.id == id, blocked == nil else { throw KeeperError.blocked }
        try retire(row, warn: row.storeId != nil)
        return row
    }

    private func retire(_ row: Row, warn: Bool) throws {
        try save(computers.with { next in
            next.pool = row.storeId == nil ? nil : row.with { $0.disabled = true }
            if let store = row.storeId { next.deletions = unique(computers.deletions + [store]) }
            next.unconfirmed = computers.unconfirmed || warn
        })
    }

    public func acknowledge() throws {
        if computers.unconfirmed { try save(computers.with { $0.unconfirmed = false }) }
    }

    public func remove(_ id: String) throws {
        guard let row = computers.row(id), !row.disabled else { return }
        try retire(row, warn: false)
    }

    /// Whether a removed computer's store is still to be deleted: at the next start, then.
    public func awaits(_ id: String) -> Bool {
        computers.row(id) != nil
    }

    public func rename(_ id: String, to name: String) throws {
        let trimmed = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(60))
        guard !trimmed.isEmpty, computers.row(id) != nil else { return }
        try save(computers.withRow(id) { $0.name = trimmed })
    }

    /// Remembers what the person answered our own prompt, for the things it asked about.
    public func remember(_ id: String, camera: Bool, mic: Bool, allow: Bool) throws {
        guard computers.row(id) != nil else { return }
        let answer: Answer = allow ? .granted : .denied
        try save(
            computers.withRow(id) {
                if camera { $0.camera = answer }
                if mic { $0.mic = answer }
            })
    }

    /// The app's own stores, and whether each is on its way out.
    public func stores() -> [(id: String, removing: Bool)] {
        computers.stores.map { (id: $0, removing: computers.deletions.contains($0)) }
    }
}

/// What to do when a computer's page asks for the camera or the microphone (mobile-rfc §3.4).
public enum Decision: Equatable {
    case grant, deny, ask
}

/// Answers from what the person told our own prompt before, for exactly what is asked now.
public func decide(_ row: Row, camera: Bool, mic: Bool) -> Decision {
    let answers = (camera ? [row.camera] : []) + (mic ? [row.mic] : [])
    if answers.isEmpty || answers.contains(.denied) { return .deny }
    return answers.allSatisfy { $0 == .granted } ? .grant : .ask
}
