import type { CodexConversationSnapshot } from "./types";

type ContextUsage = NonNullable<CodexConversationSnapshot["contextUsage"]>;

export type ContextWindowIndicatorState =
  | {
      status: "ready";
      percentFull: number;
      usedTokens: number;
      windowTokens: number;
      overhead?: ContextUsage["overhead"];
    }
  | {
      status: "usageOnly";
      percentFull: null;
      usedTokens: number;
      windowTokens: null;
      overhead?: ContextUsage["overhead"];
    }
  | { status: "unavailable"; percentFull: null; usedTokens: null; windowTokens: null };

const unavailable: ContextWindowIndicatorState = {
  status: "unavailable",
  percentFull: null,
  usedTokens: null,
  windowTokens: null,
};

const NEARLY_FULL_PERCENT = 80;

/** From here on, when the conversation will compact starts to matter. */
export const isContextNearlyFull = (state: ContextWindowIndicatorState): boolean =>
  state.status === "ready" && state.percentFull >= NEARLY_FULL_PERCENT;

export function resolveContextWindowIndicatorState(
  conversation: CodexConversationSnapshot | null,
): ContextWindowIndicatorState {
  if (conversation?.resumeState !== "resumed") return unavailable;
  // An explicit null is authoritative absence from a Harness. Only the native
  // Codex projection, which omits contextUsage, uses the Codex protocol field.
  const usage: ContextUsage | null =
    conversation.contextUsage !== undefined
      ? conversation.contextUsage
      : conversation.latestTokenUsageInfo
        ? {
            used: conversation.latestTokenUsageInfo.last.totalTokens,
            size: conversation.latestTokenUsageInfo.modelContextWindow ?? 0,
          }
        : null;
  if (!usage || !Number.isFinite(usage.used) || usage.used < 0) return unavailable;
  const usedTokens = Math.round(usage.used);
  const windowTokens = Number.isFinite(usage.size) ? Math.round(usage.size) : 0;
  const overhead = usage.overhead === undefined ? {} : { overhead: usage.overhead };
  if (windowTokens <= 0) {
    return {
      status: "usageOnly",
      percentFull: null,
      usedTokens,
      windowTokens: null,
      ...overhead,
    };
  }
  return {
    status: "ready",
    percentFull: Math.min(100, Math.max(0, Math.round((usedTokens / windowTokens) * 100))),
    usedTokens,
    windowTokens,
    ...overhead,
  };
}
