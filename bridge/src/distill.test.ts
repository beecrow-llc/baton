import { describe, expect, test } from "bun:test";

import { distill, PLAN_PREFIX, QUESTION_PREFIX } from "./distill";
import type { ConductorMessageRow } from "./types";

const row = (partial: Partial<ConductorMessageRow>): ConductorMessageRow => ({
  id: "m1",
  session_id: "s1",
  role: "assistant",
  content: "",
  sent_at: "2026-07-03 10:00:00",
  created_at: "2026-07-03 10:00:01",
  ...partial,
});

const assistantEnvelope = (blocks: unknown[]): string =>
  JSON.stringify({
    type: "assistant",
    message: { role: "assistant", model: "claude-fable-5", content: blocks },
    session_id: "abc",
  });

describe("distill AskUserQuestion", () => {
  const questionBlock = {
    type: "tool_use",
    id: "toolu_1",
    name: "AskUserQuestion",
    input: {
      questions: [
        {
          question: "Which approach?",
          header: "Design",
          multiSelect: false,
          options: [
            { label: "Option A", description: "does A" },
            { label: "Option B", description: "does B" },
          ],
        },
      ],
    },
  };

  test("emits a prefixed question payload", () => {
    const result = distill(row({ content: assistantEnvelope([questionBlock]) }));
    expect(result?.role).toBe("assistant");
    expect(result?.text.startsWith(QUESTION_PREFIX)).toBe(true);
    const payload = JSON.parse(result!.text.slice(QUESTION_PREFIX.length)) as {
      questions: { question: string; options: { label: string }[] }[];
    };
    expect(payload.questions[0]?.question).toBe("Which approach?");
    expect(payload.questions[0]?.options.map((o) => o.label)).toEqual(["Option A", "Option B"]);
  });

  test("question takes priority over accompanying text", () => {
    const result = distill(
      row({ content: assistantEnvelope([{ type: "text", text: "thinking" }, questionBlock]) }),
    );
    expect(result?.text.startsWith(QUESTION_PREFIX)).toBe(true);
  });

  // Conductor asks through its own MCP server, so the tool arrives namespaced and
  // its options are plain strings with no header — the shape the app actually meets.
  const conductorQuestionBlock = (questions: unknown[]) => ({
    type: "tool_use",
    id: "toolu_3",
    name: "mcp__conductor__AskUserQuestion",
    input: { questions },
  });

  test("normalizes the Conductor MCP shape (namespaced tool, string options)", () => {
    const content = assistantEnvelope([
      conductorQuestionBlock([
        {
          question: "Confirm the platform for the pack.",
          options: ["multi (domain + api + web + widget)", "api only"],
        },
      ]),
    ]);
    const result = distill(row({ content }));
    expect(result?.text.startsWith(QUESTION_PREFIX)).toBe(true);
    const payload = JSON.parse(result!.text.slice(QUESTION_PREFIX.length)) as unknown;
    expect(payload).toEqual({
      questions: [
        {
          question: "Confirm the platform for the pack.",
          multiSelect: false,
          options: [{ label: "multi (domain + api + web + widget)" }, { label: "api only" }],
        },
      ],
    });
  });

  test("keeps multiSelect and object options with descriptions", () => {
    const content = assistantEnvelope([
      conductorQuestionBlock([
        { question: "Which areas?", multiSelect: true, options: ["Evaluation", "Lifecycle"] },
        {
          question: "Deploy now?",
          header: "Deploy",
          options: [{ label: "Yes", description: "ships to prod" }],
        },
      ]),
    ]);
    const payload = JSON.parse(distill(row({ content }))!.text.slice(QUESTION_PREFIX.length)) as {
      questions: { header?: string; multiSelect: boolean; options: unknown[] }[];
    };
    expect(payload.questions[0]?.multiSelect).toBe(true);
    expect(payload.questions[0]?.header).toBeUndefined();
    expect(payload.questions[1]?.header).toBe("Deploy");
    expect(payload.questions[1]?.options).toEqual([{ label: "Yes", description: "ships to prod" }]);
  });

  test("falls back to text when every question is unusable", () => {
    const content = assistantEnvelope([
      conductorQuestionBlock([{ question: "Which one?", options: [] }]),
      { type: "text", text: "Done." },
    ]);
    expect(distill(row({ content }))?.text).toBe("Done.");
  });
});

