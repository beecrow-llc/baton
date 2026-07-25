export type Bindings = {
  DB: D1Database;
  BRIDGE_SECRET: string;
  APP_SECRET: string;
  APNS_PRIVATE_KEY: string;
  APNS_KEY_ID: string;
  APNS_TEAM_ID: string;
};

export type SessionStatus =
  | "idle"
  | "working"
  | "needs_user_input"
  | "needs_plan_response"
  | "error"
  | "cancelling"
  | "unknown";

export type WorkspaceSummary = {
  id: string;
  name: string;
  repoName: string;
  branch: string;
  state: string;
  pinnedAt: string | null;
  updatedAt: string;
};

export type SessionSummary = {
  id: string;
  workspaceId: string;
  title: string;
  status: SessionStatus;
  model: string | null;
  agentType: string | null;
  isHidden: boolean;
  updatedAt: string;
};

export type ChatMessage = {
  id: string;
  sessionId: string;
  role: "user" | "assistant" | "system";
  text: string;
  sentAt: string;
};

// Every workspace and session the bridge can still see, so the mirror can drop
// the ones it will never hear about again (archiving removes them from its query).
export type LiveIds = {
  workspaceIds: string[];
  sessionIds: string[];
};

export type BridgeEvent = {
  type: "session_status";
  sessionId: string;
  workspaceName: string;
  sessionTitle: string;
  from: SessionStatus;
  to: SessionStatus;
};

export type CommandStatus = "pending" | "delivered" | "done" | "failed";

export type Command = {
  id: string;
  sessionId: string;
  text: string;
};

export type CommandResult = {
  ok: boolean;
  error?: "busy" | "no_claude_session" | "spawn_failed" | "timeout";
};
