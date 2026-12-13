#if canImport(Security)
import Foundation
import Security

/// The install marker in the Keychain, as an item that never leaves this device
/// (`AfterFirstUnlockThisDeviceOnly`): a backup or a transfer to another phone doesn't carry it,
/// and it reads in the background once the phone has been unlocked since it started.
///
/// An item that isn't there is definitely absent. Any other failure to read it is not, and
/// changes nothing: a phone not unlocked yet answers that way.
public struct KeychainMarker: Marker {
    private let service: String

    /// `service` is the app's own name for the item: its bundle id.
    public init(service: String) {
        self.service = service
    }

    public struct Failed: Error {
        public let status: Int32
    }

    private var item: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: "install-marker",
        ]
    }

    public func read() -> MarkerRead {
        var query = item
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var found: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &found)
        if status == errSecItemNotFound { return .absent }
        guard status == errSecSuccess, let data = found as? Data, let id = String(data: data, encoding: .utf8), !id.isEmpty else {
            return .unreadable
        }
        return .value(id)
    }

    public func write(_ id: String) throws {
        var attributes = item
        attributes[kSecValueData as String] = Data(id.utf8)
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(attributes as CFDictionary, nil)
        guard status == errSecSuccess else { throw Failed(status: status) }
    }
}
#endif
