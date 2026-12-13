import Foundation

/// What a computer view does with a main-frame navigation (mobile-rfc §3.3).
public enum Verdict: Equatable {
    /// The view's own origin: it loads.
    case stay

    /// Another https site, on the person's tap: the phone's browser opens it.
    case browser

    /// Another https site, with no tap behind it: nothing happens.
    case cancel

    /// Everything else, another computer's origin included: never loaded, never handed on.
    case refuse
}

/// What the loader says happened, in the view's top-level URL (mobile-rfc §3.6).
public enum Mark: Equatable {
    case paired, unpaired, reachedApp
}

public struct Navigation {
    private let relay: Relay

    public init(relay: Relay) {
        self.relay = relay
    }

    /// The verdict for a main-frame navigation of the view whose origin is `own`. `gesture` is
    /// the platform's word that a tap started it; a redirect hop reports none, even after a tap.
    public func verdict(own: String, url: String, gesture: Bool) -> Verdict {
        let origin = relay.originOf(url)
        if let origin, origin == own { return .stay }
        // A view never moves to another computer, and never hands one's link to anything: not
        // the browser either, however the link spells the computer's address.
        if relay.underRelay(url) { return .refuse }
        if relay.schemeOf(url) == "https", origin != nil { return gesture ? .browser : .cancel }
        return .refuse
    }

    /// Whether a top-level URL is on the view's own origin: the last guard, after every load.
    public func onOrigin(own: String, url: String) -> Bool {
        relay.originOf(url) == own
    }

    /// Whether a frame inside the page may load `url`. A frame is the page's own policy's
    /// business, so anything WebKit shows itself may load. Anything else would be for another
    /// app to open, and no frame may start one.
    public func frameMayLoad(_ url: String) -> Bool {
        relay.schemeOf(url).map(["https", "about", "blob", "data"].contains) ?? false
    }

    /// The mark in a top-level URL of the view's own origin, if it carries one.
    public func mark(own: String, url: String) -> Mark? {
        guard onOrigin(own: own, url: url), let address = Address(url) else { return nil }
        let path = address.path.isEmpty ? "/" : address.path
        if path == "/", address.query == "paired" { return .paired }
        if path == "/", address.query == "unpaired" { return .unpaired }
        if path.hasPrefix("/app/") { return .reachedApp }
        return nil
    }
}

/// Created for one view. Only native confirmation can create the sign-out variant.
final class PoolChannel {
    private let signingOut: Bool
    private var authorized = false
    private var finished = false
    private(set) var document = 0

    init(signingOut: Bool) { self.signingOut = signingOut }

    // A new document must never inherit the previous document's authorization.
    func interrupted() -> Bool {
        document += 1
        guard authorized else { return false }
        finished = true
        return true
    }

    func receive(_ text: String, main: Bool, sameOrigin: Bool, live: Bool, atSignOut: Bool) -> String? {
        guard main, sameOrigin, live, !finished else { return nil }
        if !signingOut {
            switch text {
            case "1 pair", "1 unpair", "1 signedOut moved", "1 signedOut revoked": break
            default: return nil
            }
        } else {
            guard atSignOut else { return nil }
            if !authorized {
                guard text == "1 signOut" else { return nil }
                authorized = true
                return "1 authorized"
            }
            guard text == "1 told" || text == "1 empty" || text == "1 unconfirmed" else { return nil }
        }
        finished = true
        return "1 ok"
    }
}
