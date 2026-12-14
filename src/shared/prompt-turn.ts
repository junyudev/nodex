import {
  MESSAGE_TURNS_READ_LIMIT,
  type AgentRuntimeOperations,
  type AgentTurnItem,
} from "@nodex/agent-runtime/contracts";

export type PromptTurnPhase =
  | "queued"
  | "working"
  | "waiting"
  | "done"
  | "failed"
  | "interrupted"
  | "unknown";

export interface PromptTurn {
  readonly phase: PromptTurnPhase;
  readonly runId: string | null;
  /**
   * The final assistant answer of this Run's current attempt once it is done; never a streaming
   * preview. Its text is read on demand, see {@link promptReplyText}.
   */
  readonly replyItemId: string | null;
}

export interface PromptTurnTarget {
  readonly sessionId: string;
  readonly messageId: string;
}

export const UNKNOWN_PROMPT_TURN: PromptTurn = { phase: "unknown", runId: null, replyItemId: null };

/** Prompts one read may address, across any number of chats. */
export const PROMPT_TURN_READ_LIMIT = MESSAGE_TURNS_READ_LIMIT;

export interface PromptTurnRequest extends PromptTurnTarget {
  /** Also read the reply's text when the Turn is done. */
  readonly reply?: boolean;
}

export interface PromptTurnsInput {
  readonly targets: readonly PromptTurnRequest[];
  /**
   * Start execution when it is stopped. Status a person merely glances at leaves it stopped; a
   * reply they open may start it.
   */
  readonly start?: boolean;
}

export interface PromptTurnEntry extends PromptTurn, PromptTurnTarget {
  /**
   * The reply's text, present when it was asked for and the done Turn has an answer item; null
   * when that item holds no final answer.
   */
  readonly reply?: string | null;
}

/**
 * Null when execution is stopped and the read did not start it. Otherwise one entry for each
 * target that could be read now; an absent target failed transiently and may be read again.
 */
export type PromptTurnsOutput = readonly PromptTurnEntry[] | null;

type MessageTurnOutcome =
  AgentRuntimeOperations["thread.message-turns"]["output"][number]["outcome"];

/** A delivered message follows its receiving Run, independently of newer work in the chat. */
export function projectPromptTurn(outcome: MessageTurnOutcome): PromptTurn {
  if (!outcome) return UNKNOWN_PROMPT_TURN;
  const phase = promptTurnPhase(outcome.status);
  return {
    phase,
    runId: outcome.runId,
    replyItemId: phase === "done" ? outcome.finalAssistantItemId : null,
  };
}

/** The reply a done Turn's answer item carries: complete, final and never commentary. */
export function promptReplyText(item: AgentTurnItem | null): string | null {
  return item?.type === "assistant_message" &&
    !item.streaming &&
    item.status === "completed" &&
    item.responseKind !== "commentary"
    ? item.text
    : null;
}

function promptTurnPhase(status: NonNullable<MessageTurnOutcome>["status"]): PromptTurnPhase {
  switch (status) {
    case "queued":
      return "queued";
    case "preparing":
    case "starting":
    case "running":
      return "working";
    case "waiting":
      return "waiting";
    case "completed":
      return "done";
    case "failed":
      return "failed";
    case "cancelled":
    case "interrupted":
      return "interrupted";
    case "rolled_back":
      return "unknown";
  }
}
