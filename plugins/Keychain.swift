// Signed alongside Crew. Only the operation and opaque connector id are arguments.
import Foundation
import Security

let args = CommandLine.arguments
guard args.count == 3, args[2].range(of: "^[a-z0-9-]{1,80}$", options: .regularExpression) != nil else { exit(1) }
let item: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "Crew.Plugins.v1",
    kSecAttrAccount as String: args[2],
    kSecAttrSynchronizable as String: false
]
var status: OSStatus
switch args[1] {
case "get":
    var query = item
    query[kSecReturnData as String] = true
    var result: CFTypeRef?
    status = SecItemCopyMatching(query as CFDictionary, &result)
    if status == errSecSuccess, let data = result as? Data { FileHandle.standardOutput.write(data) }
case "put":
    let data = FileHandle.standardInput.readDataToEndOfFile()
    guard !data.isEmpty, data.count <= 131072 else { exit(1) }
    let value: [String: Any] = [kSecValueData as String: data]
    status = SecItemUpdate(item as CFDictionary, value as CFDictionary)
    if status == errSecItemNotFound {
        var add = item
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        status = SecItemAdd(add as CFDictionary, nil)
    }
case "remove":
    status = SecItemDelete(item as CFDictionary)
    if status == errSecItemNotFound { status = errSecSuccess }
default: exit(1)
}
exit(status == errSecSuccess ? 0 : 1)
