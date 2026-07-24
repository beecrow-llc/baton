import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_DB_PATH = join(
  homedir(),
  "Library/Application Support/com.conductor.app/conductor.db",
);

export const DEFAULT_CONFIG_PATH = join(homedir(), ".baton/config.json");

const PERMISSION_MODES: ReadonlySet<string> = new Set([
  "default",
  "acceptEdits",
  "bypassPermissions",
  "plan",
]);

export type BridgeConfig = {
  workerUrl: string;
  bridgeSecret: string;
  appSecret: string;
  dbPath: string;
  pollMs: number;
  // Passed to `claude --resume --permission-mode`. Headless replies can't answer
  // interactive approval prompts, so "default" leaves the agent unable to edit or
  // run bash. Set "bypassPermissions" to let phone replies do real work — this
  // runs arbitrary edits/bash for anyone holding the app secret, so opt in only
  // on a personal, single-user setup.
  permissionMode: string;
};

export const loadConfig = (path: string = DEFAULT_CONFIG_PATH): BridgeConfig => {
  if (!existsSync(path)) {
    throw new Error(`Baton config not found at ${path}. Run \`baton-bridge pair\` to create it.`);
  }
  const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<BridgeConfig>;
  const missing = (["workerUrl", "bridgeSecret", "appSecret"] as const).filter(
    (key) => typeof raw[key] !== "string" || raw[key] === "",
  );
  if (missing.length > 0) {
    throw new Error(`Baton config at ${path} is missing required fields: ${missing.join(", ")}`);
  }
  const mode = raw.permissionMode ?? "default";
  return {
    workerUrl: raw.workerUrl as string,
    bridgeSecret: raw.bridgeSecret as string,
    appSecret: raw.appSecret as string,
    dbPath: raw.dbPath ?? DEFAULT_DB_PATH,
    pollMs: raw.pollMs ?? 1000,
    permissionMode: PERMISSION_MODES.has(mode) ? mode : "default",
  };
};
