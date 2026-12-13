#if canImport(UIKit) && canImport(WebKit)
import UIKit
import WebKit

/// How an Add ended.
public enum AddOutcome: Equatable {
    case replace(id: String)
    case cancelled
    case opened(id: String, origin: String, already: Bool)

    /// `why` is `notALink` or `otherRelay`; `host` is all of another relay's link that leaves here.
    case refused(why: String, host: String?)

    /// The link was good and the phone couldn't keep the computer or show it: a save failed,
    /// say. Only the Paste button says this; a call is rejected instead.
    case failed
}

/// What the shell is told. Ids only: nothing of a page's content, and never a link.
public enum Told: Equatable {
    /// An Add that ended on the system's Paste button, with no call to answer.
    case added(AddOutcome)
    case paired(id: String)
    case reachedApp(id: String)

    /// `why` is `pair`, `unpair`, `unpaired`, `moved` or `revoked`.
    case closed(id: String, why: String)

    /// `kind` is `load` or `process`.
    case failed(id: String, kind: String)
}

/// The computers and the one page that is open: what the `ComputerView` plugin's calls do, in
/// plain Swift with no Capacitor in it (mobile-rfc §3).
///
/// One pool page fills the screen over the shell.
/// The screen goes up and comes down at once, as a child of the view controller it covers. No
/// step here waits for an animation to end, so a page that fails the moment it opens, or a
/// second tap, finds the screen wholly up or wholly gone.
@MainActor
public final class ComputerViews {
    private let host: @MainActor () -> UIViewController?
    private let tell: @MainActor (Told) -> Void
    private let relay: Relay
    let navigation: Navigation
    public let keeper: Keeper
    private let stores = WebKitStores()

    private var page: Page?
    private var pending: (origin: String, fragment: String)?
    private var signingOut: (@MainActor (Bool) -> Void)?
    private var screen: Screen?
    private var slot: PasteSlot?
    /// The last link refused as another relay's, kept here alone until the person opens it.
    private var refused: URL?

    private var settled = false
    private var settling = false
    private var waiting: [@MainActor () -> Void] = []

    /// `host` is the view controller a computer's screen covers: the one that holds the shell.
    public init(host: @escaping @MainActor () -> UIViewController?, tell: @escaping @MainActor (Told) -> Void) {
        precondition(Page.intact, "A computer's page has lost one of its policies")
        self.host = host
        self.tell = tell
        let relay = Relay()
        self.relay = relay
        navigation = Navigation(relay: relay)
        let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("computers", isDirectory: true)
        keeper = Keeper(
            // The one thing the app ever writes to the system log: that its list's file was
            // damaged, in fixed words. Nothing of the list or of any link is in them.
            file: ListOnDisk(folder: folder) { trouble in
                switch trouble {
                case .usedTheOneBefore: NSLog("The list of computers was damaged. The copy from one save before is used.")
                case .startedOver: NSLog("The list of computers and its copy were damaged. Starting with no computers.")
                }
            },
            marker: KeychainMarker(service: Bundle.main.bundleIdentifier ?? "dev.novadeck.app"),
            newId: { UUID().uuidString.lowercased() },
            now: { Int64(Date().timeIntervalSince1970 * 1000) })
        whenReady {}
    }

    /// Runs `step` once the cold start is done: the marker is checked, every recorded deletion
    /// was tried, and only then may a store open. A phone that was locked is tried again.
    public func whenReady(_ step: @escaping @MainActor () -> Void) {
        waiting.append(step)
        guard !settling else { return }
        if settled, keeper.blocked == nil { return flush() }
        _ = keeper.start()
        guard keeper.blocked == nil else { return flush() }
        settling = true
        keeper.settle(with: stores) { [self] error in
            for store in keeper.computers.stores { stores.keepOutOfBackups(store) }
            settling = false
            // A list that couldn't be saved is settled again at the next call. Nothing it left
            // undone can open meanwhile: a removed computer's row doesn't open.
            settled = error == nil
            flush()
        }
    }

    private func flush() {
        let steps = waiting
        waiting = []
        for step in steps { step() }
    }

    // MARK: - What the plugin's calls do

