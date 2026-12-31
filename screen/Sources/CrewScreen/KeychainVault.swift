// The record in the login keychain. Its access list and partition belong to this app's signature:
// another program reading or forging it would raise a prompt, which is switched off here, so the
// answer is simply "nothing enrolled". Deleting it needs no permission and fails closed.
import Foundation
import Security

final class KeychainVault: ScreenVault {
    private let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "com.yourname.crew.screen",
        kSecAttrAccount as String: "phone",
    ]

    init() { SecKeychainSetUserInteractionAllowed(false) }

    func load() -> ScreenRecord? {
        var q = query
        q[kSecReturnData as String] = true
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return try? JSONDecoder().decode(ScreenRecord.self, from: data)
    }

    func save(_ record: ScreenRecord) -> Bool {
        guard let data = try? JSONEncoder().encode(record) else { return false }
        // Changing our own item in place; anything that isn't ours is removed and made again.
        if load() != nil, SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary) == errSecSuccess { return true }
        SecItemDelete(query as CFDictionary)
        var q = query
        q[kSecValueData as String] = data
        return SecItemAdd(q as CFDictionary, nil) == errSecSuccess
    }

    func delete() -> Bool {
        let status = SecItemDelete(query as CFDictionary)
        return status == errSecSuccess || status == errSecItemNotFound
    }
}

/// The running program and the bundle on disk are both properly signed.
func signatureVerifies() -> Bool {
    var requirement: SecRequirement?
    let text = "anchor apple generic and identifier \"com.yourname.crew.screen\""
    guard SecRequirementCreateWithString(text as CFString, [], &requirement) == errSecSuccess, let requirement else { return false }
    var code: SecCode?
    var onDisk: SecStaticCode?
    guard SecCodeCopySelf([], &code) == errSecSuccess, let code,
          SecCodeCheckValidity(code, [], requirement) == errSecSuccess,
          SecCodeCopyStaticCode(code, [], &onDisk) == errSecSuccess, let onDisk else { return false }
    let strict = SecCSFlags(rawValue: kSecCSStrictValidate | kSecCSCheckAllArchitectures)
    return SecStaticCodeCheckValidity(onDisk, strict, requirement) == errSecSuccess
}
