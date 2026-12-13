/// The part of ComputerViews that can run without a web view. The replacement
/// link lives only in memory. Retirement and its warning must survive a crash.
@MainActor
final class PoolActions {
    private enum Phase {
        case idle
        case waiting(Row, @MainActor (Bool) -> Void)
        case settling
    }

    private let keeper: Keeper
    private let stores: Stores
    private var phase = Phase.idle
    private var pending: (origin: String, fragment: String)?

    init(keeper: Keeper, stores: Stores) {
        self.keeper = keeper
        self.stores = stores
    }

    var signingOut: Bool {
        if case .idle = phase { return false }
        return true
    }

    var busy: Bool { signingOut || pending != nil }

    func replace(origin: String, fragment: String) {
        precondition(!busy)
        pending = (origin, fragment)
    }

    func cancelReplacement() {
        if !signingOut { pending = nil }
    }

    func finish(replace: Bool) throws -> (origin: String, fragment: String)? {
        guard !signingOut, keeper.current == nil, keeper.blocked == nil else { throw KeeperError.blocked }
        try keeper.acknowledge()
        let link = pending
        pending = nil
        return replace ? link : nil
    }

    /// The caller loads the returned store, or completes as unconfirmed if it cannot.
    func unpair(_ id: String, replace: Bool, then: @escaping @MainActor (Bool) -> Void) throws -> Row? {
        guard !signingOut, replace == (pending != nil),
            let row = keeper.current, row.id == id else { throw KeeperError.blocked }
        let canAsk = keeper.mayOpen(row)
        _ = try keeper.beginUnpair(id)
        phase = .waiting(row, then)
        return canAsk ? row : nil
    }

    /// Consume the result once, keeping the shell blocked until store cleanup returns.
    @discardableResult
    func complete(_ result: String, hide: () -> Void) -> Bool {
        guard case let .waiting(row, answer) = phase else { return false }
        phase = .settling
        hide()
        let resolved = row.resolved(by: result)
        if resolved { try? keeper.acknowledge() }
        keeper.settle(with: stores) { [self] _ in
            phase = .idle
            answer(resolved)
        }
        return true
    }
}
