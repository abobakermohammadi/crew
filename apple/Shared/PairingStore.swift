import Foundation
import Security

/// The pairing holds the gateway token, so it lives only in the Keychain, on this device.
enum PairingStore {
    private static var query: [String: Any] {
        var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                kSecAttrService as String: "crew.pairing",
                                kSecAttrAccount as String: "pairing"]
        if let group = Bundle.main.object(forInfoDictionaryKey: "CrewGroup") as? String, !group.isEmpty {
            q[kSecAttrAccessGroup as String] = group
        }
        return q
    }

    static func load() -> Pairing? {
        var q = query
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return try? JSONDecoder().decode(Pairing.self, from: data)
    }

    /// The iPhone was not unlocked yet since it started, so the pairing can't be read. It is not gone.
    static var locked: Bool { SecItemCopyMatching(query as CFDictionary, nil) == errSecInteractionNotAllowed }

    static func save(_ p: Pairing) throws {
        let attributes: [String: Any] = [kSecValueData as String: try JSONEncoder().encode(p),
                                         kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        var status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(query.merging(attributes) { $1 } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw CrewError(message: "Could not save the pairing (Keychain \(status)).") }
    }

    static func clear() { SecItemDelete(query as CFDictionary) }
}
