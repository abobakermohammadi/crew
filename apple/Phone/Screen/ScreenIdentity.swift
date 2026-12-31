// The iPhone's half of the trust: a key made inside the Secure Enclave that cannot be exported and
// only signs after Face ID or the passcode, and the public key of the one Mac it was added to.
import CryptoKit
import Foundation
import LocalAuthentication
import Security

enum ScreenIdentity {
    private static let service = "com.yourname.crew.screen"

    private static func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
    }

    private static func read(_ account: String) -> Data? {
        var q = query(account)
        q[kSecReturnData as String] = true
        var out: CFTypeRef?
        return SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess ? out as? Data : nil
    }

    private static func write(_ account: String, _ data: Data) throws {
        SecItemDelete(query(account) as CFDictionary)
        var q = query(account)
        q[kSecValueData as String] = data
        q[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        guard SecItemAdd(q as CFDictionary, nil) == errSecSuccess else { throw CrewError(message: "Could not save to the Keychain.") }
    }

    /// `fingerprint` is the gateway certificate from pairing: one Mac key per paired computer.
    static func macKey(_ fingerprint: String) -> Data? { read("mac:" + fingerprint) }
    static func saveMacKey(_ key: Data, _ fingerprint: String) throws { try write("mac:" + fingerprint, key) }

    private static func key(_ context: LAContext) throws -> SecureEnclave.P256.Signing.PrivateKey {
        guard let blob = read("phone") else { throw CrewError(message: "Add this iPhone to your Mac again.") }
        return try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob, authenticationContext: context)
    }

    /// Makes the key the first time. Reading its public half asks nothing.
    static func publicKey() throws -> Data {
        guard SecureEnclave.isAvailable else { throw CrewError(message: "Screen needs a real iPhone with a Secure Enclave.") }
        if let existing = try? key(LAContext()) { return existing.publicKey.x963Representation }
        var error: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                                                           [.privateKeyUsage, .userPresence], &error) else {
            throw CrewError(message: "Set a passcode on this iPhone first.")
        }
        let made = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access)
        try write("phone", made.dataRepresentation)
        return made.publicKey.x963Representation
    }

    /// Shows Face ID or the passcode. A new context each time, so every session asks again.
    static func sign(_ data: Data) async throws -> Data {
        try await Task.detached {
            let context = LAContext()
            context.localizedReason = "Open your Mac's screen"
            do { return try key(context).signature(for: data).derRepresentation }
            catch let error as CrewError { throw error }
            catch { throw CrewError(message: "Not unlocked.") }
        }.value
    }
}
