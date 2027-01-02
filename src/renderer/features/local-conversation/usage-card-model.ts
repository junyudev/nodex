import type { AgentUsageTime, AgentUsageTotals } from "../../../shared/agent-usage";
import type { ContextWindowIndicatorState } from "../../lib/context-window";

export type ContextPart = "systemPrompt" | "tools" | "instructions" | "skills" | "conversation";
export type TimePart = "model" | "tools" | "subagents" | "waiting" | "other" | "unmeasured";

export interface UsagePart<Kind> {
  readonly kind: Kind;
  readonly value: number;
}

/**
 * What fills the context, adding up to all of it, or null where the Agent does not tell. The fixed
 * parts are Claude's estimates while the total is measured, so the conversation is what remains.
 */
export function contextParts(
  state: ContextWindowIndicatorState,
): readonly UsagePart<ContextPart>[] | null {
  if (state.status === "unavailable" || state.overhead === undefined) return null;
  const { systemPrompt, tools, instructions, skills } = state.overhead;
  const conversation = state.usedTokens - systemPrompt - tools - instructions - skills;
  if (conversation < 0) return null;
  const parts: readonly UsagePart<ContextPart>[] = [
    { kind: "systemPrompt", value: systemPrompt },
    { kind: "tools", value: tools },
    { kind: "instructions", value: instructions },
    { kind: "skills", value: skills },
    { kind: "conversation", value: conversation },
  ];
  return parts.filter((part) => part.value > 0);
}

/**
 * The share of input read from the cache, or null where the Agent does not tell. Cached input costs
 * a fraction of new input, so the last few misses decide the price: tenths of a percent count, and
 * a miss is never rounded away.
 */
export function cacheHitRate(tokens: AgentUsageTotals): number | null {
  const input = tokens.newInput + tokens.cachedInput;
  // An Agent that tells its requests tells their cache too, so there a zero is a miss.
  const told = tokens.cachedInput > 0 || (tokens.requests ?? 0) > 0;
  return told && input > 0 ? Math.floor((tokens.cachedInput / input) * 1000) / 1000 : null;
}

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;

/**
 * The time as a person reads it: whole seconds, or whole minutes once it took an hour. The parts
 * still add up to the total beside them: each drops its fraction, and those that dropped the most
 * share what this leaves over.
 */
export function readableTime(time: AgentUsageTime): {
  readonly totalMs: number;
  readonly parts: readonly UsagePart<TimePart>[];
} {
  const parts: readonly UsagePart<TimePart>[] = [
    { kind: "model", value: time.modelMs },
    { kind: "tools", value: time.toolMs },
    { kind: "subagents", value: time.subagentMs },
    { kind: "waiting", value: time.waitingMs },
    { kind: "other", value: time.otherMs },
    { kind: "unmeasured", value: time.unmeasuredMs },
  ];
  const unitMs = time.totalMs < HOUR_MS ? SECOND_MS : MINUTE_MS;
  const whole = (ms: number) => Math.floor(ms / unitMs);
  const leftOver = whole(time.totalMs) - parts.reduce((sum, { value }) => sum + whole(value), 0);
  const roundedUp = new Set(
    parts
      .toSorted((a, b) => (b.value % unitMs) - (a.value % unitMs))
      .slice(0, Math.max(0, leftOver))
      .map(({ kind }) => kind),
  );
  return {
    totalMs: whole(time.totalMs) * unitMs,
    parts: parts
      .map(({ kind, value }) => ({
        kind,
        value: (whole(value) + (roundedUp.has(kind) ? 1 : 0)) * unitMs,
      }))
      .filter(({ value }) => value > 0),
  };
}
