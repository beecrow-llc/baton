import BatonKit
import SwiftUI

struct SettingsView: View {
    let onUnpair: () -> Void

    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section("Bridge") {
                    LabeledContent("Worker", value: KeychainHelper.workerUrl ?? "—")
                }
                Section("About") {
                    Link("Privacy Policy", destination: URL(string: "https://baton.beecrow.llc/privacy")!)
                    Link("Support", destination: URL(string: "https://baton.beecrow.llc")!)
                }
                Section {
                    Button("Unpair", role: .destructive) {
                        KeychainHelper.clear()
                        dismiss()
                        onUnpair()
                    }
                }
            }
            .navigationTitle("Settings")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }
}
