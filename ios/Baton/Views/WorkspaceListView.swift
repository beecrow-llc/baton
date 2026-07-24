import BatonKit
import SwiftUI

private struct WorkspaceGroup: Identifiable {
    let id: String          // workspaceId
    let title: String       // workspace / branch name
    let repo: String        // owning repo, shown as context above the title
    let sessions: [Session]
    let sortKey: String     // latest session's updatedAt
}

struct WorkspaceListView: View {
    let onUnpair: () -> Void

    @State private var workspaces: [Workspace] = []
    @State private var sessions: [Session] = []
    @State private var errorMessage: String?
    @State private var showSettings = false
    @State private var showHidden = false

    private let refreshTimer = Timer.publish(every: 10, on: .main, in: .common).autoconnect()

    var body: some View {
        NavigationStack {
            List {
                if let errorMessage {
                    Text(errorMessage).foregroundStyle(.red).font(.footnote)
                }

                if !pinnedSessions.isEmpty {
                    Section {
                        ForEach(pinnedSessions) { row(for: $0, showWorkspace: true) }
                    } header: {
                        Label("Pinned", systemImage: "pin.fill")
                    }
                }

                ForEach(workspaceGroups) { group in
                    Section {
                        ForEach(group.sessions) { row(for: $0, showWorkspace: false) }
                    } header: {
                        VStack(alignment: .leading, spacing: 1) {
                            if !group.repo.isEmpty {
                                Text(group.repo).font(.caption2).foregroundStyle(.secondary)
                            }
                            Text(group.title).font(.subheadline.weight(.semibold)).textCase(nil)
                        }
                    }
                }
            }
            .navigationTitle("Baton")
            .navigationDestination(for: Session.self) { session in
                SessionChatView(session: session, workspaceName: workspaceName(for: session))
            }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    if hiddenCount > 0 {
                        Button {
                            showHidden.toggle()
                        } label: {
                            Image(systemName: showHidden ? "eye.fill" : "eye.slash")
                        }
                        .accessibilityLabel(showHidden ? "Hide hidden sessions" : "Show hidden sessions")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        showSettings = true
                    } label: {
                        Image(systemName: "gearshape")
                    }
                }
            }
            .sheet(isPresented: $showSettings) {
                SettingsView(onUnpair: onUnpair)
            }
            .refreshable { await load() }
            .task { await load() }
            .onReceive(refreshTimer) { _ in
                Task { await load() }
            }
        }
    }

    private func row(for session: Session, showWorkspace: Bool) -> some View {
        NavigationLink(value: session) {
            SessionRow(
                session: session,
                workspaceName: showWorkspace ? workspaceName(for: session) : ""
            )
        }
    }

    // MARK: - Grouping

    private var workspaceById: [String: Workspace] {
        Dictionary(workspaces.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    }

    private var visibleSessions: [Session] {
        sessions.filter { showHidden || !$0.isHidden }
    }

    private var hiddenCount: Int {
        sessions.filter(\.isHidden).count
    }

    private func isPinned(_ session: Session) -> Bool {
        workspaceById[session.workspaceId]?.isPinned ?? false
    }

    private var pinnedSessions: [Session] {
        visibleSessions
            .filter(isPinned)
            .sorted { $0.updatedAt > $1.updatedAt }
    }

    private var workspaceGroups: [WorkspaceGroup] {
        let byWorkspace = Dictionary(grouping: visibleSessions.filter { !isPinned($0) }) {
            $0.workspaceId
        }
        return byWorkspace
            .map { workspaceId, group in
                let workspace = workspaceById[workspaceId]
                let sorted = group.sorted { $0.updatedAt > $1.updatedAt }
                return WorkspaceGroup(
                    id: workspaceId,
                    title: workspace?.name ?? "Other",
                    repo: workspace?.repoName ?? "",
                    sessions: sorted,
                    sortKey: sorted.first?.updatedAt ?? ""
                )
            }
            .sorted { $0.sortKey > $1.sortKey }
    }

    private func workspaceName(for session: Session) -> String {
        guard let workspace = workspaceById[session.workspaceId] else { return "" }
        return workspace.name
    }

    private func load() async {
        do {
            let overview = try await APIClient.shared.overview()
            workspaces = overview.workspaces
            sessions = overview.sessions
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

struct SessionRow: View {
    let session: Session
    let workspaceName: String

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(session.title).font(.body).lineLimit(1)
                Text(workspaceName).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer()
            if session.isHidden {
                Image(systemName: "eye.slash").font(.caption2).foregroundStyle(.tertiary)
            }
            StatusBadge(status: session.status)
        }
    }
}

struct StatusBadge: View {
    let status: SessionStatus

    var body: some View {
        Text(label)
            .font(.caption2.weight(.semibold))
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(color.opacity(0.15))
            .foregroundStyle(color)
            .clipShape(Capsule())
    }

    private var label: String {
        switch status {
        case .idle: "idle"
        case .working: "working"
        case .needsUserInput: "input"
        case .needsPlanResponse: "plan"
        case .error: "error"
        case .cancelling: "cancelling"
        case .unknown: "unknown"
        }
    }

    private var color: Color {
        switch status {
        case .working: .blue
        case .needsUserInput, .needsPlanResponse: .orange
        case .error: .red
        case .idle: .secondary
        case .cancelling, .unknown: .gray
        }
    }
}
