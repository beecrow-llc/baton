import Foundation

public enum PushManager {
    private static let tokenKey = "baton.apns_token"

    // APNs token can arrive before pairing completes, so cache it and
    // re-send once the app is paired.
    public static func cache(token: String) {
        UserDefaults.standard.set(token, forKey: tokenKey)
        Task { await sendIfPossible() }
    }

    public static func sendIfPossible() async {
        guard KeychainHelper.isPaired,
              let token = UserDefaults.standard.string(forKey: tokenKey)
        else { return }
        try? await APIClient.shared.updateDevice(token: token)
    }
}
