import { describe, expect, test } from "bun:test";

import type { BridgeConfig } from "./config";
import { createWorkerClient } from "./worker-client";

const config: BridgeConfig = {
  workerUrl: "https://baton.test.workers.dev",
  bridgeSecret: "bridge-secret",
  appSecret: "app-secret",
  dbPath: "/tmp/unused.db",
  pollMs: 1000,
  permissionMode: "default",
};

type RecordedRequest = { url: string; init: RequestInit };

const fakeFetch = (
  responses: (() => Response)[],
): { fetchFn: typeof fetch; requests: RecordedRequest[] } => {
  const requests: RecordedRequest[] = [];
  const fetchFn = (async (url, init) => {
    requests.push({ url: String(url), init: init ?? {} });
    const next = responses.at(requests.length - 1) ?? responses.at(-1);
    if (next === undefined) throw new Error("no response configured");
    return next();
  }) as typeof fetch;
  return { fetchFn, requests };
};

const ok = (): Response => new Response('{"ok":true}', { status: 200 });
const serverError = (): Response => new Response("boom", { status: 500 });

describe("createWorkerClient", () => {
  test("sends bearer-authenticated JSON to the worker", async () => {
    const { fetchFn, requests } = fakeFetch([ok]);
    const client = createWorkerClient({ config, fetchFn, retryDelayMs: 0 });

    await client.putState({ workspaces: [], sessions: [], live: null });

    const request = requests.at(0);
    expect(request?.url).toBe("https://baton.test.workers.dev/api/bridge/state");
    expect(request?.init.method).toBe("PUT");
    expect(new Headers(request?.init.headers).get("authorization")).toBe("Bearer bridge-secret");
  });

  test("retries a 500 and succeeds", async () => {
    const { fetchFn, requests } = fakeFetch([serverError, ok]);
    const client = createWorkerClient({ config, fetchFn, retryDelayMs: 0 });

    await client.postMessages({ messages: [] });

    expect(requests).toHaveLength(2);
  });

  test("gives up after three attempts and throws", async () => {
    const { fetchFn, requests } = fakeFetch([serverError]);
    const client = createWorkerClient({ config, fetchFn, retryDelayMs: 0 });

    const error = await client.postEvents({ events: [] }).catch((thrown: unknown) => thrown);
    expect(String(error)).toMatch(/500/);
    expect(requests).toHaveLength(3);
  });

  test("does not retry a 4xx response", async () => {
    const { fetchFn, requests } = fakeFetch([() => new Response("nope", { status: 401 })]);
    const client = createWorkerClient({ config, fetchFn, retryDelayMs: 0 });

    const error = await client
      .putState({ workspaces: [], sessions: [], live: null })
      .catch((thrown: unknown) => thrown);
    expect(String(error)).toMatch(/401/);
    expect(requests).toHaveLength(1);
  });

  test("getCommands returns parsed commands", async () => {
    const { fetchFn } = fakeFetch([
      () =>
        new Response(JSON.stringify({ commands: [{ id: "c1", sessionId: "s1", text: "go" }] }), {
          status: 200,
        }),
    ]);
    const client = createWorkerClient({ config, fetchFn, retryDelayMs: 0 });

    const commands = await client.getCommands();

    expect(commands).toEqual([{ id: "c1", sessionId: "s1", text: "go" }]);
  });
});
