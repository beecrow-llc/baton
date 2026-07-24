import BatonKit
import SwiftUI

struct PairView: View {
    let onPaired: () -> Void

    @State private var pairingString = ""
    @State private var errorMessage: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text("Run `baton-bridge pair` on your Mac and paste the pairing code here.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    TextField("Pairing code", text: $pairingString, axis: .vertical)
                        .lineLimit(3...6)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                        .font(.system(.footnote, design: .monospaced))
                }
                if let errorMessage {
                    Section {
                        Text(errorMessage).foregroundStyle(.red)
                    }
                }
                Section {
                    Button("Pair") { pair() }
                        .disabled(pairingString.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .navigationTitle("Pair Baton")
        }
    }

    private func pair() {
        guard let payload = PairingPayload.decode(from: pairingString) else {
            errorMessage = "Invalid pairing code"
            return
        }
        KeychainHelper.workerUrl = payload.url
        KeychainHelper.appSecret = payload.secret
        Task { await PushManager.sendIfPossible() }
        onPaired()
    }
}
