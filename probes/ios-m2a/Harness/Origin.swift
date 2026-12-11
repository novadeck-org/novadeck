import Foundation
import WebKit

/// A canonical origin: scheme, host and port, with the scheme's default port filled in.
struct Origin: Equatable, Hashable, CustomStringConvertible {
    let scheme: String
    let host: String
    let port: Int

    init(scheme: String, host: String, port: Int) {
        self.scheme = scheme.lowercased()
        self.host = host.lowercased()
        self.port = port > 0 ? port : Origin.defaultPort(scheme)
    }

    init?(url: URL) {
        guard let scheme = url.scheme, let host = url.host, !host.isEmpty else { return nil }
        self.init(scheme: scheme, host: host, port: url.port ?? 0)
    }

    /// A frame's origin as WebKit reports it. A sandboxed frame's opaque origin comes out with an
    /// empty scheme and host, which equals no real origin.
    @MainActor
    init(_ origin: WKSecurityOrigin) {
        self.init(scheme: origin.`protocol`, host: origin.host, port: origin.port)
    }

    static func defaultPort(_ scheme: String) -> Int {
        switch scheme.lowercased() {
        case "https", "wss": return 443
        case "http", "ws": return 80
        default: return 0
        }
    }

    var description: String { "\(scheme)://\(host):\(port)" }
}
