import type { ConductorDb } from "./conductor-db";
import { distill } from "./distill";
import type { ChatMessage, SessionSummary, StatusTransition, WorkspaceSummary } from "./types";

export type WatcherEvents = {
  onWorkspaces: (workspaces: WorkspaceSummary[]) => void;
  onSessions: (sessions: SessionSummary[]) => void;
  onMessages: (messages: ChatMessage[]) => void;
  onTransition: (transition: StatusTransition) => void;
};

export const createWatcher = ({ db, events }: { db: ConductorDb; events: WatcherEvents }) => {
  let first = true;
  let lastDataVersion: number | null = null;
  let lastMessageRowid = db.maxMessageRowid();
  const prevWorkspaces = new Map<string, WorkspaceSummary>();
  const prevSessions = new Map<string, SessionSummary>();

  const changed = <T extends { id: string }>(items: T[], prev: Map<string, T>): T[] =>
    items.filter((item) => JSON.stringify(prev.get(item.id)) !== JSON.stringify(item));

  const tick = (): void => {
    const dataVersion = db.dataVersion();
    if (!first && dataVersion === lastDataVersion) return;
    lastDataVersion = dataVersion;

    const workspaces = db.getWorkspaces();
    const changedWorkspaces = changed(workspaces, prevWorkspaces);
    if (changedWorkspaces.length > 0) events.onWorkspaces(changedWorkspaces);
    for (const workspace of workspaces) prevWorkspaces.set(workspace.id, workspace);

    const sessions = db.getSessions();
    const changedSessions = changed(sessions, prevSessions);
    if (changedSessions.length > 0) events.onSessions(changedSessions);
    if (!first) {
      for (const session of changedSessions) {
        const prev = prevSessions.get(session.id);
        if (prev !== undefined && prev.status !== session.status) {
          events.onTransition({
            sessionId: session.id,
            workspaceName: prevWorkspaces.get(session.workspaceId)?.name ?? "",
            sessionTitle: session.title,
            from: prev.status,
            to: session.status,
          });
        }
      }
    }
    for (const session of sessions) prevSessions.set(session.id, session);

    const { rows, maxRowid } = db.getMessagesSince(lastMessageRowid);
    lastMessageRowid = maxRowid;
    const messages = rows
      .map(distill)
      .filter((msg): msg is ChatMessage => msg !== null);
    if (messages.length > 0) events.onMessages(messages);

    first = false;
  };

  return { tick };
};
