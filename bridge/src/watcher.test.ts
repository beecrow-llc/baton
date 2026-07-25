import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openConductorDb } from "./conductor-db";
import type { ChatMessage, SessionSummary, StatusTransition, WorkspaceSummary } from "./types";
import { createWatcher } from "./watcher";

const FIXTURE_STATEMENTS = [
  "CREATE TABLE repos (id TEXT PRIMARY KEY, name TEXT)",
  `CREATE TABLE workspaces (
    id TEXT PRIMARY KEY, repository_id TEXT, directory_name TEXT, workspace_name TEXT,
    branch TEXT, state TEXT DEFAULT 'ready', workspace_path TEXT, pinned_at TEXT,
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
    sent_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  "INSERT INTO repos (id, name) VALUES ('r1', 'jamg')",
  `INSERT INTO workspaces (id, repository_id, directory_name, workspace_name, branch, workspace_path)
    VALUES ('w1', 'r1', 'gwangju', '', 'feature-x', '/tmp/w1')`,
  `INSERT INTO sessions (id, workspace_id, title, status, model, agent_type, claude_session_id)
    VALUES ('s1', 'w1', 'Fix bug', 'idle', 'claude-fable-5', 'claude', 'cc-1')`,
];

let cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
});

const createFixtureDb = (): { path: string; writer: Database } => {
  const dir = mkdtempSync(join(tmpdir(), "baton-test-"));
  const path = join(dir, "conductor.db");
  const writer = new Database(path);
  writer.run("PRAGMA journal_mode = WAL");
  for (const statement of FIXTURE_STATEMENTS) writer.run(statement);
  cleanups.push(() => {
    writer.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { path, writer };
};

type Collected = {
  workspaces: WorkspaceSummary[][];
  sessions: SessionSummary[][];
  messages: ChatMessage[][];
  transitions: StatusTransition[];
  live: { workspaceIds: string[]; sessionIds: string[] }[];
};

const collectingWatcher = (path: string) => {
  const db = openConductorDb(path);
  cleanups.push(() => db.close());
  const collected: Collected = {
    workspaces: [],
    sessions: [],
    messages: [],
    transitions: [],
    live: [],
  };
  const watcher = createWatcher({
    db,
    events: {
      onWorkspaces: (workspaces) => collected.workspaces.push(workspaces),
      onSessions: (sessions) => collected.sessions.push(sessions),
      onMessages: (messages) => collected.messages.push(messages),
      onTransition: (transition) => collected.transitions.push(transition),
      onLive: (live) => collected.live.push(live),
    },
  });
  return { watcher, collected };
};

describe("openConductorDb schema probe", () => {
  test("throws a clear error when a required column is missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "baton-test-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, "conductor.db");
    const writer = new Database(path);
    writer.run("CREATE TABLE sessions (id TEXT PRIMARY KEY)");
    writer.close();

    expect(() => openConductorDb(path)).toThrow(/sessions\.status/);
  });
});

describe("getRecentMessageRows", () => {
  test("returns the newest rows in ascending order", () => {
    const { path, writer } = createFixtureDb();
    for (const n of [1, 2, 3]) {
      writer.run(
        `INSERT INTO session_messages (id, session_id, role, content, sent_at)
         VALUES ('m${n}', 's1', 'user', 'msg ${n}', '2026-07-03 10:00:0${n}')`,
      );
    }
    const db = openConductorDb(path);
    cleanups.push(() => db.close());

    const rows = db.getRecentMessageRows({ sessionId: "s1", limit: 2 });

    expect(rows.map((row) => row.id)).toEqual(["m2", "m3"]);
  });
});

describe("watcher", () => {
  test("first tick emits full snapshot without transitions", () => {
    const { path } = createFixtureDb();
    const { watcher, collected } = collectingWatcher(path);

    watcher.tick();

    expect(collected.workspaces.at(0)).toEqual([
      {
        id: "w1",
        name: "feature-x",
        repoName: "jamg",
        branch: "feature-x",
        state: "ready",
        pinnedAt: null,
        updatedAt: expect.any(String),
      },
    ]);
    expect(collected.sessions.at(0)).toEqual([
      {
        id: "s1",
        workspaceId: "w1",
        title: "Fix bug",
        status: "idle",
        model: "claude-fable-5",
        agentType: "claude",
        isHidden: false,
        updatedAt: expect.any(String),
      },
    ]);
    expect(collected.transitions).toEqual([]);
  });

  test("quiet tick after snapshot emits nothing", () => {
    const { path } = createFixtureDb();
    const { watcher, collected } = collectingWatcher(path);

    watcher.tick();
    watcher.tick();

    expect(collected.workspaces).toHaveLength(1);
    expect(collected.sessions).toHaveLength(1);
    expect(collected.live).toHaveLength(1);
  });

  test("first tick reports the live ids so the worker can prune", () => {
    const { path } = createFixtureDb();
    const { watcher, collected } = collectingWatcher(path);

    watcher.tick();

    expect(collected.live.at(0)).toEqual({ workspaceIds: ["w1"], sessionIds: ["s1"] });
  });

  // Archiving drops a workspace out of the query entirely, so nothing is "changed"
  // and the worker would keep the stale row (and its pin) forever.
  test("archiving a workspace reports the shrunken live ids", () => {
    const { path, writer } = createFixtureDb();
    writer.run(
      "INSERT INTO workspaces (id, repository_id, directory_name, branch, workspace_path) VALUES ('w2', 'r1', 'old', 'old-branch', '/tmp/w2')",
    );
    writer.run("INSERT INTO sessions (id, workspace_id, title) VALUES ('s2', 'w2', 'Old work')");
    const { watcher, collected } = collectingWatcher(path);
    watcher.tick();

    writer.run("UPDATE workspaces SET state = 'archived' WHERE id = 'w2'");
    watcher.tick();

    expect(collected.live.at(1)).toEqual({ workspaceIds: ["w1"], sessionIds: ["s1"] });
  });

  test("status change emits changed session and transition", () => {
    const { path, writer } = createFixtureDb();
    const { watcher, collected } = collectingWatcher(path);
    watcher.tick();

    writer.run("UPDATE sessions SET status = 'working' WHERE id = 's1'");
    watcher.tick();

    expect(collected.sessions.at(1)?.at(0)?.status).toBe("working");
    expect(collected.transitions).toEqual([
      {
        sessionId: "s1",
        workspaceName: "feature-x",
        sessionTitle: "Fix bug",
        from: "idle",
        to: "working",
      },
    ]);
  });

  test("new message rows are distilled and emitted", () => {
    const { path, writer } = createFixtureDb();
    const { watcher, collected } = collectingWatcher(path);
    watcher.tick();

    writer.run(
      "INSERT INTO session_messages (id, session_id, role, content, sent_at) VALUES ('m1', 's1', 'user', 'Please fix it', '2026-07-03 10:00:00')",
    );
    writer.run(
      `INSERT INTO session_messages (id, session_id, role, content, sent_at) VALUES ('m2', 's1', 'assistant', '{"type":"system","subtype":"init"}', '2026-07-03 10:00:01')`,
    );
    watcher.tick();

    expect(collected.messages).toHaveLength(1);
    expect(collected.messages.at(0)).toEqual([
      {
        id: "m1",
        sessionId: "s1",
        role: "user",
        text: "Please fix it",
        sentAt: "2026-07-03 10:00:00",
      },
    ]);
  });

  test("messages that predate the watcher are not re-emitted", () => {
    const { path, writer } = createFixtureDb();
    writer.run(
      "INSERT INTO session_messages (id, session_id, role, content) VALUES ('m0', 's1', 'user', 'old')",
    );
    const { watcher, collected } = collectingWatcher(path);

    watcher.tick();

    expect(collected.messages).toHaveLength(0);
  });

  test("archived workspaces are excluded; hidden sessions are included with a flag", () => {
    const { path, writer } = createFixtureDb();
    writer.run(
      "INSERT INTO workspaces (id, repository_id, directory_name, branch, state, workspace_path) VALUES ('w2', 'r1', 'old', 'old-branch', 'archived', '/tmp/w2')",
    );
    writer.run("INSERT INTO sessions (id, workspace_id, title, is_hidden) VALUES ('s2', 'w1', 'Hidden', 1)");
    writer.run("INSERT INTO sessions (id, workspace_id, title) VALUES ('s3', 'w2', 'Archived ws session')");
    const { watcher, collected } = collectingWatcher(path);

    watcher.tick();

    expect(collected.workspaces.at(0)?.map((workspace) => workspace.id)).toEqual(["w1"]);
    // Hidden sessions of a live workspace still sync (the app filters them behind
    // a toggle); sessions of an archived workspace do not.
    const sessions = collected.sessions.at(0) ?? [];
    expect(sessions.map((session) => session.id).sort()).toEqual(["s1", "s2"]);
    expect(sessions.find((session) => session.id === "s2")?.isHidden).toBe(true);
    expect(sessions.find((session) => session.id === "s1")?.isHidden).toBe(false);
  });

  test("pinned workspace carries its pinnedAt timestamp", () => {
    const { path, writer } = createFixtureDb();
    writer.run("UPDATE workspaces SET pinned_at = '2026-07-04T10:00:00.000Z' WHERE id = 'w1'");
    const { watcher, collected } = collectingWatcher(path);

    watcher.tick();

    expect(collected.workspaces.at(0)?.at(0)?.pinnedAt).toBe("2026-07-04T10:00:00.000Z");
  });

  test("unknown status values normalize to 'unknown'", () => {
    const { path, writer } = createFixtureDb();
    writer.run("UPDATE sessions SET status = 'brand_new_state' WHERE id = 's1'");
    const { watcher, collected } = collectingWatcher(path);

    watcher.tick();

    expect(collected.sessions.at(0)?.at(0)?.status).toBe("unknown");
  });
});
