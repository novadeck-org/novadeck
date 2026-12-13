import Foundation

/// What the person answered when a computer's page asked for the camera or the microphone.
public enum Answer: String, Codable {
    case unset, granted, denied
}

/// A row of the native list.
public struct Row: Equatable, Codable {
    public let id: String
    public var name: String
    public let origin: String
    /// The store's id: a random UUID, never derived from the origin. Nil once retired.
    public var storeId: String?
    /// False while its pairing hasn't ended either way ("Not finished").
    public var permanent: Bool
    /// Being removed: it can't be opened, and isn't listed, until its store is gone.
    public var disabled = false
    /// Restored from a backup: its store is retired, and it needs a fresh link.
    public var pairAgain = false
    public var camera = Answer.unset
    public var mic = Answer.unset
    /// When it was added, in milliseconds since 1970.
    public var added: Int64 = 0

    public init(id: String, name: String, origin: String, storeId: String?, permanent: Bool, added: Int64 = 0) {
        self.id = id
        self.name = name
        self.origin = origin
        self.storeId = storeId
        self.permanent = permanent
        self.added = added
    }

    // A list an older build wrote lacks what a newer one adds: every later field has a default.
    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        name = try values.decode(String.self, forKey: .name)
        origin = try values.decode(String.self, forKey: .origin)
        storeId = try values.decodeIfPresent(String.self, forKey: .storeId)
        permanent = try values.decode(Bool.self, forKey: .permanent)
        disabled = try values.decodeIfPresent(Bool.self, forKey: .disabled) ?? false
        pairAgain = try values.decodeIfPresent(Bool.self, forKey: .pairAgain) ?? false
        camera = try values.decodeIfPresent(Answer.self, forKey: .camera) ?? .unset
        mic = try values.decodeIfPresent(Answer.self, forKey: .mic) ?? .unset
        added = try values.decodeIfPresent(Int64.self, forKey: .added) ?? 0
    }

    /// The same row with something changed.
    public func with(_ change: (inout Row) -> Void) -> Row {
        var next = self
        change(&next)
        return next
    }

    /// How the shell's list shows a row: `pairAgain` when it has no store and needs a fresh
    /// link, `notFinished` until its pairing has ended, and `paired` after.
    public var state: String {
        if storeId == nil { return "pairAgain" }
        return !permanent || pairAgain ? "notFinished" : "paired"
    }
}

/// Everything the app keeps: one pool, the deletion records, the registry of the
/// stores it made, and the id of the device the list belongs to. It holds no key and no pairing
/// link, so a backup may carry it.
public struct Computers: Equatable, Codable {
    public var deviceId: String?
    public var pool: Row?
    public var unconfirmed = false
    /// Store ids recorded for deletion, each until WebKit no longer lists it.
    public var deletions: [String] = []
    /// The ownership registry: every store the app made and hasn't seen gone, in the order they
    /// were made. WebKit names a store by a bare UUID, so this is the only way to tell the app's
    /// own from any other: an id is written here before its store exists, and nothing outside
    /// it is ever deleted.
    public var stores: [String] = []

    public init(deviceId: String? = nil, pool: Row? = nil, deletions: [String] = [], stores: [String] = []) {
        self.deviceId = deviceId
        self.pool = pool
        self.deletions = deletions
        self.stores = stores
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        deviceId = try values.decodeIfPresent(String.self, forKey: .deviceId)
        pool = try values.decodeIfPresent(Row.self, forKey: .pool)
        unconfirmed = try values.decode(Bool.self, forKey: .unconfirmed)
        deletions = try values.decode([String].self, forKey: .deletions)
        stores = try values.decode([String].self, forKey: .stores)
    }

    public func row(_ id: String) -> Row? {
        pool?.id == id ? pool : nil
    }

    public func with(_ change: (inout Computers) -> Void) -> Computers {
        var next = self
        change(&next)
        return next
    }

    public func withRow(_ id: String, _ change: (inout Row) -> Void) -> Computers {
        guard let row = row(id) else { return self }
        return with { $0.pool = row.with(change) }
    }
}
