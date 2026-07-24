import { Database } from "bun:sqlite";

import type { ConductorMessageRow, SessionStatus, SessionSummary, WorkspaceSummary } from "./types";

const REQUIRED_COLUMNS: Record<string, string[]> = {
  repos: ["id", "name"],
  workspaces: [
    "id",
    "repository_id",
    "directory_name",
    "workspace_name",
    "branch",
    "state",
    "workspace_path",
    "pinned_at",
    "updated_at",
  ],
  sessions: [
    "id",
    "workspace_id",
    "title",
    "status",
    "model",
    "agent_type",
    "claude_session_id",
    "is_hidden",
    "updated_at",
  ],
  session_messages: ["id", "session_id", "role", "content", "sent_at", "created_at"],
};

const KNOWN_STATUSES: ReadonlySet<string> = new Set([
  "idle",
  "working",
  "needs_user_input",
  "needs_plan_response",
  "error",
  "cancelling",
]);

const normalizeStatus = (status: string | null): SessionStatus =>
  status !== null && KNOWN_STATUSES.has(status) ? (status as SessionStatus) : "unknown";

type WorkspaceRow = {
  id: string;
  name: string | null;
  repo_name: string | null;
  branch: string | null;
  state: string | null;
  pinned_at: string | null;
  updated_at: string;
};

type SessionRow = {
  id: string;
  workspace_id: string;
  title: string | null;
  status: string | null;
  model: string | null;
  agent_type: string | null;
  is_hidden: number | null;
  updated_at: string;
};

type MessageRowWithRowid = ConductorMessageRow & { rowid: number };

const probeSchema = (db: Database): void => {
  const missing: string[] = [];
  for (const [table, columns] of Object.entries(REQUIRED_COLUMNS)) {
    const rows = db.query(`PRAGMA table_info(${table})`).all() as { name: string }[];
    const present = new Set(rows.map((column) => column.name));
    for (const column of columns) {
      if (!present.has(column)) missing.push(`${table}.${column}`);
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `Conductor DB schema mismatch — missing columns: ${missing.join(", ")}. ` +
        "Conductor may have changed its schema; update Baton's bridge.",
    );
  }
};

export type ConductorDb = ReturnType<typeof openConductorDb>;

export const openConductorDb = (path: string) => {
  const db = new Database(path, { readonly: true });
  db.run("PRAGMA busy_timeout = 5000");
  probeSchema(db);

  const workspacesQuery = db.query(`
    SELECT w.id,
           COALESCE(NULLIF(w.workspace_name, ''), NULLIF(w.branch, ''), w.directory_name) AS name,
           r.name AS repo_name,
           w.branch,
           w.state,
           w.pinned_at,
           w.updated_at
    FROM workspaces w
    LEFT JOIN repos r ON r.id = w.repository_id
    WHERE COALESCE(w.state, '') != 'archived'
    ORDER BY w.updated_at DESC
  `);

  // Hidden sessions of a live workspace still sync — the app filters them behind
  // a toggle. Only archived-workspace sessions are dropped.
  const sessionsQuery = db.query(`
    SELECT s.id, s.workspace_id, s.title, s.status, s.model, s.agent_type, s.is_hidden, s.updated_at
    FROM sessions s
    JOIN workspaces w ON w.id = s.workspace_id AND COALESCE(w.state, '') != 'archived'
    ORDER BY s.updated_at DESC
  `);

  const messagesSinceQuery = db.query(`
    SELECT m.rowid AS rowid, m.id, m.session_id, m.role, m.content, m.sent_at, m.created_at
    FROM session_messages m
    JOIN sessions s ON s.id = m.session_id
    JOIN workspaces w ON w.id = s.workspace_id AND COALESCE(w.state, '') != 'archived'
    WHERE m.rowid > ?
    ORDER BY m.rowid
  `);

  const maxRowidQuery = db.query("SELECT COALESCE(MAX(rowid), 0) AS max_rowid FROM session_messages");

  const recentMessagesQuery = db.query(`
    SELECT id, session_id, role, content, sent_at, created_at
    FROM (
      SELECT m.id, m.session_id, m.role, m.content, m.sent_at, m.created_at, m.rowid AS rid
      FROM session_messages m
      WHERE m.session_id = ?
      ORDER BY m.rowid DESC
      LIMIT ?
    )
    ORDER BY rid
  `);

  return {
    dataVersion: (): number => {
      const row = db.query("PRAGMA data_version").get() as { data_version: number };
      return row.data_version;
    },

    maxMessageRowid: (): number => {
      const row = maxRowidQuery.get() as { max_rowid: number };
      return row.max_rowid;
    },

    getWorkspaces: (): WorkspaceSummary[] => {
      const rows = workspacesQuery.all() as WorkspaceRow[];
      return rows.map((row) => ({
        id: row.id,
        name: row.name ?? "",
        repoName: row.repo_name ?? "",
        branch: row.branch ?? "",
        state: row.state ?? "",
        pinnedAt: row.pinned_at,
        updatedAt: row.updated_at,
      }));
    },

    getSessions: (): SessionSummary[] => {
      const rows = sessionsQuery.all() as SessionRow[];
      return rows.map((row) => ({
        id: row.id,
        workspaceId: row.workspace_id,
        title: row.title ?? "Untitled",
        status: normalizeStatus(row.status),
        model: row.model,
        agentType: row.agent_type,
        isHidden: Boolean(row.is_hidden),
        updatedAt: row.updated_at,
      }));
    },

    getRecentMessageRows: ({
      sessionId,
      limit,
    }: {
      sessionId: string;
      limit: number;
    }): ConductorMessageRow[] => recentMessagesQuery.all(sessionId, limit) as ConductorMessageRow[],

    getMessagesSince: (rowid: number): { rows: ConductorMessageRow[]; maxRowid: number } => {
      const rows = messagesSinceQuery.all(rowid) as MessageRowWithRowid[];
      const lastRow = rows.at(-1);
      return {
        rows: rows.map(({ rowid: _rowid, ...row }) => row),
        maxRowid: lastRow?.rowid ?? rowid,
      };
    },

    close: (): void => {
      db.close();
    },
  };
};