describe("distill ExitPlanMode", () => {
  const planBlock = {
    type: "tool_use",
    id: "toolu_2",
    name: "ExitPlanMode",
    input: {
      plan: "# Plan\n\nDo the thing, then the other thing.",
      allowedPrompts: [{ tool: "Bash", prompt: "run the migration" }],
    },
  };

  test("emits a prefixed plan payload (was an empty screen)", () => {
    const result = distill(row({ content: assistantEnvelope([planBlock]) }));
    expect(result?.role).toBe("assistant");
    expect(result?.text.startsWith(PLAN_PREFIX)).toBe(true);
    const payload = JSON.parse(result!.text.slice(PLAN_PREFIX.length)) as {
      plan: string;
      allowedPrompts: { tool: string; prompt: string }[];
    };
    expect(payload.plan).toContain("Do the thing, then the other thing.");
    expect(payload.allowedPrompts[0]?.prompt).toBe("run the migration");
  });

  test("plan renders even with no text blocks alongside it", () => {
    const result = distill(
      row({ content: assistantEnvelope([{ type: "thinking", thinking: "hmm" }, planBlock]) }),
    );
    expect(result?.text.startsWith(PLAN_PREFIX)).toBe(true);
  });
});

describe("distill user rows", () => {
  test("plain text becomes a user message", () => {
    const result = distill(row({ role: "user", content: "Fix the login bug" }));
    expect(result).toEqual({
      id: "m1",
      sessionId: "s1",
      role: "user",
      text: "Fix the login bug",
      sentAt: "2026-07-03 10:00:00",
    });
  });

  test("unwraps <UserVoiceInput> wrapper", () => {
    const result = distill(
      row({ role: "user", content: "<UserVoiceInput>Зроби рефактор</UserVoiceInput>" }),
    );
    expect(result?.text).toBe("Зроби рефактор");
  });

  test("empty text yields null", () => {
    expect(distill(row({ role: "user", content: "   " }))).toBeNull();
  });

  test("falls back to created_at when sent_at is null", () => {
    const result = distill(row({ role: "user", content: "hello", sent_at: null }));
    expect(result?.sentAt).toBe("2026-07-03 10:00:01");
  });
});

describe("distill assistant rows", () => {
  test("joins text blocks from assistant envelope", () => {
    const content = assistantEnvelope([
      { type: "text", text: "First paragraph." },
      { type: "text", text: "Second paragraph." },
    ]);
    const result = distill(row({ content }));
    expect(result).toEqual({
      id: "m1",
      sessionId: "s1",
      role: "assistant",
      text: "First paragraph.\n\nSecond paragraph.",
      sentAt: "2026-07-03 10:00:00",
    });
  });

  test("skips thinking and tool_use blocks but keeps text", () => {
    const content = assistantEnvelope([
      { type: "thinking", thinking: "hmm" },
      { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } },
      { type: "text", text: "Done." },
    ]);
    expect(distill(row({ content }))?.text).toBe("Done.");
  });

  test("pure tool_use envelope yields null", () => {
    const content = assistantEnvelope([
      { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } },
    ]);
    expect(distill(row({ content }))).toBeNull();
  });

  test("system events yield null", () => {
    const content = JSON.stringify({
      type: "system",
      subtype: "thinking_tokens",
      estimated_tokens: 55,
    });
    expect(distill(row({ content }))).toBeNull();
  });

  test("successful result yields null (text already mirrored)", () => {
    const content = JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "PR готовий.",
    });
    expect(distill(row({ content }))).toBeNull();
  });

  test("result with error subtype becomes a system message", () => {
    const content = JSON.stringify({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
    });
    const result = distill(row({ content }));
    expect(result?.role).toBe("system");
    expect(result?.text).toBe("Error during execution");
  });

  test("error envelope becomes a system message", () => {
    const content = JSON.stringify({ type: "error", content: "aborted by user" });
    const result = distill(row({ content }));
    expect(result).toEqual({
      id: "m1",
      sessionId: "s1",
      role: "system",
      text: "aborted by user",
      sentAt: "2026-07-03 10:00:00",
    });
  });

  test("malformed JSON yields null instead of throwing", () => {
    expect(distill(row({ content: "{not json" }))).toBeNull();
  });

  test("unknown envelope types yield null", () => {
    const content = JSON.stringify({ type: "mystery_future_event", data: 1 });
    expect(distill(row({ content }))).toBeNull();
  });
});

describe("distill other roles", () => {
  test("unexpected role yields null", () => {
    expect(distill(row({ role: "tool", content: "x" }))).toBeNull();
  });
});
