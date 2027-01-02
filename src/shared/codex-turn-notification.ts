import type { CodexConversationSnapshot } from "./types";

import type {
  CodexHeartbeatAssistantMessage,
  CodexHeartbeatDecision,
} from "./automation-heartbeat";
export { parseCodexHeartbeatAssistantMessage } from "./automation-heartbeat";
export type {
  CodexHeartbeatAssistantMessage,
  CodexHeartbeatDecision,
} from "./automation-heartbeat";

export interface CodexTurnCompleteNotificationEnvelope {
  conversationId: string;
  turnId: string;
  status: "completed" | "failed" | "interrupted";
  lastAgentMessage: string | null;
  heartbeatAssistantMessage: CodexHeartbeatAssistantMessage | null;
  automationNotificationDecision?: CodexHeartbeatDecision | null;
  hasPendingContinuation: boolean;
}

export function normalizeDesktopNotificationText(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length > 0 ? normalized : null;
}

const LIST_ITEM = /^(?:[-*+•]\s|[(（]?(?:\d{1,2}|[a-z])(?:[.)]\s|[、）]))/iu;
/** A heading may ask what the list beneath it answers, as in "## What changed?". */
const HEADING = /^(?:#{1,6}\s|\*\*.*\*\*$)/u;
const QUESTION_END = /[?？][\s*_~"'”’」』)）\]】]*$/u;

/**
 * Whether a reply ends by asking its person something. An Agent without a question tool asks in
 * its last sentence, sometimes above the choices it lists.
 */
export function replyEndsWithQuestion(reply: string | null): boolean {
  const lines = (reply ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const last = lines.at(-1);
  if (last === undefined) return false;
  const aboveChoices = lines.findLast((line) => !LIST_ITEM.test(line));
  return (
    QUESTION_END.test(last) ||
    (aboveChoices !== undefined && !HEADING.test(aboveChoices) && QUESTION_END.test(aboveChoices))
  );
}

export function isCodexConversationDesktopNotificationEligible(
  conversation: Pick<CodexConversationSnapshot, "source"> & {
    parentThreadId?: string | null;
  },
): boolean {
  const directParentThreadId = conversation.parentThreadId?.trim() ?? "";
  if (directParentThreadId.length > 0) return false;
  return (conversation.source?.parentThreadId?.trim() ?? "").length === 0;
}

export interface CodexPendingContinuationFacts {
  terminalStatus: CodexTurnCompleteNotificationEnvelope["status"];
  queuedResourceLoading: boolean;
  queuedHeadPausedReason: string | null | undefined;
  threadGoalStatus: NonNullable<CodexConversationSnapshot["threadGoal"]>["status"] | null;
  latestMergedTurnStatus: "inProgress" | "completed" | "failed" | "interrupted" | null;
  hasRunningCollabAgent: boolean;
  hasActiveDescendant: boolean;
}

export function hasCodexPendingContinuation(facts: CodexPendingContinuationFacts): boolean {
  const queuedHeadWillContinue =
    facts.terminalStatus !== "interrupted" &&
    (facts.queuedResourceLoading || facts.queuedHeadPausedReason === null);
  if (queuedHeadWillContinue) return true;
  if (facts.terminalStatus === "completed" && facts.threadGoalStatus === "active") return true;
  if (facts.latestMergedTurnStatus === "inProgress") return true;
  if (facts.hasRunningCollabAgent) return true;
  return facts.hasActiveDescendant;
}
