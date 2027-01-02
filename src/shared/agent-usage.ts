import type { OutputSpeed } from "./usage-history";

/** What a chat or one of its Turns used. Agent Runtime, Main and the renderer share this shape. */

export interface AgentUsageTokens {
  /** Input the models read for the first time, including what they wrote to their cache. */
  readonly newInput: number;
  readonly cachedInput: number;
  /** Includes reasoning. */
  readonly output: number;
}

export interface AgentUsageTotals extends AgentUsageTokens {
  /** The part of everything above that subagents used. */
  readonly subagents: AgentUsageTokens;
  /**
   * What the Agent asked its model itself, as `modelMs` times it: subagents' requests are not among
   * them. Null when it told its totals without telling its requests.
   */
  readonly requests: number | null;
  /** How fast those requests were answered, or null when none took long enough to tell. */
  readonly speed: OutputSpeed | null;
  /** False when some work is known to be missing, so the numbers are a lower bound. */
  readonly complete: boolean;
  /** At API list price. Null when no model used here has a known price. */
  readonly costUsd: number | null;
  /** False when a model without a known price is left out of the cost. */
  readonly costComplete: boolean;
}

/**
 * Where the working time went. Each moment counts once, for the first of these that applies:
 * waiting for the person, the model, a tool, a subagent. The parts add up to `totalMs`.
 */
export interface AgentUsageTime {
  readonly totalMs: number;
  readonly waitingMs: number;
  readonly modelMs: number;
  readonly toolMs: number;
  readonly subagentMs: number;
  /** Measured Turns' remaining time, such as starting up or retrying. */
  readonly otherMs: number;
  /** Time in Turns whose Agent does not tell when its model works. */
  readonly unmeasuredMs: number;
}

export interface AgentUsage {
  readonly turns: number;
  readonly running: boolean;
  /** Null when no Agent here reported any usage. */
  readonly tokens: AgentUsageTotals | null;
  readonly time: AgentUsageTime;
}

export interface AgentUsageRead {
  readonly threadId: string;
  /** One Turn instead of the whole chat. */
  readonly runId?: string;
}

export const processedUsageTokens = (tokens: AgentUsageTokens): number =>
  tokens.newInput + tokens.cachedInput + tokens.output;
