import BatonKit
import SwiftUI

struct SessionChatView: View {
    let session: Session
    let workspaceName: String

    @State private var messages: [ChatMessage] = []
    @State private var isSending = false
    @State private var errorMessage: String?
    @State private var sendStatus: String?
    @State private var statusPollTask: Task<Void, Never>?

    private let refreshTimer = Timer.publish(every: 4, on: .main, in: .common).autoconnect()

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing: 8) {
                        ForEach(messages) { message in
                            MessageBubble(message: message, onAnswer: { answer in
                                Task { await send(answer) }
                            })
                            .id(message.id)
                        }
                    }
                    .padding()
                }
                // Only scroll on a genuinely new message, not on every 4s poll —
                // re-scrolling on identical data fought the user's own scrolling.
                .onChange(of: messages.last?.id) {
                    if let last = messages.last {
                        proxy.scrollTo(last.id, anchor: .bottom)
                    }
                }
            }

            if let errorMessage {
                Text(errorMessage)
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .padding(.horizontal)
            }

            if let sendStatus {
                Text(sendStatus)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal)
            }

            // The composer owns its own draft state, so typing re-renders only the
            // composer — not the (potentially huge) message list. Rendering markdown
            // for every bubble on each keystroke used to freeze and crash the app.
            Composer(isSending: isSending, onSend: send)
        }
        .navigationTitle(session.title)
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .onReceive(refreshTimer) { _ in
            Task { await load() }
        }
        .onDisappear { statusPollTask?.cancel() }
    }

    private func load() async {
        do {
            let fetched = try await APIClient.shared.messages(sessionId: session.id)
            // Only touch state when something actually changed — otherwise every
            // 4s poll re-lays-out the whole list and starves the main thread.
            if fetched != messages { messages = fetched }
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    @discardableResult
    private func send(_ text: String) async -> Bool {
        isSending = true
        defer { isSending = false }
        do {
            let commandId = try await APIClient.shared.reply(sessionId: session.id, text: text)
            errorMessage = nil
            trackCommand(commandId)
            return true
        } catch {
            errorMessage = error.localizedDescription
            return false
        }
    }

    private func trackCommand(_ commandId: String) {
        statusPollTask?.cancel()
        sendStatus = "Sent — waiting for the agent…"
        statusPollTask = Task {
            for _ in 0..<30 {
                try? await Task.sleep(for: .seconds(2))
                if Task.isCancelled { return }
                guard let response = try? await APIClient.shared.commandStatus(id: commandId) else {
                    continue
                }
                switch response.status {
                case "done":
                    sendStatus = nil
                    return
                case "failed":
                    sendStatus = nil
                    errorMessage = "Reply failed: \(response.error ?? "unknown error")"
                    return
                default:
                    break
                }
            }
            // Still pending after a minute — the bridge queues replies to busy
            // agents for up to 30 minutes; the answer will appear in the chat.
            sendStatus = "Queued — will run when the agent is free"
        }
    }
}

private struct Composer: View {
    let isSending: Bool
    let onSend: (String) async -> Bool

    @State private var draft = ""

    private var trimmed: String {
        draft.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        HStack(spacing: 8) {
            TextField("Reply…", text: $draft, axis: .vertical)
                .lineLimit(1...4)
                .textFieldStyle(.roundedBorder)
            Button {
                let text = trimmed
                guard !text.isEmpty else { return }
                // Clear the draft only once the send is confirmed — a failed
                // network call must not silently discard the user's reply.
                Task { if await onSend(text) { draft = "" } }
            } label: {
                Image(systemName: "arrow.up.circle.fill").font(.title2)
            }
            .disabled(isSending || trimmed.isEmpty)
        }
        .padding()
    }
}

struct MessageBubble: View {
    let message: ChatMessage
    let onAnswer: (String) -> Void

    var body: some View {
        HStack {
            if message.role == .user { Spacer(minLength: 40) }
            MessageContent(message: message, onAnswer: onAnswer)
                .font(.callout)
                .padding(10)
                .background(background)
                .foregroundStyle(message.role == .user ? .white : .primary)
                .clipShape(RoundedRectangle(cornerRadius: 14))
                .overlay {
                    if message.awaitsResponse {
                        RoundedRectangle(cornerRadius: 14)
                            .stroke(Color.yellow.opacity(0.55), lineWidth: 1)
                    }
                }
            if message.role != .user { Spacer(minLength: 40) }
        }
    }

    private var background: Color {
        // A muted yellow marks the bubbles the agent is waiting on, so a stalled
        // session stands out while scrolling past ordinary replies.
        if message.awaitsResponse { return .yellow.opacity(0.22) }
        switch message.role {
        case .user: return .blue
        case .assistant: return Color(.secondarySystemBackground)
        case .system: return .red.opacity(0.12)
        }
    }
}

/// Renders an agent's Markdown reply block by block: inline text via a cached
/// AttributedString, fenced code and tables laid out natively (both scroll
/// horizontally so long lines and wide tables stay readable).
struct MessageContent: View {
    let message: ChatMessage
    let onAnswer: (String) -> Void

    @State private var expanded = false

    // Very long messages are laid out all at once (a bubble isn't lazy), which is
    // what froze the app on huge chats. Cap them and offer to expand on demand.
    private let limit = 4000

    private var isTruncated: Bool {
        !expanded && message.text.count > limit
    }

    private var displayText: String {
        isTruncated ? String(message.text.prefix(limit)) : message.text
    }

    var body: some View {
        if let payload = BatonQuestionPayload.decode(from: message.text) {
            QuestionCard(payload: payload, onAnswer: onAnswer)
        } else if let plan = BatonPlanPayload.decode(from: message.text) {
            PlanCard(payload: plan)
        } else {
            markdown
        }
    }

    private var markdown: some View {
        VStack(alignment: .leading, spacing: 10) {
            MarkdownBlocksView(text: displayText)
            if isTruncated {
                Button("Show full message (\(message.text.count) chars)") { expanded = true }
                    .font(.footnote.weight(.semibold))
                    .buttonStyle(.borderless)
            }
        }
    }
}

/// Renders parsed Markdown blocks (paragraph, heading, code, table). Shared by
/// chat bubbles and the plan card so both format agent output the same way.
private struct MarkdownBlocksView: View {
    let text: String

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(MarkdownCache.shared.blocks(text).enumerated()), id: \.offset) {
                _, block in
                switch block {
                case let .paragraph(text):
                    Text(MarkdownCache.shared.attributed(text))
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                case let .heading(level, text):
                    Text(MarkdownCache.shared.attributed(text))
                        .font(headingFont(level))
                        .fontWeight(.bold)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.top, 2)
                case let .code(code):
                    ScrollView(.horizontal, showsIndicators: false) {
                        Text(code)
                            .font(.system(.footnote, design: .monospaced))
                            .textSelection(.enabled)
                            .padding(10)
                    }
                    .background(Color.black.opacity(0.18))
                    .clipShape(RoundedRectangle(cornerRadius: 8))
                case let .table(header, rows):
                    TableBlock(header: header, rows: rows)
                }
            }
        }
    }

    private func headingFont(_ level: Int) -> Font {
        switch level {
        case 1: .title2
        case 2: .title3
        case 3: .headline
        default: .subheadline
        }
    }
}

