import { Hono } from "hono";

import { isTokenInvalid, sendPush } from "../lib/apns.ts";
import { pushForEvent } from "../lib/push-copy.ts";
import type {
  Bindings,
  BridgeEvent,
  ChatMessage,
  CommandResult,
  LiveIds,
  SessionSummary,
  WorkspaceSummary,
} from "../types.ts";

export const bridgeRoutes = new Hono<{ Bindings: Bindings }>();

bridgeRoutes.put("/state", async (c) => {
  const { workspaces, sessions, live } = await c.req.json<{
    workspaces: WorkspaceSummary[];
    sessions: SessionSummary[];
    live?: LiveIds | null;
  }>();

  const statements = [
    ...workspaces.map((workspace) =>
      c.env.DB.prepare(
        `INSERT INTO workspaces (id, name, repo_name, branch, state, pinned_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, repo_name = excluded.repo_name,
           branch = excluded.branch, state = excluded.state, pinned_at = excluded.pinned_at,
           updated_at = excluded.updated_at`,
      ).bind(
        workspace.id,
        workspace.name,
        workspace.repoName,
        workspace.branch,
        workspace.state,
        workspace.pinnedAt,
        workspace.updatedAt,
      ),
    ),
    ...sessions.map((session) =>
      c.env.DB.prepare(
        `INSERT INTO sessions (id, workspace_id, title, status, model, agent_type, is_hidden, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET workspace_id = excluded.workspace_id, title = excluded.title,
           status = excluded.status, model = excluded.model, agent_type = excluded.agent_type,
           is_hidden = excluded.is_hidden, updated_at = excluded.updated_at`,
      ).bind(
        session.id,
        session.workspaceId,
        session.title,
        session.status,
        session.model,
        session.agentType,
        session.isHidden ? 1 : 0,
        session.updatedAt,
      ),
    ),
  ];

  // Archiving a workspace makes it vanish from the bridge's query rather than
  // change, so without pruning the mirror keeps archived workspaces (and their
  // pins and sessions) forever. An empty list is ignored — never wipe on a
  // payload that claims nothing is live.
  if (live !== undefined && live !== null && live.workspaceIds.length > 0) {
    statements.push(
      c.env.DB.prepare(
        "DELETE FROM workspaces WHERE id NOT IN (SELECT value FROM json_each(?))",
      ).bind(JSON.stringify(live.workspaceIds)),
      c.env.DB.prepare(
        "DELETE FROM sessions WHERE id NOT IN (SELECT value FROM json_each(?))",
      ).bind(JSON.stringify(live.sessionIds)),
    );
  }

  if (statements.length > 0) await c.env.DB.batch(statements);

  return c.json({ ok: true });
});

bridgeRoutes.post("/messages", async (c) => {
  const { messages } = await c.req.json<{ messages: ChatMessage[] }>();

  const statements = messages.map((message) =>
    c.env.DB.prepare(
      `INSERT INTO messages (id, session_id, role, text, sent_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
    ).bind(message.id, message.sessionId, message.role, message.text, message.sentAt),
  );
  if (statements.length > 0) await c.env.DB.batch(statements);

  return c.json({ ok: true });
});

bridgeRoutes.post("/events", async (c) => {
  const { events } = await c.req.json<{ events: BridgeEvent[] }>();

  const pushes = events
    .map(pushForEvent)
    .filter((push): push is NonNullable<typeof push> => push !== null);
  if (pushes.length === 0) return c.json({ ok: true, sent: 0 });

  const devices = await c.env.DB.prepare("SELECT apns_token FROM devices").all<{
    apns_token: string;
  }>();

  let sent = 0;
  for (const push of pushes) {
    for (const device of devices.results) {
      const result = await sendPush({
        env: c.env,
        deviceToken: device.apns_token,
        payload: {
          aps: { alert: { title: push.title, body: push.body }, sound: "default" },
          sessionId: push.sessionId,
        },
      });
      if (result.success) {
        sent += 1;
      } else if (isTokenInvalid(result.reason)) {
        await c.env.DB.prepare("DELETE FROM devices WHERE apns_token = ?")
          .bind(device.apns_token)
          .run();
      }
    }
  }

  return c.json({ ok: true, sent });
});

// A bridge marks commands 'delivered' when it fetches them; if it then dies we
// cannot tell whether the command already ran (result POST lost) or never ran.
// Under bypassPermissions re-running would repeat edits/shell commands, so the
// bridge calls this on startup to FAIL stranded commands rather than re-queue
// them. The user sees the failure on the phone and resends if they still want it.
bridgeRoutes.post("/recover", async (c) => {
  const result = await c.env.DB.prepare(
    `UPDATE commands SET status = 'failed', error = 'interrupted — resend if needed',
       updated_at = ? WHERE status = 'delivered'`,
  )
    .bind(Date.now())
    .run();
  return c.json({ recovered: result.meta.changes });
});

bridgeRoutes.get("/commands", async (c) => {
  const now = Date.now();
  const pending = await c.env.DB.prepare(
    "SELECT id, session_id, text FROM commands WHERE status = 'pending' ORDER BY created_at",
  ).all<{ id: string; session_id: string; text: string }>();

  if (pending.results.length > 0) {
    const statements = pending.results.map((command) =>
      c.env.DB.prepare("UPDATE commands SET status = 'delivered', updated_at = ? WHERE id = ?").bind(
        now,
        command.id,
      ),
    );
    await c.env.DB.batch(statements);
  }

  const commands = pending.results.map((command) => ({
    id: command.id,
    sessionId: command.session_id,
    text: command.text,
  }));
  return c.json({ commands });
});

bridgeRoutes.post("/commands/:id/result", async (c) => {
  const id = c.req.param("id");
  const result = await c.req.json<CommandResult>();

  const updated = await c.env.DB.prepare(
    "UPDATE commands SET status = ?, error = ?, updated_at = ? WHERE id = ?",
  )
    .bind(result.ok ? "done" : "failed", result.error ?? null, Date.now(), id)
    .run();

  if (updated.meta.changes === 0) return c.json({ error: "not_found" }, 404);
  return c.json({ ok: true });
});
