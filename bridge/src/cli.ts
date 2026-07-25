import { DEFAULT_DB_PATH, loadConfig } from "./config";
import { openConductorDb } from "./conductor-db";
import { distill } from "./distill";
import { executeCommand } from "./executor";
import { DAEMON_LABEL, installDaemon, LOG_PATH } from "./launchd";
import type {
  ChatMessage,
  Command,
  SessionSummary,
  StatusTransition,
  WorkspaceSummary,
} from "./types";
import { createWatcher, type LiveIds, type WatcherEvents } from "./watcher";
import { createWorkerClient } from "./worker-client";

const BACKFILL_SESSIONS = 30;
const BACKFILL_RAW_ROWS = 300;
const MESSAGE_CHUNK = 100;
const COMMAND_POLL_MS = 2000;
const COMMAND_TTL_MS = 30 * 60 * 1000;

const usage = `baton-bridge — Conductor bridge for the Baton mobile client

Usage:
  bun run src/cli.ts run          Sync Conductor state to the Baton worker (needs ~/.baton/config.json)
  bun run src/cli.ts run --dry    Watch the local Conductor DB and print events (no worker sync)
  bun run src/cli.ts pair            Print the pairing code for the iOS app
  bun run src/cli.ts install-daemon  Install and start the launchd agent
  bun run src/cli.ts status          Show daemon status
`;

const installDaemonCommand = async (): Promise<void> => {
  loadConfig();
  const bunPath = process.execPath;
  const cliPath = Bun.fileURLToPath(import.meta.url);
  await installDaemon({ bunPath, cliPath });
  console.log(`Installed and started ${DAEMON_LABEL}`);
  console.log(`Logs: ${LOG_PATH}`);
};

const statusCommand = async (): Promise<void> => {
  const uid = process.getuid?.() ?? 501;
  const result = await Bun.$`launchctl print gui/${uid}/${DAEMON_LABEL}`.quiet().nothrow();
  if (result.exitCode !== 0) {
    console.log("daemon: not installed");
    return;
  }
  const output = result.stdout.toString();
  const state = output.match(/state = (.+)/)?.at(1) ?? "unknown";
  const pid = output.match(/pid = (\d+)/)?.at(1);
  console.log(`daemon: ${state}${pid === undefined ? "" : ` (pid ${pid})`}`);
};

const pair = (): void => {
  const config = loadConfig();
  const payload = { url: config.workerUrl, secret: config.appSecret };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64");
  console.log("Paste this pairing code into the Baton iOS app:\n");
  console.log(encoded);
};

const logEvents: WatcherEvents = {
  onWorkspaces: (workspaces) => {
    for (const workspace of workspaces) {
      console.log(`[workspace] ${workspace.repoName}/${workspace.name} (${workspace.state})`);
    }
  },
  onSessions: (sessions) => {
    for (const session of sessions) {
      console.log(`[session] ${session.title} — ${session.status} (${session.id})`);
    }
  },
  onMessages: (messages) => {
    for (const msg of messages) {
      const preview = msg.text.length > 80 ? `${msg.text.slice(0, 80)}…` : msg.text;
      console.log(`[message] ${msg.role}: ${preview}`);
    }
  },
  onTransition: (transition) => {
    console.log(
      `[transition] ${transition.workspaceName} / ${transition.sessionTitle}: ` +
        `${transition.from} → ${transition.to}`,
    );
  },
  onLive: (live) => {
    console.log(`[live] ${live.workspaceIds.length} workspaces, ${live.sessionIds.length} sessions`);
  },
};

