import type { BridgeEvent } from "../types.ts";

export type PushCopy = {
  title: string;
  body: string;
  sessionId: string;
};

export const pushForEvent = (event: BridgeEvent): PushCopy | null => {
  const push = (body: string): PushCopy => ({
    title: event.workspaceName,
    body: `${event.sessionTitle} — ${body}`,
    sessionId: event.sessionId,
  });

  if (event.to === "needs_user_input" || event.to === "needs_plan_response") {
    return push("needs your input");
  }
  if (event.to === "error") {
    return push("hit an error");
  }
  if (event.to === "idle" && event.from === "working") {
    return push("finished");
  }
  return null;
};
