import Foundation
import Security

public enum KeychainHelper {
    private static let service = "llc.beecrow.baton"

    public static func save(key: String, value: String) {
        guard let data = value.data(using: .utf8) else { return }

        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
        ]

        SecItemDelete(query as CFDictionary)

        var addQuery = query
        addQuery[kSecValueData as String] = data
        addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock

        SecItemAdd(addQuery as CFDictionary, nil)
    }

    public static func load(key: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]

        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)

        guard status == errSecSuccess, let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    public static func delete(key: String) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
        ]
        SecItemDelete(query as CFDictionary)
    }

    public static var workerUrl: String? {
        get { load(key: "worker_url") }
        set {
            if let newValue {
                save(key: "worker_url", value: newValue)
            } else {
                delete(key: "worker_url")
            }
        }
    }

    public static var appSecret: String? {
        get { load(key: "app_secret") }
        set {
            if let newValue {
                save(key: "app_secret", value: newValue)
            } else {
                delete(key: "app_secret")
            }
        }
    }

    public static var isPaired: Bool {
        workerUrl != nil && appSecret != nil
    }

    public static func clear() {
        workerUrl = nil
        appSecret = nil
    }
}
