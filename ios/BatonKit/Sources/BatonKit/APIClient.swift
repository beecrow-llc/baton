import Foundation

public actor APIClient {
    public static let shared = APIClient()

    private let session = URLSession.shared

    private init() {}

    // MARK: - API

    public func overview() async throws -> OverviewResponse {
        try await request(method: "GET", path: "/api/app/overview")
    }

    public func messages(
        sessionId: String,
        limit: Int = 50,
        before: String? = nil
    ) async throws -> [ChatMessage] {
        var path = "/api/app/sessions/\(sessionId)/messages?limit=\(limit)"
        if let before {
            let encoded = before.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? before
            path += "&before=\(encoded)"
        }
        let response: MessagesResponse = try await request(method: "GET", path: path)
        return response.messages
    }

    public func reply(sessionId: String, text: String) async throws -> String {
        let response: ReplyResponse = try await request(
            method: "POST",
            path: "/api/app/sessions/\(sessionId)/reply",
            body: ["text": text]
        )
        return response.commandId
    }

    public func commandStatus(id: String) async throws -> CommandStatusResponse {
        try await request(method: "GET", path: "/api/app/commands/\(id)")
    }

    public func updateDevice(token: String) async throws {
        let _: OkResponse = try await request(
            method: "PUT",
            path: "/api/app/device",
            body: ["token": token]
        )
    }

    // MARK: - HTTP

    private func request<T: Codable>(
        method: String,
        path: String,
        body: [String: String]? = nil
    ) async throws -> T {
        guard let baseURL = KeychainHelper.workerUrl,
              let secret = KeychainHelper.appSecret,
              let url = URL(string: "\(baseURL)\(path)")
        else {
            throw APIError.notPaired
        }

        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("Bearer \(secret)", forHTTPHeaderField: "Authorization")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }

        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw APIError.invalidResponse
        }
        guard (200...299).contains(http.statusCode) else {
            let errorBody = try? JSONDecoder().decode(ErrorResponse.self, from: data)
            throw APIError.server(
                statusCode: http.statusCode,
                message: errorBody?.error ?? "Request failed"
            )
        }
        return try JSONDecoder().decode(T.self, from: data)
    }
}

private struct OkResponse: Codable {
    let ok: Bool?
}

private struct ErrorResponse: Codable {
    let error: String?
}

public enum APIError: LocalizedError {
    case notPaired
    case invalidResponse
    case server(statusCode: Int, message: String)

    public var errorDescription: String? {
        switch self {
        case .notPaired:
            return "Not paired with a Baton bridge"
        case .invalidResponse:
            return "Invalid server response"
        case let .server(code, message):
            return "Error \(code): \(message)"
        }
    }
}
