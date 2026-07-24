import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { executeCommand } from "./executor";

const FIXTURE_STATEMENTS = [
  "CREATE TABLE repos (id TEXT PRIMARY KEY, name TEXT)",
  `CREATE TABLE workspaces (
    id TEXT PRIMARY KEY, repository_id TEXT, directory_name TEXT, workspace_name TEXT,
    branch TEXT, state TEXT DEFAULT 'ready', workspace_path TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE sessions (
    id TEXT PRIMARY KEY, workspace_id TEXT, title TEXT DEFAULT 'Untitled',
    status TEXT DEFAULT 'idle', model TEXT, agent_type TEXT, claude_session_id TEXT,
    is_hidden INTEGER DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE session_messages (
    id TEXT PRIMARY KEY, session_id TEXT, role TEXT, content TEXT,
    sent_at TEXT, turn_id TEXT, queue_order INTEGER, sender_id TEXT, model TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
];

let cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
});

const setup = ({
  status = "idle",
  claudeSessionId = "cc-old",
}: { status?: string; claudeSessionId?: string | null } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "baton-exec-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

  const dbPath = join(dir, "conductor.db");
  const db = new Database(dbPath);
  db.run("PRAGMA journal_mode = WAL");
  for (const statement of FIXTURE_STATEMENTS) db.run(statement);
  db.run("INSERT INTO repos (id, name) VALUES ('r1', 'jamg')");
  db.run(
    `INSERT INTO workspaces (id, repository_id, directory_name, branch, workspace_path)
     VALUES ('w1', 'r1', 'gwangju', 'feature-x', '${dir}')`,
  );
  db.query(
    "INSERT INTO sessions (id, workspace_id, title, status, model, claude_session_id) VALUES ('s1', 'w1', 'Fix bug', ?, 'fable-5', ?)",
  ).run(status, claudeSessionId);
  db.run(
    `INSERT INTO session_messages (id, session_id, role, content, sent_at, turn_id, queue_order, sender_id, model)
     VALUES ('native-1', 's1', 'user', 'earlier native message', '2026-07-01T10:00:00.000Z', 'native-1', 1, 'user-uuid-1', 'fable-5')`,
  );
  cleanups.push(() => db.close());

  const fakeClaude = join(dir, "claude");
  writeFileSync(
    fakeClaude,
    `#!/bin/bash
echo "$@" > "$(dirname "$0")/claude-args.txt"
echo '{"type":"system","subtype":"init","session_id":"cc-new"}'
echo '{"type":"assistant","session_id":"cc-new","message":{"role":"assistant","content":[{"type":"text","text":"Done."}]}}'
echo '{"type":"rate_limit_event","rate_limit_info":{"status":"allowed"}}'
echo '{"type":"result","subtype":"success","session_id":"cc-new","result":"Done."}'
`,
  );
  chmodSync(fakeClaude, 0o755);

  return { dir, dbPath, db, fakeClaude };
};

describe("executeCommand", () => {
  test("happy path: inserts user row, mirrors output, updates status and session id", async () => {
    const { dbPath, db, fakeClaude } = setup();

    const result = await executeCommand({
      dbPath,
      claudeBin: fakeClaude,
      command: { id: "c1", sessionId: "s1", text: "continue please" },
    });

    expect(result).toEqual({ ok: true });

    const userRow = db
      .query(
        `SELECT id, content, turn_id, sent_at, queue_order, sender_id, model
         FROM session_messages WHERE role = 'user' AND id != 'native-1'`,
      )
      .get() as {
      id: string;
      content: string;
      turn_id: string;
      sent_at: string;
      queue_order: number;
      sender_id: string;
      model: string;
    };
    expect(userRow.content).toBe("continue please");
    // Conductor's UI only renders user rows shaped like its own: turn_id equal
    // to the message id, queue_order=1, sender_id and model populated.
    expect(userRow.turn_id).toBe(userRow.id);
    expect(userRow.queue_order).toBe(1);
    expect(userRow.sender_id).toBe("user-uuid-1");
    expect(userRow.model).toBe("fable-5");
    // Conductor writes ISO-8601 with milliseconds; mismatched formats break
    // lexicographic ordering in chat history.
    expect(userRow.sent_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    // The fake claude emits 4 lines but rate_limit_event is not a type Conductor
    // stores natively — mirroring it makes Conductor render "This message could
    // not be displayed", so it must be skipped. 3 renderable rows remain.
    const mirrored = db
      .query("SELECT count(*) AS n FROM session_messages WHERE role = 'assistant'")
      .get() as { n: number };
    expect(mirrored.n).toBe(3);

    const rateLimit = db
      .query(
        "SELECT count(*) AS n FROM session_messages WHERE content LIKE '%rate_limit_event%'",
      )
      .get() as { n: number };
    expect(rateLimit.n).toBe(0);

    // Conductor groups a turn by turn_id: every mirrored assistant row must carry
    // the user message's turn_id, otherwise the reply renders as a bare "..." with
    // no visible response.
    const linked = db
      .query(
        "SELECT count(*) AS n FROM session_messages WHERE role = 'assistant' AND turn_id = ?",
      )
      .get(userRow.turn_id) as { n: number };
    expect(linked.n).toBe(3);

    const session = db
      .query("SELECT status, claude_session_id FROM sessions WHERE id = 's1'")
      .get() as { status: string; claude_session_id: string };
    expect(session.status).toBe("idle");
    expect(session.claude_session_id).toBe("cc-new");
  });

  test("passes the configured permission mode to claude", async () => {
    const { dir, dbPath, fakeClaude } = setup();

    await executeCommand({
      dbPath,
      claudeBin: fakeClaude,
      command: { id: "c1", sessionId: "s1", text: "do work" },
      permissionMode: "bypassPermissions",
    });

    const args = readFileSync(join(dir, "claude-args.txt"), "utf8");
    expect(args).toContain("--permission-mode bypassPermissions");
  });

  test("rejects when the session is busy", async () => {
    const { dbPath, db, fakeClaude } = setup({ status: "working" });

    const result = await executeCommand({
      dbPath,
      claudeBin: fakeClaude,
      command: { id: "c1", sessionId: "s1", text: "hi" },
    });

    expect(result).toEqual({ ok: false, error: "busy" });
    const count = db
      .query("SELECT count(*) AS n FROM session_messages WHERE id != 'native-1'")
      .get() as { n: number };
    expect(count.n).toBe(0);
  });

  test("rejects when the session has no claude session id", async () => {
    const { dbPath, fakeClaude } = setup({ claudeSessionId: null });

    const result = await executeCommand({
      dbPath,
      claudeBin: fakeClaude,
      command: { id: "c1", sessionId: "s1", text: "hi" },
    });

    expect(result).toEqual({ ok: false, error: "no_claude_session" });
  });

  test("resets status and reports spawn failure for a missing binary", async () => {
    const { dbPath, db } = setup();

    const result = await executeCommand({
      dbPath,
      claudeBin: "/nonexistent/claude",
      command: { id: "c1", sessionId: "s1", text: "hi" },
    });

    expect(result).toEqual({ ok: false, error: "spawn_failed" });
    const session = db.query("SELECT status FROM sessions WHERE id = 's1'").get() as {
      status: string;
    };
    expect(session.status).toBe("idle");
  });

  test("falls back to a sender_id from another session when the target has none", async () => {
    const { dbPath, db, fakeClaude } = setup();
    db.run(
      "INSERT INTO sessions (id, workspace_id, title, status, model, claude_session_id) VALUES ('s2', 'w1', 'Other', 'idle', 'opus', 'cc-2')",
    );

    const result = await executeCommand({
      dbPath,
      claudeBin: fakeClaude,
      command: { id: "c1", sessionId: "s2", text: "hi" },
    });

    expect(result).toEqual({ ok: true });
    const row = db
      .query("SELECT sender_id, model FROM session_messages WHERE session_id = 's2' AND role = 'user'")
      .get() as { sender_id: string; model: string };
    expect(row.sender_id).toBe("user-uuid-1");
    expect(row.model).toBe("opus");
  });

  test("unknown session id is rejected as busy-equivalent failure", async () => {
    const { dbPath, fakeClaude } = setup();

    const result = await executeCommand({
      dbPath,
      claudeBin: fakeClaude,
      command: { id: "c1", sessionId: "missing", text: "hi" },
    });

    expect(result.ok).toBe(false);
  });
});
