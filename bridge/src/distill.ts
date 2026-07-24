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

const VOICE_INPUT_RE = /<\/?UserVoiceInput>/g;

// Marker the iOS app looks for to render an AskUserQuestion as tappable options
// instead of dropping the tool_use. The brackets make it distinctive enough not
// to collide with real LLM text; the JSON payload ({ questions: [...] }) follows.
export const QUESTION_PREFIX = "⟦baton:question⟧";

// Same idea for a plan (ExitPlanMode): the app renders the plan + the permissions
// the agent is requesting as an "action needed" card. Approval itself stays on the
// Mac — Conductor owns the live agent process blocked on the plan prompt.
export const PLAN_PREFIX = "⟦baton:plan⟧";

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
    const question = (blocks as ToolUseBlock[]).find(
      (block) => block.type === "tool_use" && block.name === "AskUserQuestion",
    );
    if (question && Array.isArray(question.input?.questions)) {
      const payload = JSON.stringify({ questions: question.input.questions });
      return message({ row, role: "assistant", text: QUESTION_PREFIX + payload });
    }

    // A plan (ExitPlanMode) lives entirely in input.plan, not a text block — so
    // without this the whole row distills to null and the chat looks empty while
    // the agent waits for approval. Forward it as a structured payload the app
    // renders as an action card (plan + requested permissions).
    const plan = (blocks as ToolUseBlock[]).find(
      (block) => block.type === "tool_use" && block.name === "ExitPlanMode",
    );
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
