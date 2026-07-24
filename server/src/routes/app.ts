import { Hono } from "hono";

import type { Bindings } from "../types.ts";

export const appRoutes = new Hono<{ Bindings: Bindings }>();

appRoutes.get("/overview", async (c) => {
  const [workspaces, sessions] = await Promise.all([
    c.env.DB.prepare(
      `SELECT id, name, repo_name AS repoName, branch, state, pinned_at AS pinnedAt,
              updated_at AS updatedAt
       FROM workspaces WHERE state != 'archived' ORDER BY updated_at DESC`,
    ).all(),
    c.env.DB.prepare(
      `SELECT id, workspace_id AS workspaceId, title, status, model, agent_type AS agentType,
              is_hidden AS isHidden, updated_at AS updatedAt
       FROM sessions ORDER BY updated_at DESC`,
    ).all(),
  ]);

  // D1 stores is_hidden as 0/1; the app decodes a JSON boolean.
  const sessionsOut = sessions.results.map((session) => ({
    ...session,
    isHidden: Boolean(session["isHidden"]),
  }));

  return c.json({ workspaces: workspaces.results, sessions: sessionsOut });
});

appRoutes.get("/sessions/:id/messages", async (c) => {
  const sessionId = c.req.param("id");
  const limit = Math.min(Number(c.req.query("limit") ?? "50"), 200);
  const before = c.req.query("before");

  const query =
    before === undefined
      ? c.env.DB.prepare(
          `SELECT id, session_id AS sessionId, role, text, sent_at AS sentAt
           FROM messages WHERE session_id = ? ORDER BY sent_at DESC LIMIT ?`,
        ).bind(sessionId, limit)
      : c.env.DB.prepare(
          `SELECT id, session_id AS sessionId, role, text, sent_at AS sentAt
           FROM messages WHERE session_id = ? AND sent_at < ? ORDER BY sent_at DESC LIMIT ?`,
        ).bind(sessionId, before, limit);

  const messages = await query.all();
  return c.json({ messages: messages.results.reverse() });
});

appRoutes.post("/sessions/:id/reply", async (c) => {
  const sessionId = c.req.param("id");
  const { text } = await c.req.json<{ text: string }>();
  if (typeof text !== "string" || text.trim() === "" || text.length > 32_768) {
    return c.json({ error: "text_required" }, 400);
  }

  const commandId = crypto.randomUUID();
  const now = Date.now();
  await c.env.DB.prepare(
    "INSERT INTO commands (id, session_id, text, status, created_at, updated_at) VALUES (?, ?, ?, 'pending', ?, ?)",
  )
    .bind(commandId, sessionId, text.trim(), now, now)
    .run();

  return c.json({ commandId });
});

appRoutes.get("/commands/:id", async (c) => {
  const command = await c.env.DB.prepare("SELECT status, error FROM commands WHERE id = ?")
    .bind(c.req.param("id"))
    .first<{ status: string; error: string | null }>();

  if (command === null) return c.json({ error: "not_found" }, 404);
  return c.json(command);
});

appRoutes.put("/device", async (c) => {
  const { token } = await c.req.json<{ token: string }>();
  if (typeof token !== "string" || token === "") {
    return c.json({ error: "token_required" }, 400);
  }

  const now = Date.now();
  await c.env.DB.prepare(
    `INSERT INTO devices (id, apns_token, created_at, last_seen_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(apns_token) DO UPDATE SET last_seen_at = excluded.last_seen_at`,
  )
    .bind(crypto.randomUUID(), token, now, now)
    .run();

  return c.json({ ok: true });
});
