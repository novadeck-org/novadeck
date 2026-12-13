import Foundation

/// How a scanned or pasted text reads as a pairing link.
public enum Invite: Equatable {
    /// A computer's link: its canonical origin, and the fragment only its own loader may read.
    case link(origin: String, fragment: String)

    /// A pairing link for a relay this app isn't built for. Only its host is kept.
    case otherRelay(host: String)

    case notALink
}

/// A URL split the way RFC 3986 splits one, with nothing cleaned up: what is there is what is
/// checked. The app reads links with this and not with Foundation's parser, so the same text
/// reads the same on every system, and a text Foundation would repair is no link at all.
struct Address {
    /// Lower-cased.
    let scheme: String
    let userInfo: String?
    /// Lower-cased, and nil unless the URL names a plain host: letters, digits, dots and hyphens.
    let host: String?
    let port: Int?
    let path: String
    let query: String?
    let fragment: String?

    init?(_ url: String) {
        let bytes = Array(url.utf8)
        // Printable ASCII only. A space, a control character or anything past ASCII is no URL.
        guard bytes.allSatisfy({ $0 > 0x20 && $0 < 0x7f }) else { return nil }
        guard let colon = bytes.firstIndex(of: UInt8(ascii: ":")), colon > 0 else { return nil }
        let scheme = bytes[..<colon]
        guard Address.letter(scheme[0]), scheme.allSatisfy(Address.inScheme) else { return nil }
        self.scheme = Address.text(scheme).lowercased()

        var rest = bytes[(colon + 1)...]
        if let hash = rest.firstIndex(of: UInt8(ascii: "#")) {
            fragment = Address.text(rest[(hash + 1)...])
            rest = rest[..<hash]
        } else {
            fragment = nil
        }
        if let mark = rest.firstIndex(of: UInt8(ascii: "?")) {
            query = Address.text(rest[(mark + 1)...])
            rest = rest[..<mark]
        } else {
            query = nil
        }

        guard rest.starts(with: "//".utf8) else {
            (userInfo, host, port) = (nil, nil, nil)
            path = Address.text(rest)
            return
        }
        let after = rest.dropFirst(2)
        let slash = after.firstIndex(of: UInt8(ascii: "/")) ?? after.endIndex
        path = Address.text(after[slash...])
        var authority = after[..<slash]
        // A backslash is a slash to a browser and not to this split: nothing with one is a URL here.
        guard !authority.contains(UInt8(ascii: "\\")) else { return nil }
        if let at = authority.lastIndex(of: UInt8(ascii: "@")) {
            userInfo = Address.text(authority[..<at])
            authority = authority[(at + 1)...]
        } else {
            userInfo = nil
        }
        var port: Int?
        if let colon = authority.lastIndex(of: UInt8(ascii: ":")) {
            let digits = authority[(colon + 1)...]
            guard digits.count <= 5, digits.allSatisfy(Address.digit) else { return nil }
            // `host:` with no number is the scheme's usual port.
            if !digits.isEmpty {
                guard let number = Int(Address.text(digits)), number <= 65535 else { return nil }
                port = number
            }
            authority = authority[..<colon]
        }
        self.port = port
        host = Address.hostName(authority)
    }

    /// A host name as DNS has them: labels of letters, digits and hyphens, with dots between.
    private static func hostName(_ bytes: ArraySlice<UInt8>) -> String? {
        guard !bytes.isEmpty, bytes.count <= 253 else { return nil }
        let labels = bytes.split(separator: UInt8(ascii: "."), omittingEmptySubsequences: false)
        let wellFormed = labels.allSatisfy { label in
            !label.isEmpty && label.first != UInt8(ascii: "-") && label.last != UInt8(ascii: "-")
                && label.allSatisfy { letter($0) || digit($0) || $0 == UInt8(ascii: "-") }
        }
        return wellFormed ? text(bytes).lowercased() : nil
    }

    private static func text(_ bytes: ArraySlice<UInt8>) -> String { String(decoding: bytes, as: UTF8.self) }

