import type { BridgeConfig } from "./config";
import type {
  ChatMessage,
  Command,
  CommandResult,
  SessionSummary,
  StatusTransition,
  WorkspaceSummary,
} from "./types";
import type { LiveIds } from "./watcher";

const MAX_ATTEMPTS = 3;

export type WorkerClient = ReturnType<typeof createWorkerClient>;

export const createWorkerClient = ({
  config,
  fetchFn = fetch,
  retryDelayMs = 1000,
}: {
  config: BridgeConfig;
  fetchFn?: typeof fetch;
  retryDelayMs?: number;
}) => {
  const request = async ({
    method,
    path,
    body,
  }: {
    method: "GET" | "PUT" | "POST";
    path: string;
    body?: unknown;
  }): Promise<unknown> => {
    let lastError: Error = new Error("unreachable");
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const response = await fetchFn(`${config.workerUrl}${path}`, {
          method,
          headers: {
            authorization: `Bearer ${config.bridgeSecret}`,
            "content-type": "application/json",
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        if (response.ok) return await response.json();
        lastError = new Error(`Worker responded ${response.status} for ${method} ${path}`);
        if (response.status < 500) throw lastError;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (lastError.message.includes("responded 4")) throw lastError;
      }
      if (attempt < MAX_ATTEMPTS && retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attempt));
      }
    }
    throw lastError;
  };

  return {
    putState: (state: {
      workspaces: WorkspaceSummary[];
      sessions: SessionSummary[];
      live: LiveIds | null;
    }) => request({ method: "PUT", path: "/api/bridge/state", body: state }),

    postMessages: (payload: { messages: ChatMessage[] }) =>
      request({ method: "POST", path: "/api/bridge/messages", body: payload }),

    postEvents: (payload: { events: StatusTransition[] }) =>
      request({
        method: "POST",
        path: "/api/bridge/events",
        body: { events: payload.events.map((event) => ({ type: "session_status", ...event })) },
      }),

    getCommands: async (): Promise<Command[]> => {
      const result = (await request({ method: "GET", path: "/api/bridge/commands" })) as {
        commands: Command[];
      };
      return result.commands;
    },

    postCommandResult: ({ id, result }: { id: string; result: CommandResult }) =>
      request({ method: "POST", path: `/api/bridge/commands/${id}/result`, body: result }),

    recoverStranded: () => request({ method: "POST", path: "/api/bridge/recover" }),
  };
};
