import Foundation
import Security

/// A computer in the app's list. It holds no key: the key is in the computer's store.
struct Computer: Codable, Equatable {
    enum State: String, Codable {
        case paired
        case pairAgain
    }

    var id: String
    var origin: String
    var name: String
    var state: State
    /// The identifier store this computer opens in. None while it needs pairing again.
    var storeID: String?
}

/// Whether a store the app made is still in use, or waits to be deleted.
enum Ownership: String, Codable {
    case active
    case retired
}

struct BookState: Codable, Equatable {
    /// The install marker's id this list belongs to.
    var deviceID: String?
    var computers: [Computer] = []
    /// The ownership registry: every identifier store the app made, by UUID. WebKit names stores
    /// by bare UUIDs, so this is the only record of which ones are the app's. A UUID is written
    /// here before its store exists, and stays until the store is confirmed gone.
    var owned: [String: Ownership] = [:]
}

enum BookError: Error {
    case unknownComputer(String)
    case interrupted
}

/// The native list of computers with its ownership registry, in one file. Every change is one
/// atomic write, so a crash leaves either the old state or the new one.
final class ComputerBook {
    let file: URL
    private(set) var state: BookState

    init(file: URL) throws {
        self.file = file
        if FileManager.default.fileExists(atPath: file.path) {
            state = try JSONDecoder().decode(BookState.self, from: Data(contentsOf: file))
        } else {
            state = BookState()
        }
    }

    private func commit(_ next: BookState) throws {
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        try encoder.encode(next).write(to: file, options: .atomic)
        state = next
    }

    var isEmpty: Bool { state.computers.isEmpty && state.owned.isEmpty }

    var retired: [UUID] {
        state.owned.filter { $0.value == .retired }.keys.sorted().compactMap { UUID(uuidString: $0) }
    }

    func setDeviceID(_ id: String) throws {
        var next = state
        next.deviceID = id
        try commit(next)
    }

    /// Adds a computer. Its store's id is in the registry before any store with that id exists.
    func pair(id: String, origin: String, name: String) throws -> UUID {
        let store = UUID()
        var next = state
        next.computers.removeAll { $0.id == id }
        next.computers.append(Computer(id: id, origin: origin, name: name, state: .paired, storeID: store.uuidString))
        next.owned[store.uuidString] = .active
        try commit(next)
        return store
    }

    /// A "pair again" row gets a fresh store id, so a retired store is never opened again.
    func pairAgain(id: String) throws -> UUID {
        guard let index = state.computers.firstIndex(where: { $0.id == id }) else { throw BookError.unknownComputer(id) }
        let store = UUID()
        var next = state
        next.computers[index].state = .paired
        next.computers[index].storeID = store.uuidString
        next.owned[store.uuidString] = .active
        try commit(next)
        return store
    }

    /// Remove: one write takes the row away and records its store for deletion. From then on the
    /// store can't be opened, whatever happens to the deletion.
    func remove(id: String) throws {
        guard let computer = state.computers.first(where: { $0.id == id }) else { throw BookError.unknownComputer(id) }
        var next = state
        next.computers.removeAll { $0.id == id }
        if let store = computer.storeID { next.owned[store] = .retired }
        try commit(next)
    }

    /// A restore: one write retires every store, marks every row "pair again", and adopts the
    /// device this copy now runs on.
    func retireAll(adopting deviceID: String) throws -> [String] {
        var next = state
        let stores = next.owned.filter { $0.value == .active }.keys.sorted()
        for store in stores { next.owned[store] = .retired }
        for index in next.computers.indices {
            next.computers[index].state = .pairAgain
            next.computers[index].storeID = nil
        }
        next.deviceID = deviceID
        try commit(next)
        return stores
    }

    /// The store a computer may open in: only a paired row whose store the registry holds as active.
    func storeToOpen(for id: String) -> UUID? {
        guard let computer = state.computers.first(where: { $0.id == id }), computer.state == .paired,
            let store = computer.storeID, state.owned[store] == .active
        else { return nil }
        return UUID(uuidString: store)
    }

    /// The platform confirmed the store is gone.
    func forget(_ store: UUID) throws {
        var next = state
        next.owned.removeValue(forKey: store.uuidString)
        try commit(next)
    }
}

/// How a start ended (mobile-rfc §3.2).
enum StartOutcome: Equatable {
    /// The marker and the list were both new: the marker was written, then the list.
    case firstStart
    /// A marker with a list that has no id and no stores: an interrupted first start, finished.
    case finishedFirstStart
    case match
    /// The marker was definitely absent or different: every store was retired, and the list
    /// adopted this device.
    case restored(retired: [String])
    /// The marker couldn't be read. Nothing changed; no store may open until a read succeeds.
    case unreadable(Int32)

    var storesMayOpen: Bool {
        if case .unreadable = self { return false }
        return true
    }
}

enum Startup {
    /// Runs before any web view or store is touched. `interruptAfterMarker` stops a first start
    /// between its two writes, for the probe.
    static func run(
        book: ComputerBook,
        marker: MarkerStore,
        interruptAfterMarker: Bool = false,
        newID: () -> String = { UUID().uuidString }
    ) throws -> StartOutcome {
        switch marker.read() {
        case .unreadable(let status):
            return .unreadable(status)

        case .present(let id):
            if book.state.deviceID == id { return .match }
            if book.state.deviceID == nil && book.isEmpty {
                try book.setDeviceID(id)
                return .finishedFirstStart
            }
            return .restored(retired: try book.retireAll(adopting: id))

        case .absent:
            let id = newID()
            let status = marker.write(id)
            guard status == errSecSuccess else { return .unreadable(status) }
            if book.state.deviceID == nil && book.isEmpty {
                if interruptAfterMarker { throw BookError.interrupted }
                try book.setDeviceID(id)
                return .firstStart
            }
            return .restored(retired: try book.retireAll(adopting: id))
        }
    }
}