    private static func letter(_ byte: UInt8) -> Bool {
        (byte >= UInt8(ascii: "a") && byte <= UInt8(ascii: "z")) || (byte >= UInt8(ascii: "A") && byte <= UInt8(ascii: "Z"))
    }

    private static func digit(_ byte: UInt8) -> Bool { byte >= UInt8(ascii: "0") && byte <= UInt8(ascii: "9") }

    private static func inScheme(_ byte: UInt8) -> Bool {
        letter(byte) || digit(byte) || byte == UInt8(ascii: "+") || byte == UInt8(ascii: "-") || byte == UInt8(ascii: ".")
    }
}

/// Which origins are computers (mobile-rfc §3.3): https, a slot-shaped first label under a relay
/// domain built into the app, and nothing else. Native code checks this itself, for every link
/// and every navigation. The same holds in a debug build: on iOS a computer's view is limited to
/// the app-bound domains, and those are the relay's alone.
public struct Relay {
    private let domains: Set<String> = ["novadeck.link"]

    public init() {}

    /// A slot's name: 26 characters of lower-case base32.
    private func slot(_ label: Substring) -> Bool {
        label.utf8.count == 26
            && label.utf8.allSatisfy { ($0 >= UInt8(ascii: "a") && $0 <= UInt8(ascii: "z")) || ($0 >= UInt8(ascii: "2") && $0 <= UInt8(ascii: "7")) }
    }

    /// Presence, characters and a length cap. What it means is the loader's business.
    private func wellFormed(fragment: String) -> Bool {
        let bytes = fragment.utf8
        let allowed = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-".utf8)
        return (8...200).contains(bytes.count) && bytes.allSatisfy(allowed.contains)
    }

    /// `scheme://host[:port]` of a URL that names a host, lower-cased, without the scheme's usual
    /// port, or nil.
    public func originOf(_ url: String) -> String? {
        guard let address = Address(url), let host = address.host else { return nil }
        let usual = (address.scheme == "https" && address.port == 443) || (address.scheme == "http" && address.port == 80)
        let port = address.port.flatMap { usual ? nil : ":\($0)" } ?? ""
        return "\(address.scheme)://\(host)\(port)"
    }

    /// The scheme of any URL, with a host or without (`blob`, `data`, `tel`), lower-cased.
    public func schemeOf(_ url: String) -> String? {
        Address(url)?.scheme
    }

    /// The canonical origin when `url` is on a computer's origin, whatever its path.
    public func computerOrigin(_ url: String) -> String? {
        guard let address = Address(url), address.userInfo == nil, let host = address.host else { return nil }
        guard let dot = host.firstIndex(of: ".") else { return nil }
        let rest = String(host[host.index(after: dot)...])
        guard slot(host[..<dot]) else { return nil }
        guard address.scheme == "https", domains.contains(rest), address.port == nil || address.port == 443 else { return nil }
        return "https://\(host)"
    }

    /// Whether a URL's host is under a relay's domain, however the URL spells it: with a name
    /// and password, a port, any scheme. Every computer lives there, so a view treats all of it
    /// but its own origin as another computer, the spellings that aren't anyone's canonical
    /// origin included: a web view still loads them. (A host with a dot after it names no host
    /// here at all, and is refused as that.)
    public func underRelay(_ url: String) -> Bool {
        guard let host = Address(url)?.host else { return false }
        return domains.contains { host.hasSuffix(".\($0)") }
    }

    /// Reads a scanned or pasted text: a computer's origin, no path or query, and a well-formed
    /// fragment.
    public func invite(_ text: String) -> Invite {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let address = Address(trimmed), let fragment = address.fragment else { return .notALink }
        let bare = (address.path.isEmpty || address.path == "/") && address.query == nil
        guard bare, wellFormed(fragment: fragment), address.userInfo == nil else { return .notALink }
        if let origin = computerOrigin(trimmed) { return .link(origin: origin, fragment: fragment) }
        guard let host = address.host, address.scheme == "https" else { return .notALink }
        // Under this app's relay and still not a computer's link: a damaged one, not another relay's.
        if underRelay(trimmed) || domains.contains(host) { return .notALink }
        // The same shape on another https host: someone's own relay, which their browser opens.
        return .otherRelay(host: host)
    }
}