/// Renders an agent's plan (ExitPlanMode) as a read-only "decision needed" card:
/// the plan plus the permissions it is requesting. Approval happens on the Mac,
/// which owns the live agent process blocked on the plan prompt.
private struct PlanCard: View {
    let payload: BatonPlanPayload

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label("Decision needed", systemImage: "questionmark.bubble.fill")
                .font(.caption.weight(.bold))
                .foregroundStyle(.orange)

            MarkdownBlocksView(text: payload.plan)

            if !payload.allowedPrompts.isEmpty {
                Divider()
                Text("Requested permissions")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.secondary)
                ForEach(Array(payload.allowedPrompts.enumerated()), id: \.offset) { _, prompt in
                    HStack(alignment: .top, spacing: 6) {
                        Text(prompt.tool)
                            .font(.caption2.weight(.bold))
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(Color.orange.opacity(0.18))
                            .clipShape(Capsule())
                        Text(prompt.prompt)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }

            Text("Review and approve on your Mac.")
                .font(.caption2)
                .foregroundStyle(.secondary)
                .padding(.top, 2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Renders an agent's AskUserQuestion. Options accumulate (single- or multi-select
/// per question); one Send submits every answer at once, then the card disables so
/// it can't fire duplicate replies.
private struct QuestionCard: View {
    let payload: BatonQuestionPayload
    let onAnswer: (String) -> Void

    // Selected option labels per question index.
    @State private var picks: [Int: Set<String>] = [:]
    @State private var submitted = false

    private var allAnswered: Bool {
        payload.questions.indices.allSatisfy { !(picks[$0]?.isEmpty ?? true) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            ForEach(Array(payload.questions.enumerated()), id: \.offset) { index, question in
                questionView(index: index, question: question)
            }
            Button(submitted ? "Sent" : "Send answer") { submit() }
                .font(.callout.weight(.semibold))
                .buttonStyle(.borderedProminent)
                .disabled(submitted || !allAnswered)
        }
        .disabled(submitted)
    }

    private func questionView(index: Int, question: BatonQuestion) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if let header = question.header, !header.isEmpty {
                Text(header.uppercased())
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(.secondary)
            }
            Text(question.question)
                .font(.callout.weight(.medium))
                .frame(maxWidth: .infinity, alignment: .leading)
            ForEach(Array(question.options.enumerated()), id: \.offset) { _, option in
                optionButton(index: index, multiSelect: question.multiSelect ?? false, option: option)
            }
        }
    }

    private func optionButton(
        index: Int,
        multiSelect: Bool,
        option: BatonQuestionOption
    ) -> some View {
        let isSelected = picks[index]?.contains(option.label) ?? false
        return Button {
            toggle(index: index, label: option.label, multiSelect: multiSelect)
        } label: {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: isSelected ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(isSelected ? Color.accentColor : .secondary)
                VStack(alignment: .leading, spacing: 2) {
                    Text(option.label).font(.callout.weight(.semibold))
                    if let description = option.description, !description.isEmpty {
                        Text(description)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(10)
            .background(Color.accentColor.opacity(isSelected ? 0.22 : 0.10))
            .clipShape(RoundedRectangle(cornerRadius: 10))
        }
        .buttonStyle(.plain)
    }

    private func toggle(index: Int, label: String, multiSelect: Bool) {
        var set = picks[index] ?? []
        if multiSelect {
            if set.contains(label) { set.remove(label) } else { set.insert(label) }
        } else {
            set = [label]
        }
        picks[index] = set
    }

    private func submit() {
        guard !submitted, allAnswered else { return }
        let answer = payload.questions.enumerated()
            .map { index, question -> String in
                // Rebuild selection order from the options, not the Set.
                let labels = question.options
                    .map(\.label)
                    .filter { picks[index]?.contains($0) ?? false }
                // Conductor's questions carry no header, so fall back to the question
                // itself — otherwise a multi-question answer is just unlabelled lists.
                let label = question.header.flatMap { $0.isEmpty ? nil : $0 } ?? question.question
                return "\(label): \(labels.joined(separator: ", "))"
            }
            .joined(separator: "\n")
        submitted = true
        onAnswer(answer)
    }
}

private struct TableBlock: View {
    let header: [String]
    let rows: [[String]]

    var body: some View {
        ScrollView(.horizontal, showsIndicators: true) {
            Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 6) {
                GridRow {
                    ForEach(header.indices, id: \.self) { i in
                        Text(header[i]).font(.footnote.weight(.semibold))
                    }
                }
                Divider()
                ForEach(rows.indices, id: \.self) { r in
                    GridRow {
                        ForEach(rows[r].indices, id: \.self) { c in
                            Text(rows[r][c]).font(.footnote)
                        }
                    }
                }
            }
            .padding(10)
        }
        .background(Color.black.opacity(0.18))
        .clipShape(RoundedRectangle(cornerRadius: 8))
    }
}

/// One-time, main-thread cache of parsed markdown per message. Keeps typing and
/// the 4s refresh cheap: blocks and inline AttributedStrings are parsed once.
@MainActor
final class MarkdownCache {
    static let shared = MarkdownCache()

    // Keyed by message/paragraph text. Cleared wholesale past a cap so a long
    // session can't grow the cache without bound and get the app OOM-killed.
    private let maxEntries = 400
    private var blockCache: [String: [MarkdownBlock]] = [:]
    private var attrCache: [String: AttributedString] = [:]

    func blocks(_ text: String) -> [MarkdownBlock] {
        if let cached = blockCache[text] { return cached }
        if blockCache.count >= maxEntries { blockCache.removeAll(keepingCapacity: true) }
        let parsed = Markdown.blocks(from: text)
        blockCache[text] = parsed
        return parsed
    }

    func attributed(_ paragraph: String) -> AttributedString {
        if let cached = attrCache[paragraph] { return cached }
        if attrCache.count >= maxEntries { attrCache.removeAll(keepingCapacity: true) }
        let options = AttributedString.MarkdownParsingOptions(
            interpretedSyntax: .inlineOnlyPreservingWhitespace
        )
        let escaped = Markdown.escapeTilde(paragraph)
        let result =
            (try? AttributedString(markdown: escaped, options: options))
            ?? AttributedString(paragraph)
        attrCache[paragraph] = result
        return result
    }
}
