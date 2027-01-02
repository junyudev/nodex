/** Aggregate usage and Library counts shared by the Runtime, Main, and their readers. */

export type UsageOrigin = "all" | "nodex";

/** A provider home whose transcripts contribute to usage history. `nodex` homes hold only Nodex's own work. */
export interface UsageSource {
  readonly provider: "claude" | "codex";
  readonly home: string;
  readonly origin: "nodex" | "external";
}

export type AgentHistoryAccess = "unset" | "granted";

export interface AgentHistoryAccessState {
  readonly access: AgentHistoryAccess;
}

export interface UsageHistoryQuery {
  readonly timeZone: string;
  readonly origin: UsageOrigin;
}

export interface UsageModelDay {
  /** Calendar day in the requested time zone, `YYYY-MM-DD`. */
  readonly day: string;
  readonly provider: "claude" | "codex";
  readonly model: string;
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  readonly requests: number;
  /** At API list price. Zero for a model without a known price, which `priced` tells apart. */
  readonly costUsd: number;
  readonly cacheSavingsUsd: number;
  readonly priced: boolean;
}

/** What timed requests took, as sums, so that any of them can be added together. */
export interface TimedOutput {
  readonly requests: number;
  readonly outputTokens: number;
  /** From each request's first output to its last. */
  readonly writingMs: number;
  /** From sending each request to its first output. */
  readonly waitingMs: number;
}

/** How fast a model writes once a reply begins. */
export interface OutputSpeed {
  readonly tokensPerSecond: number;
  /** The average wait for a reply to begin. */
  readonly firstOutputMs: number;
}

/** Null when nothing was timed. */
export const outputSpeed = (timed: TimedOutput): OutputSpeed | null =>
  timed.writingMs > 0
    ? {
        tokensPerSecond: (timed.outputTokens * 1000) / timed.writingMs,
        firstOutputMs: timed.waitingMs / timed.requests,
      }
    : null;

/** How a day's timed requests ran on one model at one service tier. */
export interface UsageSpeedDay extends TimedOutput {
  readonly day: string;
  readonly model: string;
  readonly tier: "standard" | "fast" | "ultrafast";
}

export interface UsageAgentDay {
  readonly day: string;
  readonly turns: number;
  readonly activeSeconds: number;
  /** The most agents working at one moment of this day. */
  readonly peakAgents: number;
}

export interface UsageScanProgress {
  readonly state: "idle" | "scanning";
  readonly filesDone: number;
  readonly filesTotal: number;
  readonly failedFiles: number;
  /** When the last full pass finished, or null before the first one has. */
  readonly finishedAtMs: number | null;
}

export type UsagePricingStatus = "fresh" | "cached" | "unavailable";

export interface UsageHistorySnapshot extends AgentHistoryAccessState {
  /** Advances whenever the numbers below may have changed. */
  readonly revision: number;
  readonly scan: UsageScanProgress;
  readonly pricing: UsagePricingStatus;
  readonly models: readonly UsageModelDay[];
  /** Only requests Nodex ran itself: a transcript says what a request used, never how long it took. */
  readonly speeds: readonly UsageSpeedDay[];
  readonly messages: readonly (readonly [day: string, count: number])[];
  readonly conversations: readonly (readonly [day: string, count: number])[];
  /** Sparse: a day and hour with no tokens is absent. */
  readonly hours: readonly (readonly [day: string, hour: number, tokens: number])[];
  readonly agents: readonly UsageAgentDay[];
}

export interface UsageHistoryLibrarySnapshot {
  readonly pageTotal: number;
  readonly blockTotal: number;
  readonly taskTotal: number;
  readonly tasksDoneTotal: number;
  readonly pagesCreated: readonly (readonly [day: string, count: number])[];
  readonly tasksDone: readonly (readonly [day: string, count: number])[];
}

export interface UsageHistoryResult extends UsageHistorySnapshot {
  readonly library: UsageHistoryLibrarySnapshot | null;
}

/** How fast a model ran at one service tier, over the requests Nodex timed. */
export interface ModelSpeed extends OutputSpeed {
  readonly tier: UsageSpeedDay["tier"];
  readonly requests: number;
}

/** Each model's speed over these days, its most used tier first. */
export function modelSpeeds(
  days: readonly UsageSpeedDay[],
): ReadonlyMap<string, readonly ModelSpeed[]> {
  const tiers = new Map<string, { -readonly [K in keyof UsageSpeedDay]: UsageSpeedDay[K] }>();
  for (const row of days) {
    const key = `${row.model}\u0000${row.tier}`;
    const sum = tiers.get(key);
    if (sum === undefined) {
      tiers.set(key, { ...row });
      continue;
    }
    sum.requests += row.requests;
    sum.outputTokens += row.outputTokens;
    sum.writingMs += row.writingMs;
    sum.waitingMs += row.waitingMs;
  }
  const speeds = new Map<string, ModelSpeed[]>();
  for (const sum of [...tiers.values()].sort((a, b) => b.requests - a.requests)) {
    const speed = outputSpeed(sum);
    if (speed === null) continue;
    const held = speeds.get(sum.model) ?? [];
    held.push({ tier: sum.tier, requests: sum.requests, ...speed });
    speeds.set(sum.model, held);
  }
  return speeds;
}

const QUARTER_HOUR_MS = 15 * 60 * 1000;

/** A rollup slot is a UTC quarter hour, so any IANA zone can bucket it into its own calendar. */
export const usageSlotOf = (timestampMs: number) => Math.floor(timestampMs / QUARTER_HOUR_MS);
export const usageSlotStartMs = (slot: number) => slot * QUARTER_HOUR_MS;

export interface LocalCalendar {
  readonly dayOf: (timestampMs: number) => string;
  readonly hourOf: (timestampMs: number) => number;
}

/** Quarter hours repeat across a large read, so each one is formatted once. */
export function localCalendar(timeZone: string): LocalCalendar {
  const options = { year: "numeric", month: "2-digit", day: "2-digit" } as const;
  const hourOptions = { hour: "2-digit", hourCycle: "h23" } as const;
  let dayFormat: Intl.DateTimeFormat;
  let hourFormat: Intl.DateTimeFormat;
  try {
    dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone, ...options });
    hourFormat = new Intl.DateTimeFormat("en-US", { timeZone, ...hourOptions });
  } catch {
    dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", ...options });
    hourFormat = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...hourOptions });
  }
  const days = new Map<number, string>();
  const hours = new Map<number, number>();
  return {
    dayOf: (timestampMs) => {
      const slot = usageSlotOf(timestampMs);
      let day = days.get(slot);
      if (day === undefined) {
        day = dayFormat.format(new Date(slot * QUARTER_HOUR_MS));
        days.set(slot, day);
      }
      return day;
    },
    hourOf: (timestampMs) => {
      const slot = usageSlotOf(timestampMs);
      let hour = hours.get(slot);
      if (hour === undefined) {
        hour = Number(hourFormat.format(new Date(slot * QUARTER_HOUR_MS))) % 24;
        hours.set(slot, hour);
      }
      return hour;
    },
  };
}