const runDry = (): void => {
  const db = openConductorDb(DEFAULT_DB_PATH);
  const watcher = createWatcher({ db, events: logEvents });

  console.log(`Watching ${DEFAULT_DB_PATH} (dry run, Ctrl+C to stop)`);
  watcher.tick();
  const timer = setInterval(() => watcher.tick(), 1000);
  const stop = (): void => {
    clearInterval(timer);
    db.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
};

const chunked = <T>(items: T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
};

const runSync = async (): Promise<void> => {
  const config = loadConfig();
  const db = openConductorDb(config.dbPath);
  const client = createWorkerClient({ config });

  const pendingWorkspaces = new Map<string, WorkspaceSummary>();
  const pendingSessions = new Map<string, SessionSummary>();
  let pendingMessages: ChatMessage[] = [];
  let pendingTransitions: StatusTransition[] = [];
  let pendingLive: LiveIds | null = null;

  const watcher = createWatcher({
    db,
    events: {
      onWorkspaces: (workspaces) => {
        for (const workspace of workspaces) pendingWorkspaces.set(workspace.id, workspace);
      },
      onSessions: (sessions) => {
        for (const session of sessions) pendingSessions.set(session.id, session);
      },
      onMessages: (messages) => {
        pendingMessages.push(...messages);
      },
      onTransition: (transition) => {
        pendingTransitions.push(transition);
      },
      onLive: (live) => {
        pendingLive = live;
      },
    },
  });

  const flush = async (): Promise<void> => {
    if (pendingWorkspaces.size > 0 || pendingSessions.size > 0 || pendingLive !== null) {
      const workspaces = [...pendingWorkspaces.values()];
      const sessions = [...pendingSessions.values()];
      const live = pendingLive;
      pendingWorkspaces.clear();
      pendingSessions.clear();
      pendingLive = null;
      await client.putState({ workspaces, sessions, live });
      console.log(`[sync] state: ${workspaces.length} workspaces, ${sessions.length} sessions`);
    }
    if (pendingMessages.length > 0) {
      const messages = pendingMessages;
      pendingMessages = [];
      for (const chunk of chunked(messages, MESSAGE_CHUNK)) {
        await client.postMessages({ messages: chunk });
      }
      console.log(`[sync] messages: ${messages.length}`);
    }
    if (pendingTransitions.length > 0) {
      const events = pendingTransitions;
      pendingTransitions = [];
      await client.postEvents({ events });
      console.log(`[sync] events: ${events.length}`);
    }
  };

  const backfill = async (): Promise<void> => {
    const sessions = db.getSessions().slice(0, BACKFILL_SESSIONS);
    let total = 0;
    for (const session of sessions) {
      const rows = db.getRecentMessageRows({ sessionId: session.id, limit: BACKFILL_RAW_ROWS });
      const messages = rows.map(distill).filter((msg): msg is ChatMessage => msg !== null);
      for (const chunk of chunked(messages, MESSAGE_CHUNK)) {
        await client.postMessages({ messages: chunk });
      }
      total += messages.length;
    }
    console.log(`[sync] backfilled ${total} messages across ${sessions.length} sessions`);
  };

  const claudeBin = Bun.which("claude");
  if (claudeBin === null) {
    throw new Error("claude CLI not found in PATH — replies cannot run. Install Claude Code.");
  }

  let stopped = false;

  // Replies to a working session stay held here and retry each cycle, so the
  // phone can answer a busy agent and the message runs once the session idles.
  let held: { command: Command; firstSeenAt: number }[] = [];

  const commandLoop = async (): Promise<void> => {
    while (!stopped) {
      try {
        const commands = await client.getCommands();
        for (const command of commands) {
          console.log(`[command] ${command.id} → session ${command.sessionId}`);
          held.push({ command, firstSeenAt: Date.now() });
        }

        const still: typeof held = [];
        for (const item of held) {
          const result = await executeCommand({
            dbPath: config.dbPath,
            claudeBin,
            command: item.command,
            permissionMode: config.permissionMode,
          });
          if (!result.ok && result.error === "busy") {
            if (Date.now() - item.firstSeenAt >= COMMAND_TTL_MS) {
              await client.postCommandResult({
                id: item.command.id,
                result: { ok: false, error: "timeout" },
              });
              console.log(`[command] ${item.command.id} failed: timeout (busy too long)`);
            } else {
              still.push(item);
            }
            continue;
          }
          await client.postCommandResult({ id: item.command.id, result });
          console.log(`[command] ${item.command.id} ${result.ok ? "done" : `failed: ${result.error}`}`);
        }
        held = still;
      } catch (error) {
        console.error(`[command] loop failed: ${String(error)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, COMMAND_POLL_MS));
    }
  };

  console.log(`Syncing ${config.dbPath} → ${config.workerUrl}`);
  // Fail (never re-run) any command a previous bridge fetched but died before
  // finishing — re-running under bypassPermissions could repeat edits/shell.
  await client.recoverStranded().catch((error) => {
    console.error(`[startup] recover failed: ${String(error)}`);
  });
  watcher.tick();
  await flush();
  await backfill();

  const syncLoop = async (): Promise<void> => {
    while (!stopped) {
      try {
        watcher.tick();
        await flush();
      } catch (error) {
        console.error(`[sync] flush failed: ${String(error)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, config.pollMs));
    }
  };
  const stop = (): void => {
    stopped = true;
    db.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  await Promise.all([syncLoop(), commandLoop()]);
};

const command = process.argv.at(2);
const flag = process.argv.at(3);

if (command === "run" && flag === "--dry") {
  runDry();
} else if (command === "run") {
  await runSync();
} else if (command === "pair") {
  pair();
} else if (command === "install-daemon") {
  await installDaemonCommand();
} else if (command === "status") {
  await statusCommand();
} else {
  console.log(usage);
  process.exit(command === undefined ? 0 : 1);
}
