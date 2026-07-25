import { describe, expect, test } from "vitest";

import { bridgeRoutes } from "./bridge.ts";

type Recorded = { sql: string; params: unknown[] };

const fakeDb = (recorded: Recorded[]) => ({
  prepare: (sql: string) => ({
    bind: (...params: unknown[]) => {
      const statement = { sql, params };
      recorded.push(statement);
      return statement;
    },
  }),
  batch: async () => [],
});

const putState = async (body: unknown): Promise<{ response: Response; recorded: Recorded[] }> => {
  const recorded: Recorded[] = [];
  const response = await bridgeRoutes.request(
    "/state",
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
    { DB: fakeDb(recorded) },
  );
  return { response, recorded };
};

const workspace = {
  id: "w1",
  name: "feature-x",
  repoName: "jamg",
  branch: "feature-x",
  state: "ready",
  pinnedAt: "2026-07-04T10:00:00.000Z",
  updatedAt: "2026-07-04T10:00:00.000Z",
};

const session = {
  id: "s1",
  workspaceId: "w1",
  title: "Fix bug",
  status: "idle",
  model: null,
  agentType: null,
  isHidden: false,
  updatedAt: "2026-07-04T10:00:00.000Z",
};

const deletes = (recorded: Recorded[]): Recorded[] =>
  recorded.filter((statement) => statement.sql.startsWith("DELETE"));

describe("PUT /state pruning", () => {
  test("deletes workspaces and sessions the bridge no longer lists", async () => {
    const { response, recorded } = await putState({
      workspaces: [workspace],
      sessions: [session],
      live: { workspaceIds: ["w1"], sessionIds: ["s1"] },
    });

    expect(response.status).toBe(200);
    expect(deletes(recorded)).toEqual([
      { sql: expect.stringContaining("DELETE FROM workspaces"), params: ['["w1"]'] },
      { sql: expect.stringContaining("DELETE FROM sessions"), params: ['["s1"]'] },
    ]);
  });

  test("keeps everything when the bridge sends no live set", async () => {
    const { recorded } = await putState({ workspaces: [workspace], sessions: [session] });

    expect(deletes(recorded)).toEqual([]);
  });

  // A payload claiming nothing is live means the bridge is confused, not that the
  // user archived every workspace — wiping the mirror would blank the phone.
  test("ignores an empty live set", async () => {
    const { recorded } = await putState({
      workspaces: [],
      sessions: [],
      live: { workspaceIds: [], sessionIds: [] },
    });

    expect(deletes(recorded)).toEqual([]);
  });
});
