import { Hono } from "hono";

import { bearerAuth } from "./middleware/auth.ts";
import { appRoutes } from "./routes/app.ts";
import { bridgeRoutes } from "./routes/bridge.ts";
import type { Bindings } from "./types.ts";

const app = new Hono<{ Bindings: Bindings }>();

app.get("/health", (c) => c.json({ ok: true }));

app.use("/api/bridge/*", (c, next) => bearerAuth(c.env.BRIDGE_SECRET)(c, next));
app.route("/api/bridge", bridgeRoutes);

app.use("/api/app/*", (c, next) => bearerAuth(c.env.APP_SECRET)(c, next));
app.route("/api/app", appRoutes);

const scheduled: ExportedHandlerScheduledHandler<Bindings> = async (_event, env) => {
  await env.DB.prepare("DELETE FROM messages WHERE sent_at < datetime('now', '-30 days')").run();
  await env.DB.prepare(
    "DELETE FROM commands WHERE status IN ('done', 'failed') AND updated_at < ?",
  )
    .bind(Date.now() - 7 * 24 * 60 * 60 * 1000)
    .run();
};

export default {
  fetch: app.fetch,
  scheduled,
};
