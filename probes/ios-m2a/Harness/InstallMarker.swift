import Foundation
import Security

/// What a read of the install marker found. "Unreadable" is not "absent": a locked phone, or any
/// other error, must change nothing (mobile-rfc §3.2).
enum MarkerReading: Equatable {
    case present(String)
    case absent
    case unreadable(Int32)
}

protocol MarkerStore {
    func read() -> MarkerReading
    func write(_ id: String) -> Int32
}

/// The device-only install marker: a Keychain item that is readable in the background once the
/// phone has been unlocked since boot, and never restored to another device.
struct KeychainMarker: MarkerStore {
    let service: String
    let account = "install-marker"

    private var item: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    func read() -> MarkerReading {
        var query = item
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var found: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &found)
        if status == errSecItemNotFound { return .absent }
        guard status == errSecSuccess else { return .unreadable(status) }
        guard let data = found as? Data, let id = String(data: data, encoding: .utf8), !id.isEmpty else {
            return .unreadable(-1)
        }
        return .present(id)
    }

    func write(_ id: String) -> Int32 {
        SecItemDelete(item as CFDictionary)
        var attributes = item
        attributes[kSecValueData as String] = Data(id.utf8)
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(attributes as CFDictionary, nil)
    }

    @discardableResult
    func delete() -> Int32 {
        SecItemDelete(item as CFDictionary)
    }

    /// The item's protection class and access group, for the evidence.
    func describe() -> [String: Any] {
        var query = item
        query[kSecReturnAttributes as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var found: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &found)
        guard status == errSecSuccess, let attributes = found as? [String: Any] else { return ["status": Int(status)] }
        return [
            "status": Int(status),
            "accessible": attributes[kSecAttrAccessible as String] as? String ?? "?",
            "accessGroup": attributes[kSecAttrAccessGroup as String] as? String ?? "?",
            "synchronizable": "\(attributes[kSecAttrSynchronizable as String] ?? "unset")",
        ]
    }
}
