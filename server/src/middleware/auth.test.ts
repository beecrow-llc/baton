import { Hono } from "hono";
import { describe, expect, test } from "vitest";

import { bearerAuth } from "./auth.ts";

const app = new Hono<{ Bindings: { SECRET: string } }>();
app.use("/protected/*", (c, next) => bearerAuth(c.env.SECRET)(c, next));
app.get("/protected/data", (c) => c.json({ ok: true }));

const request = async (authorization?: string): Promise<Response> =>
  app.request(
    "/protected/data",
    { headers: authorization === undefined ? {} : { authorization } },
    { SECRET: "correct-secret" },
  );

describe("bearerAuth", () => {
  test("accepts the correct bearer token", async () => {
    const response = await request("Bearer correct-secret");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  test("rejects a wrong token", async () => {
    const response = await request("Bearer wrong-secret");
    expect(response.status).toBe(401);
  });

  test("rejects a missing header", async () => {
    const response = await request();
    expect(response.status).toBe(401);
  });

  test("rejects a non-bearer scheme", async () => {
    const response = await request("Basic correct-secret");
    expect(response.status).toBe(401);
  });

  test("rejects when the secret is not configured", async () => {
    const response = await app.request(
      "/protected/data",
      { headers: { authorization: "Bearer " } },
      { SECRET: "" },
    );
    expect(response.status).toBe(401);
  });
});
