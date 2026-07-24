import { describe, expect, test } from "vitest";

import type { BridgeEvent } from "../types.ts";
import { pushForEvent } from "./push-copy.ts";

const event = (partial: Partial<BridgeEvent>): BridgeEvent => ({
  type: "session_status",
  sessionId: "s1",
  workspaceName: "jamg/feature-x",
  sessionTitle: "Fix bug",
  from: "working",
  to: "idle",
  ...partial,
});

describe("pushForEvent", () => {
  test("working → idle announces completion", () => {
    const push = pushForEvent(event({ from: "working", to: "idle" }));
    expect(push).toEqual({
      title: "jamg/feature-x",
      body: "Fix bug — finished",
      sessionId: "s1",
    });
  });

  test("needs_user_input asks for input", () => {
    const push = pushForEvent(event({ from: "working", to: "needs_user_input" }));
    expect(push?.body).toBe("Fix bug — needs your input");
  });

  test("needs_plan_response asks for input", () => {
    const push = pushForEvent(event({ from: "working", to: "needs_plan_response" }));
    expect(push?.body).toBe("Fix bug — needs your input");
  });

  test("error is announced", () => {
    const push = pushForEvent(event({ from: "working", to: "error" }));
    expect(push?.body).toBe("Fix bug — hit an error");
  });

  test("idle → working is silent", () => {
    expect(pushForEvent(event({ from: "idle", to: "working" }))).toBeNull();
  });

  test("idle reached from a non-working state is silent", () => {
    expect(pushForEvent(event({ from: "error", to: "idle" }))).toBeNull();
  });
});
