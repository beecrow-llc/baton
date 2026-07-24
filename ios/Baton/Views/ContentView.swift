import BatonKit
import SwiftUI

struct ContentView: View {
    @State private var isPaired = KeychainHelper.isPaired

    var body: some View {
        if isPaired {
            WorkspaceListView(onUnpair: { isPaired = false })
        } else {
            PairView(onPaired: { isPaired = true })
        }
    }
}
