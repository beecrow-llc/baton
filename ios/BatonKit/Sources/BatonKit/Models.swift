import Foundation

public enum SessionStatus: String, Codable, Sendable {
    case idle
    case working
    case needsUserInput = "needs_user_input"
    case needsPlanResponse = "needs_plan_response"
    case error
    case cancelling
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = SessionStatus(rawValue: raw) ?? .unknown
    }
}

public struct Workspace: Codable, Identifiable, Sendable, Hashable {
    public let id: String
    public let name: String
    public let repoName: String
    public let branch: String
    public let state: String
    public let pinnedAt: String?
    public let updatedAt: String

    public var isPinned: Bool { pinnedAt != nil }
}

public struct Session: Codable, Identifiable, Sendable, Hashable {
    public let id: String
    public let workspaceId: String
    public let title: String
    public let status: SessionStatus
    public let model: String?
    public let agentType: String?
    public let isHidden: Bool
    public let updatedAt: String

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        workspaceId = try container.decode(String.self, forKey: .workspaceId)
        title = try container.decode(String.self, forKey: .title)
        status = try container.decode(SessionStatus.self, forKey: .status)
        model = try container.decodeIfPresent(String.self, forKey: .model)
        agentType = try container.decodeIfPresent(String.self, forKey: .agentType)
        isHidden = try container.decodeIfPresent(Bool.self, forKey: .isHidden) ?? false
        updatedAt = try container.decode(String.self, forKey: .updatedAt)
    }
}

public enum MessageRole: String, Codable, Sendable {
    case user
    case assistant
    case system
}

public struct ChatMessage: Codable, Identifiable, Sendable, Hashable {
    public let id: String
    public let sessionId: String
    public let role: MessageRole
    public let text: String
    public let sentAt: String

    /// A card the agent is blocked on — a question to answer or a plan to approve.
    /// The chat tints these so an idle agent waiting on you is impossible to miss.
    public var awaitsResponse: Bool {
        text.hasPrefix(BatonQuestionPayload.prefix) || text.hasPrefix(BatonPlanPayload.prefix)
    }
}

public struct OverviewResponse: Codable, Sendable {
    public let workspaces: [Workspace]
    public let sessions: [Session]
}

public struct MessagesResponse: Codable, Sendable {
    public let messages: [ChatMessage]
}

public struct ReplyResponse: Codable, Sendable {
    public let commandId: String
}

public struct CommandStatusResponse: Codable, Sendable {
    public let status: String
    public let error: String?
}

public struct BatonQuestionOption: Codable, Sendable, Hashable {
    public let label: String
    public let description: String?

    /// The bridge normalizes options to `{label, description}`, but the app on the
    /// phone is updated far less often than the bridge on the Mac — accept a bare
    /// string too, so an older payload still renders as options instead of raw JSON.
    public init(from decoder: Decoder) throws {
        if let label = try? decoder.singleValueContainer().decode(String.self) {
            self.label = label
            description = nil
            return
        }
        let container = try decoder.container(keyedBy: CodingKeys.self)
        label = try container.decode(String.self, forKey: .label)
        description = try container.decodeIfPresent(String.self, forKey: .description)
    }
}

public struct BatonQuestion: Codable, Sendable, Hashable {
    public let question: String
    public let header: String?
    public let multiSelect: Bool?
    public let options: [BatonQuestionOption]
}

/// An agent's AskUserQuestion, forwarded by the bridge as a message whose text is
/// `prefix + JSON`. The app renders it as tappable options instead of raw text.
public struct BatonQuestionPayload: Codable, Sendable {
    public let questions: [BatonQuestion]

    public static let prefix = "⟦baton:question⟧"

    public static func decode(from text: String) -> BatonQuestionPayload? {
        guard text.hasPrefix(prefix) else { return nil }
        let json = String(text.dropFirst(prefix.count))
        return try? JSONDecoder().decode(BatonQuestionPayload.self, from: Data(json.utf8))
    }
}

public struct BatonAllowedPrompt: Codable, Sendable, Hashable {
    public let tool: String
    public let prompt: String
}

/// An agent's plan (ExitPlanMode), forwarded by the bridge as `prefix + JSON`.
/// The app renders it as a read-only action card — approval stays on the Mac,
/// which owns the live agent process blocked on the plan prompt.
public struct BatonPlanPayload: Codable, Sendable {
    public let plan: String
    public let allowedPrompts: [BatonAllowedPrompt]

    public static let prefix = "⟦baton:plan⟧"

    public static func decode(from text: String) -> BatonPlanPayload? {
        guard text.hasPrefix(prefix) else { return nil }
        let json = String(text.dropFirst(prefix.count))
        return try? JSONDecoder().decode(BatonPlanPayload.self, from: Data(json.utf8))
    }
}

public struct PairingPayload: Codable, Sendable {
    public let url: String
    public let secret: String

    public static func decode(from encoded: String) -> PairingPayload? {
        let trimmed = encoded.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let data = Data(base64Encoded: trimmed) else { return nil }
        return try? JSONDecoder().decode(PairingPayload.self, from: data)
    }
}
