import type { UsageHistoryResult } from "../../../src/shared/usage-history";

/**
 * What the Insights page reads, whoever supplies it. Nodex fills it from its usage history and
 * Library; nodex-card fills it from ccusage. A part a source cannot tell is null, and the page
 * leaves out what would depend on it rather than show a zero it does not know.
 */

/** `YYYY-MM-DD` in the person's time zone. */
export type Day = string;

export type DayCount = readonly [day: Day, count: number];

export interface InsightsModelDay {
  readonly day: Day;
  readonly model: string;
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  /** Model requests, or null when the source does not count them. */
  readonly requests: number | null;
  /** At API list price. Zero for a model without a known price, which `priced` tells apart. */
  readonly costUsd: number;
  /** What prompt caching saved at list price, or null when the source cannot say. */
  readonly cacheSavingsUsd: number | null;
  readonly priced: boolean;
}

/** How a day's timed requests ran on one model at one service tier. */
export type InsightsSpeedDay = UsageHistoryResult["speeds"][number];

/** Tokens an agent processed on one day, so a card can name whose history it counted. */
export interface InsightsSourceDay {
  readonly day: Day;
  /** A display name such as "Claude Code". */
  readonly source: string;
  readonly tokens: number;
}

export interface InsightsAgentDay {
  readonly day: Day;
  readonly turns: number;
  readonly activeSeconds: number;
  /** The most agents working at one moment of this day. */
  readonly peakAgents: number;
}

export interface InsightsLibrary {
  readonly pageTotal: number;
  readonly blockTotal: number;
  readonly taskTotal: number;
  readonly tasksDoneTotal: number;
  readonly pagesCreated: readonly DayCount[];
  readonly tasksDone: readonly DayCount[];
}

export interface InsightsData {
  readonly models: readonly InsightsModelDay[];
  readonly sources: readonly InsightsSourceDay[];
  /** Requests Nodex timed itself. */
  readonly speeds: readonly InsightsSpeedDay[] | null;
  /** Messages a person sent. */
  readonly messages: readonly DayCount[] | null;
  readonly conversations: readonly DayCount[] | null;
  /** Sparse: a day and hour with no tokens is absent. */
  readonly hours: readonly (readonly [day: Day, hour: number, tokens: number])[] | null;
  /** Agents Nodex ran: turns, active time and how many at once. */
  readonly agents: readonly InsightsAgentDay[] | null;
  readonly library: InsightsLibrary | null;
}

export const EMPTY_INSIGHTS_DATA: InsightsData = {
  models: [],
  sources: [],
  speeds: null,
  messages: null,
  conversations: null,
  hours: null,
  agents: null,
  library: null,
};

/** The structured result of Nodex's `get_usage_history` tool. */
export type UsageHistory = UsageHistoryResult;

/** The agents Nodex reads history for, as a card names them. */
const NODEX_PROVIDERS: Readonly<Record<string, string>> = {
  claude: "Claude Code",
  codex: "Codex",
};

const providerName = (provider: string) =>
  NODEX_PROVIDERS[provider] ??
  provider.replace(/[-_]+/g, " ").replace(/\b[a-z]/g, (letter) => letter.toUpperCase());

export function fromUsageHistory(history: UsageHistory): InsightsData {
  const sources = new Map<string, InsightsSourceDay>();
  for (const row of history.models) {
    const source = providerName(row.provider);
    const key = `${row.day}\u0000${source}`;
    const tokens =
      row.uncachedInputTokens + row.cachedInputTokens + row.cacheCreationTokens + row.outputTokens;
    const current = sources.get(key);
    sources.set(key, { day: row.day, source, tokens: (current?.tokens ?? 0) + tokens });
  }
  return {
    models: history.models.map(({ provider: _provider, ...row }) => row),
    sources: [...sources.values()],
    speeds: history.speeds,
    messages: history.messages,
    conversations: history.conversations,
    hours: history.hours,
    agents: history.agents,
    library: history.library,
  };
}
