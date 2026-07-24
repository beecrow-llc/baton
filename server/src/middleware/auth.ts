import type { Context, Next } from "hono";

const sha256Hex = async (value: string): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

// Comparing digests instead of raw secrets keeps the comparison length-independent
// of the attacker-controlled input, which is enough to defeat timing probes here.
const secretsMatch = async (provided: string, expected: string): Promise<boolean> =>
  (await sha256Hex(provided)) === (await sha256Hex(expected));

export const bearerAuth =
  (secret: string) =>
  async (c: Context, next: Next): Promise<Response | void> => {
    const header = c.req.header("authorization") ?? "";
    const [scheme, token] = header.split(" ", 2);
    if (secret === "" || scheme !== "Bearer" || token === undefined || token === "") {
      return c.json({ error: "unauthorized" }, 401);
    }
    if (!(await secretsMatch(token, secret))) {
      return c.json({ error: "unauthorized" }, 401);
    }
    await next();
  };
