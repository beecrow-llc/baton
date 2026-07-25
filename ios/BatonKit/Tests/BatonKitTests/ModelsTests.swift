import XCTest

@testable import BatonKit

final class ModelsTests: XCTestCase {
    func testDecodesOverviewResponse() throws {
        let json = """
        {
          "workspaces": [
            {"id": "w1", "name": "feature-x", "repoName": "jamg", "branch": "feature-x",
             "state": "ready", "pinnedAt": "2026-07-04T10:00:00.000Z",
             "updatedAt": "2026-07-03 10:00:00"}
          ],
          "sessions": [
            {"id": "s1", "workspaceId": "w1", "title": "Fix bug", "status": "working",
             "model": "claude-fable-5", "agentType": "claude", "isHidden": true,
             "updatedAt": "2026-07-03 10:00:00"}
          ]
        }
        """
        let overview = try JSONDecoder().decode(OverviewResponse.self, from: Data(json.utf8))

        XCTAssertEqual(overview.workspaces.first?.name, "feature-x")
        XCTAssertEqual(overview.workspaces.first?.isPinned, true)
        XCTAssertEqual(overview.sessions.first?.status, .working)
        XCTAssertEqual(overview.sessions.first?.model, "claude-fable-5")
        XCTAssertEqual(overview.sessions.first?.isHidden, true)
    }

    func testUnknownStatusFallsBack() throws {
        let json = """
        {"id": "s1", "workspaceId": "w1", "title": "T", "status": "brand_new",
         "model": null, "agentType": null, "updatedAt": "2026-07-03 10:00:00"}
        """
        let session = try JSONDecoder().decode(Session.self, from: Data(json.utf8))

        XCTAssertEqual(session.status, .unknown)
        XCTAssertEqual(session.isHidden, false)
    }

    func testWorkspaceWithoutPinIsNotPinned() throws {
        let json = """
        {"id": "w1", "name": "x", "repoName": "r", "branch": "b",
         "state": "ready", "pinnedAt": null, "updatedAt": "2026-07-03 10:00:00"}
        """
        let workspace = try JSONDecoder().decode(Workspace.self, from: Data(json.utf8))

        XCTAssertFalse(workspace.isPinned)
    }

    func testDecodesChatMessage() throws {
        let json = """
        {"messages": [
          {"id": "m1", "sessionId": "s1", "role": "assistant",
           "text": "Done.", "sentAt": "2026-07-03 10:00:00"}
        ]}
        """
        let response = try JSONDecoder().decode(MessagesResponse.self, from: Data(json.utf8))

        XCTAssertEqual(response.messages.first?.role, .assistant)
        XCTAssertEqual(response.messages.first?.text, "Done.")
    }

    func testDecodesQuestionPayload() throws {
        let json = #"{"questions":[{"question":"Which?","header":"Design","multiSelect":false,"options":[{"label":"A","description":"does a"},{"label":"B","description":null}]}]}"#
        let text = BatonQuestionPayload.prefix + json

        let payload = try XCTUnwrap(BatonQuestionPayload.decode(from: text))

        XCTAssertEqual(payload.questions.first?.question, "Which?")
        XCTAssertEqual(payload.questions.first?.options.map(\.label), ["A", "B"])
    }

    func testDecodesQuestionWithStringOptions() throws {
        let json = #"{"questions":[{"question":"Which platform?","options":["web only","api only"]}]}"#
        let text = BatonQuestionPayload.prefix + json

        let payload = try XCTUnwrap(BatonQuestionPayload.decode(from: text))

        XCTAssertEqual(payload.questions.first?.options.map(\.label), ["web only", "api only"])
        XCTAssertNil(payload.questions.first?.options.first?.description)
        XCTAssertNil(payload.questions.first?.header)
    }

    func testPlainTextIsNotAQuestion() {
        XCTAssertNil(BatonQuestionPayload.decode(from: "just a normal reply"))
    }

    func testAwaitsResponseOnlyForActionCards() {
        let message = { (text: String) in
            ChatMessage(id: "m1", sessionId: "s1", role: .assistant, text: text, sentAt: "2026-07-03 10:00:00")
        }

        XCTAssertTrue(message(BatonQuestionPayload.prefix + #"{"questions":[]}"#).awaitsResponse)
        XCTAssertTrue(message(BatonPlanPayload.prefix + #"{"plan":"x","allowedPrompts":[]}"#).awaitsResponse)
        XCTAssertFalse(message("Done.").awaitsResponse)
    }

    func testDecodesPlanPayload() throws {
        let json = "{\"plan\":\"Do the thing.\",\"allowedPrompts\":[{\"tool\":\"Bash\",\"prompt\":\"run x\"}]}"
        let text = BatonPlanPayload.prefix + json

        let payload = try XCTUnwrap(BatonPlanPayload.decode(from: text))

        XCTAssertTrue(payload.plan.contains("Do the thing."))
        XCTAssertEqual(payload.allowedPrompts.first?.tool, "Bash")
        XCTAssertEqual(payload.allowedPrompts.first?.prompt, "run x")
    }

    func testPlanPayloadIsNotAQuestion() {
        let text = BatonPlanPayload.prefix + "{\"plan\":\"x\",\"allowedPrompts\":[]}"
        XCTAssertNil(BatonQuestionPayload.decode(from: text))
        XCTAssertNotNil(BatonPlanPayload.decode(from: text))
    }

    func testDecodesPairingString() throws {
        let payload = #"{"url":"https://baton.example.workers.dev","secret":"abc123"}"#
        let encoded = Data(payload.utf8).base64EncodedString()

        let pairing = try XCTUnwrap(PairingPayload.decode(from: encoded))

        XCTAssertEqual(pairing.url, "https://baton.example.workers.dev")
        XCTAssertEqual(pairing.secret, "abc123")
    }

    func testRejectsGarbagePairingString() {
        XCTAssertNil(PairingPayload.decode(from: "not-base64!!!"))
    }
}
