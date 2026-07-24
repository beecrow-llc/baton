export type SessionStatus =
  | "idle"
  | "working"
  | "needs_user_input"
  | "needs_plan_response"
  | "error"
  | "cancelling"
  | "unknown";

export type ChatMessage = {
  id: string;
  sessionId: string;
  role: "user" | "assistant" | "system";
  text: string;
  sentAt: string;
};

export type ConductorMessageRow = {
  id: string;
  session_id: string;
  role: string;
  content: string;
  sent_at: string | null;
  created_at: string;
};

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

export type StatusTransition = {
  sessionId: string;
  workspaceName: string;
  sessionTitle: string;
  from: SessionStatus;
  to: SessionStatus;
};

export type Command = {
  id: string;
  sessionId: string;
  text: string;
};

export type CommandResult = {
  ok: boolean;
  error?: "busy" | "no_claude_session" | "spawn_failed" | "timeout";
};
