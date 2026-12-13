import Foundation

@testable import ComputerView

/// A phone for the keeper's tests: the list's file, the Keychain's marker, and a WebKit that
/// keeps identifier stores the way M2a found the real one does. A store is a folder named by its
/// id, listed from the moment a view opens it, and gone the moment it is deleted. WebKit won't
/// delete a store a view of this process opened.
final class Phone {
    // On disk: what survives a kill.
    var list: Computers?
    /// The list one save behind, as the file's copy keeps it (`Files.swift`).
    var before: Computers?
    var listReadable = true
    var marker = MarkerRead.absent
    var folders: [String: Set<String>] = [:]

    /// Every write and store call, in order, across processes.
    var log: [String] = []
    private var ids = 0

    struct Unreadable: Error {}

    final class Process: ListFile, Marker, Stores {
        private let phone: Phone
        private var held: Set<String> = []
        private(set) lazy var keeper = Keeper(
            file: self,
            marker: self,
            newId: { [phone] in
                phone.ids += 1
                return "id\(phone.ids)"
            },
            now: { [phone] in Int64(1_000 * phone.ids) })

        init(_ phone: Phone) {
            self.phone = phone
        }

        func names(_ then: @escaping (Set<String>) -> Void) {
            then(Set(phone.folders.keys))
        }

        func delete(_ id: String, _ then: @escaping () -> Void) {
            phone.log.append("delete \(id)")
            if !held.contains(id) { phone.folders[id] = nil }
            then()
        }

        func load() throws -> Computers {
            guard phone.listReadable else { throw Unreadable() }
            return phone.list ?? Computers()
        }

        func save(_ computers: Computers) throws {
            phone.log.append("save")
            phone.before = phone.list
            phone.list = computers
        }

        func read() -> MarkerRead { phone.marker }

        func write(_ id: String) throws {
            phone.log.append("marker \(id)")
            phone.marker = .value(id)
        }

        /// What the app does at a cold start, and again after a Remove.
        func settle() {
            keeper.settle(with: self) { error in precondition(error == nil) }
        }

        /// A view opens the row's store, and its page keeps `data` there, as its key.
        func open(_ row: Row, writing data: String? = nil) {
            guard let store = row.storeId else { return }
            keeper.opening(store)
            held.insert(store)
            phone.folders[store, default: []].formUnion(data.map { [$0] } ?? [])
        }

        var names: Set<String> { Set(phone.folders.keys) }

        func data(of store: String?) -> Set<String> {
            store.flatMap { phone.folders[$0] } ?? []
        }
    }

    /// A process that hasn't started its keeper.
    func process() -> Process { Process(self) }

    /// A cold start: a new process over what the disk holds. The one before is simply gone.
    func start() -> Process {
        let process = Process(self)
        process.keeper.start()
        process.settle()
        return process
    }
}
