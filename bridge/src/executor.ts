import { Database } from "bun:sqlite";
import { dirname } from "node:path";

import type { Command, CommandResult } from "./types";

const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;
const REPLYABLE_STATUSES = new Set(["idle", "needs_user_input", "needs_plan_response"]);

type SessionRow = {
  status: string;
  claude_session_id: string | null;
  workspace_path: string | null;
  model: string | null;
};

// Conductor natively stores only these top-level event types; anything else
// (e.g. rate_limit_event) it strips, so mirroring it renders as "This message
// could not be displayed". Skip unrenderable types but still read session_id.
const RENDERABLE_TYPES: ReadonlySet<string> = new Set([
  "assistant",
  "user",
  "system",
  "result",
  "error",
]);

const mirrorLine = ({
  db,
  sessionId,
  turnId,
  line,
}: {
  db: Database;
  sessionId: string;
  turnId: string;
  line: string;
}): string | null => {
  let event: { type?: unknown; session_id?: unknown };
  try {
    event = JSON.parse(line) as { type?: unknown; session_id?: unknown };
  } catch {
    return null;
  }

  if (typeof event.type === "string" && RENDERABLE_TYPES.has(event.type)) {
    db.query(
      `INSERT INTO session_messages (id, session_id, role, content, sent_at, turn_id)
       VALUES (?, ?, 'assistant', ?, ?, ?)`,
    ).run(crypto.randomUUID(), sessionId, line, new Date().toISOString(), turnId);
  }

  return typeof event.session_id === "string" ? event.session_id : null;
};

export const executeCommand = async ({
  dbPath,
  claudeBin,
  command,
  permissionMode = "default",
  timeoutMs = DEFAULT_TIMEOUT_MS,
}: {
  dbPath: string;
  claudeBin: string;
  command: Command;
  permissionMode?: string;
  timeoutMs?: number;
}): Promise<CommandResult> => {
  const db = new Database(dbPath);
  db.run("PRAGMA busy_timeout = 5000");

  const setStatus = (status: string): void => {
    db.query("UPDATE sessions SET status = ?, updated_at = datetime('now') WHERE id = ?").run(
      status,
      command.sessionId,
    );
  };

  try {
    const session = db
      .query(
        `SELECT s.status, s.claude_session_id, w.workspace_path, s.model
         FROM sessions s
         LEFT JOIN workspaces w ON w.id = s.workspace_id
         WHERE s.id = ?`,
      )
      .get(command.sessionId) as SessionRow | null;

    if (session === null) return { ok: false, error: "no_claude_session" };
    if (!REPLYABLE_STATUSES.has(session.status)) return { ok: false, error: "busy" };
    if (session.claude_session_id === null || session.claude_session_id === "") {
      return { ok: false, error: "no_claude_session" };
    }
    if (session.workspace_path === null || session.workspace_path === "") {
      return { ok: false, error: "spawn_failed" };
    }

    // Conductor's UI renders only user rows shaped like its own: turn_id equal
    // to the message id, queue_order=1, sender_id and model populated.
    const sender = db
      .query(
        `SELECT sender_id FROM session_messages
         WHERE sender_id IS NOT NULL
         ORDER BY (session_id = ?) DESC, created_at DESC
         LIMIT 1`,
      )
      .get(command.sessionId) as { sender_id: string } | null;

    const messageId = crypto.randomUUID();
    // Insert the user row and flip status together, so a crash can't leave an
    // orphan message with the session still 'idle' in Conductor's UI.
    db.run("BEGIN");
    db.query(
      `INSERT INTO session_messages
         (id, session_id, role, content, sent_at, turn_id, queue_order, sender_id, model)
       VALUES (?, ?, 'user', ?, ?, ?, 1, ?, ?)`,
    ).run(
      messageId,
      command.sessionId,
      command.text,
      new Date().toISOString(),
      messageId,
      sender?.sender_id ?? null,
      session.model,
    );
    setStatus("working");
    db.run("COMMIT");

    let proc: ReturnType<typeof Bun.spawn>;
    try {
      proc = Bun.spawn({
        cmd: [
          claudeBin,
          "--resume",
          session.claude_session_id,
          "-p",
          command.text,
          "--output-format",
          "stream-json",
          "--verbose",
          "--permission-mode",
          permissionMode,
        ],
        cwd: session.workspace_path,
        // claude is a node shebang script; the launchd daemon's PATH lacks the
        // nvm bin dir that holds node. That dir is where claudeBin lives, so
        // prepend it to PATH for the child to resolve node.
        env: { ...process.env, PATH: `${dirname(claudeBin)}:${process.env["PATH"] ?? ""}` },
        stdout: "pipe",
        // Ignore (not pipe) stderr: an unread stderr pipe fills its buffer and
        // stalls the child, which blocks the stdout loop and looks like a hang.
        // Real errors still arrive on stdout as stream-json result/error events.
        stderr: "ignore",
        stdin: "ignore",
      });
    } catch {
      setStatus("idle");
      return { ok: false, error: "spawn_failed" };
    }

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill();
    }, timeoutMs);

    // Resume forks a new Claude Code session id; capture it from the first
    // stream event so Conductor keeps resuming the right session afterwards.
    let sessionIdUpdated = false;
    const decoder = new TextDecoder();
    let buffer = "";
    const handleLine = (line: string): void => {
      const trimmed = line.trim();
      if (trimmed === "") return;
      const claudeSessionId = mirrorLine({
        db,
        sessionId: command.sessionId,
        turnId: messageId,
        line: trimmed,
      });
      if (!sessionIdUpdated && claudeSessionId !== null) {
        db.query("UPDATE sessions SET claude_session_id = ? WHERE id = ?").run(
          claudeSessionId,
          command.sessionId,
        );
        sessionIdUpdated = true;
      }
    };

    for await (const chunk of proc.stdout as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) handleLine(line);
    }
    handleLine(buffer);

    const exitCode = await proc.exited;
    clearTimeout(timer);

    if (timedOut) {
      setStatus("idle");
      return { ok: false, error: "timeout" };
    }
    if (exitCode !== 0) {
      setStatus("error");
      return { ok: false, error: "spawn_failed" };
    }
    setStatus("idle");
    return { ok: true };
  } finally {
    db.close();
  }
};
