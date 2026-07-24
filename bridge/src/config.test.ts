import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_DB_PATH, loadConfig } from "./config";

let cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
});

const writeConfig = (content: string): string => {
  const dir = mkdtempSync(join(tmpdir(), "baton-config-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "config.json");
  writeFileSync(path, content);
  return path;
};

describe("loadConfig", () => {
  test("fills defaults for optional fields", () => {
    const path = writeConfig(
      JSON.stringify({
        workerUrl: "https://baton.example.workers.dev",
        bridgeSecret: "bridge-secret",
        appSecret: "app-secret",
      }),
    );
    const config = loadConfig(path);
    expect(config).toEqual({
      workerUrl: "https://baton.example.workers.dev",
      bridgeSecret: "bridge-secret",
      appSecret: "app-secret",
      dbPath: DEFAULT_DB_PATH,
      pollMs: 1000,
      permissionMode: "default",
    });
  });

  test("respects explicit dbPath and pollMs", () => {
    const path = writeConfig(
      JSON.stringify({
        workerUrl: "https://x.dev",
        bridgeSecret: "b",
        appSecret: "a",
        dbPath: "/tmp/other.db",
        pollMs: 2500,
      }),
    );
    const config = loadConfig(path);
    expect(config.dbPath).toBe("/tmp/other.db");
    expect(config.pollMs).toBe(2500);
  });

  test("throws a clear error when required fields are missing", () => {
    const path = writeConfig(JSON.stringify({ workerUrl: "https://x.dev" }));
    expect(() => loadConfig(path)).toThrow(/bridgeSecret/);
  });

  test("throws a clear error when the file does not exist", () => {
    expect(() => loadConfig("/nonexistent/baton/config.json")).toThrow(/config/i);
  });
});