    /// Draws the system's Paste button over `rect` of the shell's own view, or removes it.
    public func pasteControl(over shell: UIView, rect: CGRect?) {
        guard let rect, keeper.blocked == nil, !rect.isNull, !rect.isInfinite, !rect.isEmpty else {
            slot?.removeFromSuperview()
            slot = nil
            return
        }
        let made = slot ?? PasteSlot { [weak self] text in self?.pasted(text) }
        if made.superview !== shell { shell.addSubview(made) }
        made.frame = rect
        slot = made
    }

    /// Paste: the link is read here, from the clipboard, after the person's tap on the system's
    /// own button.
    private func pasted(_ text: String?) {
        whenReady { [self] in
            guard keeper.blocked == nil else { return }
            // No call waits on a tap of the system's button, so a save that fails is told too.
            tell(.added((try? add(text)) ?? .failed))
        }
    }

    /// Opens the computer a scanned or pasted text names. Its row is saved before anything
    /// loads. The code goes to the computer's own loader, in the URL of a fresh view's first
    /// load, and nowhere else: not to the shell, not to a log, not to storage.
    func add(_ text: String?) throws -> AddOutcome {
        guard page == nil, signingOut == nil, pending == nil else { return .cancelled }
        refused = nil
        switch text.map(relay.invite) ?? .notALink {
        case .notALink:
            return .refused(why: "notALink", host: nil)
        case .otherRelay(let host):
            refused = text.flatMap { URL(string: $0.trimmingCharacters(in: .whitespacesAndNewlines)) }
                .flatMap { relay.schemeOf($0.absoluteString) == "https" ? $0 : nil }
            return .refused(why: "otherRelay", host: host)
        case .link(let origin, let fragment):
            if let row = keeper.current, row.origin != origin {
                pending = (origin, fragment)
                return .replace(id: row.id)
            }
            return try openLink(origin, fragment)
        }
    }

    private func openLink(_ origin: String, _ fragment: String) throws -> AddOutcome {
        let added = try keeper.add(origin: origin)
        guard show(added.row, path: added.already ? "/" : "/?add#\(fragment)") else { throw KeeperError.blocked }
        return .opened(id: added.row.id, origin: added.row.origin, already: added.already)
    }

    public func cancelReplacement() {
        if signingOut == nil { pending = nil }
    }

    public func finish(replace: Bool) throws -> AddOutcome {
        guard signingOut == nil, keeper.current == nil, keeper.blocked == nil else { throw KeeperError.blocked }
        try keeper.acknowledge()
        let link = pending
        pending = nil
        guard replace, let link else { return .cancelled }
        return try openLink(link.origin, link.fragment)
    }

    /// Opens the link last refused as another relay's in the phone's browser, once. False when
    /// there is none.
    public func openInBrowser() -> Bool {
        guard let link = refused else { return false }
        refused = nil
        UIApplication.shared.open(link)
        return true
    }

    /// Opens a listed computer's page, in a fresh view. False when it can't open.
    public func open(_ id: String) -> Bool {
        guard signingOut == nil, pending == nil, let row = keeper.computers.row(id), keeper.mayOpen(row) else { return false }
        return show(row, path: "/")
    }

    public func unpair(_ id: String, replace: Bool, then: @escaping @MainActor (Bool) -> Void) throws {
        guard page == nil, signingOut == nil, replace == (pending != nil),
            let row = keeper.current, row.id == id else { throw KeeperError.blocked }
        let canAsk = keeper.mayOpen(row)
        _ = try keeper.beginUnpair(id)
        signingOut = then
        guard canAsk, show(row, path: "/?signOut"), let opened = page else { return complete(false) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 30) { [weak self, weak opened] in
            guard let self, let opened, opened === self.page else { return }
            self.complete(false)
        }
    }

    private func complete(_ told: Bool) {
        guard let answer = signingOut else { return }
        hide()
        if told { try? keeper.acknowledge() }
        keeper.settle(with: stores) { [self] _ in
            signingOut = nil
            answer(told)
        }
    }

    func isLive(_ from: Page) -> Bool { page === from && !from.closed }

