#if canImport(UIKit) && canImport(WebKit)
import UIKit
import WebKit

/// How an Add ended.
public enum AddOutcome: Equatable {
    case opened(id: String, origin: String, already: Bool)

    /// `why` is `notALink` or `otherRelay`; `host` is all of another relay's link that leaves here.
    case refused(why: String, host: String?)
}

/// What the shell is told. Ids only: nothing of a page's content, and never a link.
public enum Told: Equatable {
    /// An Add that ended on the system's Paste button, with no call to answer.
    case added(AddOutcome)
    case paired(id: String)
    case reachedApp(id: String)

    /// `why` is `back`, `unpaired` or `removed`.
    case closed(id: String, why: String)

    /// `kind` is `load` or `process`.
    case failed(id: String, kind: String)
}

/// The computers and the one page that is open: what the `ComputerView` plugin's calls do, in
/// plain Swift with no Capacitor in it (mobile-rfc §3).
///
/// A computer's page is shown in a native screen of its own, over the shell: a strip with the
/// computer's name and host from the native list, and the page below it. Nothing of the shell's
/// web UI is ever drawn over or around a computer's page.
@MainActor
public final class ComputerViews {
    private let host: @MainActor () -> UIViewController?
    private let tell: @MainActor (Told) -> Void
    private let relay: Relay
    let navigation: Navigation
    public let keeper: Keeper
    private let stores = WebKitStores()

    private var page: Page?
    private var screen: Screen?
    private var slot: PasteSlot?
    /// The last link refused as another relay's, kept here alone until the person opens it.
    private var refused: URL?

    private var settled = false
    private var settling = false
    private var waiting: [@MainActor () -> Void] = []
    /// Screens still on their way out, and what waits for the last of them to be gone.
    private var leaving = 0
    private var afterLeaving: [@MainActor () -> Void] = []

    /// `host` is the view controller a computer's screen goes over: the shell's.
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
            guard keeper.blocked == nil, let outcome = try? add(text) else { return }
            tell(.added(outcome))
        }
    }

    /// Opens the computer a scanned or pasted text names. Its row is saved before anything
    /// loads. The code goes to the computer's own loader, in the URL of a fresh view's first
    /// load, and nowhere else: not to the shell, not to a log, not to storage.
    func add(_ text: String?) throws -> AddOutcome {
        refused = nil
        switch text.map(relay.invite) ?? .notALink {
        case .notALink:
            return .refused(why: "notALink", host: nil)
        case .otherRelay(let host):
            refused = text.flatMap { URL(string: $0.trimmingCharacters(in: .whitespacesAndNewlines)) }
                .flatMap { relay.schemeOf($0.absoluteString) == "https" ? $0 : nil }
            return .refused(why: "otherRelay", host: host)
        case .link(let origin, let fragment):
            let added = try keeper.add(origin: origin)
            // `?add` tells the loader the app already asked the person, so it asks for no tap of
            // its own. A computer listed and paired opens as it is, the link unused.
            guard show(added.row, path: added.already ? "/" : "/?add#\(fragment)") else { throw KeeperError.blocked }
            return .opened(id: added.row.id, origin: added.row.origin, already: added.already)
        }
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
        guard let row = keeper.computers.row(id), keeper.mayOpen(row) else { return false }
        return show(row, path: "/")
    }

    /// Closes the computer's page if it's the one open. The shell asked, so it isn't told.
    public func close(_ id: String) {
        if page?.id == id { hide(animated: true) }
    }

    /// Remove. The page closes first; then the removal is recorded, and only then tried. `then`
    /// hears whether the store is gone already; if not, it goes at the next start.
    public func clear(_ id: String, then: @escaping @MainActor (Result<Bool, Error>) -> Void) {
        if let open = page, open.id == id { leave(open, why: "removed") }
        do {
            try keeper.remove(id)
        } catch {
            return then(.failure(error))
        }
        keeper.settle(with: stores) { [self] error in
            if let error { return then(.failure(error)) }
            then(.success(!keeper.awaits(id)))
        }
    }

    // MARK: - What a page tells

    func marked(_ from: Page, _ mark: Mark) {
        guard from === page else { return }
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
                    hide(animated: true)
                    tell(.closed(id: from.id, why: "unpaired"))
                    keeper.settle(with: stores) { _ in }
                } catch {
                    hide(animated: true)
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
            hide(animated: true)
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
        hide(animated: true)
        tell(.closed(id: open.id, why: why))
    }

    private func show(_ row: Row, path: String) -> Bool {
        hide(animated: false)
        guard let store = row.storeId, let uuid = UUID(uuidString: store), let url = URL(string: row.origin + path), let under = host()
        else { return false }
        keeper.opening(store)
        let opened = Page(views: self, id: row.id, origin: row.origin, store: uuid)
        let made = Screen(name: row.name, host: Address(row.origin)?.host ?? "", page: opened.webView) { [weak self, weak opened] in
            if let self, let opened { self.leave(opened, why: "back") }
        }
        page = opened
        screen = made
        // UIKit refuses a screen while the last one is still on its way out.
        onceLeft { [self] in
            if screen === made { under.present(made, animated: true) }
        }
        opened.load(url)
        return true
    }

    private func hide(animated: Bool) {
        page?.close()
        page = nil
        guard let up = screen else { return }
        screen = nil
        guard let under = up.presentingViewController else { return }
        leaving += 1
        under.dismiss(animated: animated) { [self] in
            leaving -= 1
            guard leaving == 0 else { return }
            let steps = afterLeaving
            afterLeaving = []
            for step in steps { step() }
        }
    }

    private func onceLeft(_ step: @escaping @MainActor () -> Void) {
        if leaving == 0 { step() } else { afterLeaving.append(step) }
    }
}
#endif
