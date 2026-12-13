import Foundation

/// What went wrong with the list's file, for the one place that may say so.
public enum ListTrouble: Equatable {
    /// The file wasn't a list. The copy of the list as it stood one save before was, and is used.
    case usedTheOneBefore

    /// Neither was a list: the app starts with none.
    case startedOver
}

/// The list in a file of the app's own folder. A save is written whole beside it, then moved
/// over it, so the file is always one whole list or another. The list as it stood before each
/// save is kept beside it (`computers.json.bak`), written the same way, for the day the file is
/// read and isn't a list all the same.
public struct ListOnDisk: ListFile {
    private let folder: URL
    private let trouble: (ListTrouble) -> Void

    public init(folder: URL, trouble: @escaping (ListTrouble) -> Void = { _ in }) {
        self.folder = folder
        self.trouble = trouble
    }

    private var file: URL { folder.appendingPathComponent("computers.json") }
    private var before: URL { folder.appendingPathComponent("computers.json.bak") }

    private func exists(_ file: URL) -> Bool {
        FileManager.default.fileExists(atPath: file.path)
    }

    /// A file's list, or nil when it's missing or isn't one. A read that fails throws: the phone
    /// can't read the file now, as before its first unlock, and nothing may be decided without it.
    private func read(_ from: URL) throws -> Computers? {
        guard exists(from) else { return nil }
        let data = try Data(contentsOf: from)
        return try? JSONDecoder().decode(Computers.self, from: data)
    }

    // Pre-pool WebKit stores have bare UUIDs. Recover only the identifiers
    // recorded by the old app, never its rows or pairing information.
    private func retiredStores(in url: URL) throws -> [String] {
        guard exists(url) else { return [] }
        let data = try Data(contentsOf: url)
        guard let old = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            old["rows"] is [Any], old["unconfirmed"] == nil else { return [] }
        return ["stores", "deletions"].flatMap { key in
            (old[key] as? [Any] ?? []).compactMap { value -> String? in
                guard let id = value as? String else { return nil }
                return UUID(uuidString: id)?.uuidString.lowercased()
            }
        }
    }

    public func load() throws -> Computers {
        guard exists(file) || exists(before) else { return Computers() }
        if let list = try read(file) { return list }
        // One save behind: a computer added since is gone from the list, and one removed since
        // is back. Far less than every computer pairing again. A store made since is still in
        // this copy's registry, which is written one save before the store's row (`Keeper.add`),
        // so the next start deletes it.
        if let list = try read(before) {
            trouble(.usedTheOneBefore)
            return list
        }
        // There is no knowing which store was whose, so each computer is added again. The other
        // choices are an app that never starts or one that guesses.
        trouble(.startedOver)
        let old = try retiredStores(in: file) + retiredStores(in: before)
        let retired = Set(old).sorted()
        return Computers(deletions: retired, stores: retired)
    }

    public func save(_ computers: Computers) throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let next = try encoder.encode(computers)
        // The list as it stands, kept before it's replaced. Only a good one: a file that isn't
        // a list never takes the place of the copy that is.
        if try read(file) != nil {
            try Data(contentsOf: file).write(to: before, options: [.atomic])
        }
        try next.write(to: file, options: [.atomic])
    }
}