    func requested(_ from: Page, text: String, url: String) {
        later { [self] in
            guard isLive(from), from.webView.url?.absoluteString == url else { return }
            switch text {
            case "1 pair": leave(from, why: "pair")
            case "1 unpair": leave(from, why: "unpair")
            case "1 signedOut moved", "1 signedOut revoked":
                // The client has already forgotten the key on an authenticated terminal close.
                hide()
                do {
                    try keeper.remove(from.id)
                    tell(.closed(id: from.id, why: text == "1 signedOut moved" ? "moved" : "revoked"))
                    keeper.settle(with: stores) { _ in }
                } catch {
                    tell(.failed(id: from.id, kind: "load"))
                }
            case "1 told": complete(true)
            case "1 unconfirmed": complete(false)
            default: break
            }
        }
    }

    // MARK: - What a page tells

    func marked(_ from: Page, _ mark: Mark) {
        guard from === page, !from.signingOut else { return }
        switch mark {
        case .paired:
            if kept(from, { try keeper.paired(from.id) }) { tell(.paired(id: from.id)) }
        case .reachedApp:
            if kept(from, { try keeper.paired(from.id) }) { tell(.reachedApp(id: from.id)) }
        case .unpaired:
            // The loader refused this link for good. A paired computer's row ignores it.
            later { [self] in
                guard from === page else { return }
                do {
                    guard try keeper.unpaired(from.id) else { return }
                    hide()
                    tell(.closed(id: from.id, why: "unpaired"))
                    keeper.settle(with: stores) { _ in }
                } catch {
                    hide()
                    tell(.failed(id: from.id, kind: "load"))
                }
            }
        }
    }

    /// Does a step that saves the list, from a page's own callback. When the phone can't write
    /// the file the page ends as a failed load, and the shell isn't told of a change that wasn't
    /// kept. False then.
    func kept(_ from: Page, _ step: () throws -> Void) -> Bool {
        do {
            try step()
            return true
        } catch {
            ended(from, .load)
            return false
        }
    }

    func ended(_ from: Page, _ why: End) {
        later { [self] in
            guard from === page else { return }
            if from.signingOut { return complete(false) }
            hide()
            tell(.failed(id: from.id, kind: why == .process ? "process" : "load"))
        }
    }

    /// After the web view's own callback has returned: what follows closes that view.
    private func later(_ step: @escaping @MainActor () -> Void) {
        DispatchQueue.main.async { MainActor.assumeIsolated(step) }
    }

    /// Another site, on the person's tap. Never a computer's origin: the policy refuses those.
    func openInBrowser(_ url: URL) {
        UIApplication.shared.open(url)
    }

    func keepOutOfBackups(_ store: String) {
        stores.keepOutOfBackups(store)
    }

    /// Where a page's own prompt goes: over its screen, while it is the page that is up.
    func presenter(for from: Page) -> UIViewController? {
        from === page ? screen : nil
    }

    // MARK: - The screen

    private func leave(_ open: Page, why: String) {
        guard open === page else { return }
        hide()
        tell(.closed(id: open.id, why: why))
    }

    private func show(_ row: Row, path: String) -> Bool {
        hide()
        guard relay.computerOrigin(row.origin) == row.origin,
            let store = row.storeId, let uuid = UUID(uuidString: store), let url = URL(string: row.origin + path),
            let under = host(), let ground = under.view
        else { return false }
        keeper.opening(store)
        let opened = Page(views: self, id: row.id, origin: row.origin, store: uuid, signingOut: signingOut != nil)
        let made = Screen(page: opened.webView)
        page = opened
        screen = made
        // The shell gives up the keyboard, if it had it.
        ground.endEditing(true)
        under.addChild(made)
        made.view.frame = ground.bounds
        made.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        ground.addSubview(made.view)
        made.didMove(toParent: under)
        UIAccessibility.post(notification: .screenChanged, argument: made.view)
        opened.load(url)
        return true
    }

    private func hide() {
        page?.close()
        page = nil
        guard let up = screen else { return }
        screen = nil
        up.willMove(toParent: nil)
        up.view.removeFromSuperview()
        up.removeFromParent()
        UIAccessibility.post(notification: .screenChanged, argument: nil)
    }
}
#endif
