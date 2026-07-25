import type { ChatMessage, ConductorMessageRow } from "./types";

type TextBlock = { type?: unknown; text?: unknown };
type ToolUseBlock = {
  type?: unknown;
  name?: unknown;
  input?: { questions?: unknown; plan?: unknown; allowedPrompts?: unknown };
};
type Envelope = {
  type?: unknown;
  subtype?: unknown;
  content?: unknown;
  message?: { content?: unknown };
};

type RawQuestion = {
  question?: unknown;
  header?: unknown;
  multiSelect?: unknown;
  options?: unknown;
};
type QuestionOption = { label: string; description?: string };
type Question = {
  question: string;
  header?: string | undefined;
  multiSelect: boolean;
  options: QuestionOption[];
};

const VOICE_INPUT_RE = /<\/?UserVoiceInput>/g;

// Marker the iOS app looks for to render an AskUserQuestion as tappable options
// instead of dropping the tool_use. The brackets make it distinctive enough not
// to collide with real LLM text; the JSON payload ({ questions: [...] }) follows.
export const QUESTION_PREFIX = "⟦baton:question⟧";

// Same idea for a plan (ExitPlanMode): the app renders the plan + the permissions
// the agent is requesting as an "action needed" card. Approval itself stays on the
// Mac — Conductor owns the live agent process blocked on the plan prompt.
export const PLAN_PREFIX = "⟦baton:plan⟧";

// Conductor asks its questions through its own MCP server, so the block arrives as
// `mcp__conductor__AskUserQuestion` rather than the bare tool name. Match the suffix
// so both spellings (and a future namespaced ExitPlanMode) are recognised.
const isToolUse = (block: ToolUseBlock, tool: string): boolean =>
  block.type === "tool_use" &&
  typeof block.name === "string" &&
  (block.name === tool || block.name.endsWith(`__${tool}`));

const normalizeOption = (option: unknown): QuestionOption | null => {
  // Conductor's MCP schema types options as plain strings; Claude Code's native
  // tool sends { label, description }. Normalize both to the shape the app decodes.
  if (typeof option === "string") return option.trim() === "" ? null : { label: option };
  if (typeof option !== "object" || option === null) return null;
  const { label, description } = option as { label?: unknown; description?: unknown };
  if (typeof label !== "string" || label.trim() === "") return null;
  return typeof description === "string" && description !== ""
    ? { label, description }
    : { label };
};

const normalizeQuestion = (raw: unknown): Question | null => {
  if (typeof raw !== "object" || raw === null) return null;
  const { question, header, multiSelect, options } = raw as RawQuestion;
  if (typeof question !== "string" || question.trim() === "") return null;
  const normalized = (Array.isArray(options) ? options : [])
    .map(normalizeOption)
    .filter((option): option is QuestionOption => option !== null);
  if (normalized.length === 0) return null;
  return {
    question,
    // Omitted keys are dropped by JSON.stringify, and the app's field is optional.
    header: typeof header === "string" && header !== "" ? header : undefined,
    multiSelect: multiSelect === true,
    options: normalized,
  };
};

const message = ({
  row,
  role,
  text,
}: {
  row: ConductorMessageRow;
  role: ChatMessage["role"];
  text: string;
}): ChatMessage => ({
  id: row.id,
  sessionId: row.session_id,
  role,
  text,
  sentAt: row.sent_at ?? row.created_at,
});

const distillUser = (row: ConductorMessageRow): ChatMessage | null => {
  const text = row.content.replace(VOICE_INPUT_RE, "").trim();
  if (text === "") return null;
  return message({ row, role: "user", text });
};

const distillAssistant = (row: ConductorMessageRow): ChatMessage | null => {
  let envelope: Envelope;
  try {
    envelope = JSON.parse(row.content) as Envelope;
  } catch {
    return null;
  }

  if (envelope.type === "assistant") {
    const blocks = Array.isArray(envelope.message?.content) ? envelope.message.content : [];

    // A question needs the user to pick an option — forward it as a structured
    // payload the app renders as buttons, in preference to any thinking text.
    const question = (blocks as ToolUseBlock[]).find((block) =>
      isToolUse(block, "AskUserQuestion"),
    );
    const questions = (Array.isArray(question?.input?.questions) ? question.input.questions : [])
      .map(normalizeQuestion)
      .filter((entry): entry is Question => entry !== null);
    if (questions.length > 0) {
      return message({
        row,
        role: "assistant",
        text: QUESTION_PREFIX + JSON.stringify({ questions }),
      });
    }

    // A plan (ExitPlanMode) lives entirely in input.plan, not a text block — so
    // without this the whole row distills to null and the chat looks empty while
    // the agent waits for approval. Forward it as a structured payload the app
    // renders as an action card (plan + requested permissions).
    const plan = (blocks as ToolUseBlock[]).find((block) => isToolUse(block, "ExitPlanMode"));
    if (plan && typeof plan.input?.plan === "string" && plan.input.plan.trim() !== "") {
      const payload = JSON.stringify({
        plan: plan.input.plan.trim(),
        allowedPrompts: Array.isArray(plan.input.allowedPrompts) ? plan.input.allowedPrompts : [],
      });
      return message({ row, role: "assistant", text: PLAN_PREFIX + payload });
    }

    const text = blocks
      .filter((block: TextBlock) => block.type === "text" && typeof block.text === "string")
      .map((block: TextBlock) => (block.text as string).trim())
      .filter((part: string) => part !== "")
      .join("\n\n");
    if (text === "") return null;
    return message({ row, role: "assistant", text });
  }

  if (envelope.type === "error" && typeof envelope.content === "string") {
    return message({ row, role: "system", text: envelope.content });
  }

  if (envelope.type === "result" && envelope.subtype !== "success") {
    return message({ row, role: "system", text: "Error during execution" });
  }

  return null;
};

export const distill = (row: ConductorMessageRow): ChatMessage | null => {
  if (row.role === "user") return distillUser(row);
  if (row.role === "assistant") return distillAssistant(row);
  return null;
};
