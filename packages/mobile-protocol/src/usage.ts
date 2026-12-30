import { z } from "zod";

import {
  resolveUsageSeverity,
  type UsageRingGauge,
  type UsageRingArc,
  type UsageRingLevel,
} from "./usage-ring";

/**
 * What an account has left, as a computer last read it from the provider, and what a meter shows
 * of that now. The desktop's rail and a phone draw their rings from the same rules, so one reading
 * never looks different on the two.
 *
 * A reading only ever states what a provider reported: windows whose reset has passed since the
 * reading are unknown, never assumed to be full. That makes a cached reading safe to show later.
 */

export const UsageSeveritySchema = z.enum(["normal", "low", "critical", "exhausted"]);
export type UsageSeverity = z.infer<typeof UsageSeveritySchema>;

export interface UsageWindowReading {
  readonly id: string;
  readonly label: string;
  readonly usedPercent: number;
  /** Epoch milliseconds; null when the provider did not say. */
  readonly resetsAt: number | null;
  readonly durationMins: number | null;
  /** Account windows limit every request; model windows limit only that model's requests. */
  readonly scope: "account" | "model";
  /**
   * The quota this window measures, when an account has several that each limit only their own
   * models, as Antigravity's groups do; absent when all its windows measure one.
   */
  readonly quota?: string | undefined;
}

/** A positive balance, or an account whose credits never run out. */
export type UsageCredits = number | "unlimited";

export interface UsageBalance {
  /** In the currency's major unit; zero or less is used up. */
  readonly amount: number;
  /** An ISO 4217 code; null for a balance counted in credits. */
  readonly currency: string | null;
  /** What is left of the balance since it was last topped up; null until that is known. */
  readonly remainingPercent: number | null;
  /** Set by an account that judges its own balance, as Nodex credits do. */
  readonly severity?: UsageSeverity | undefined;
}

/** The levels of one account that a meter measures, whoever the account belongs to. */
export interface UsageLevels {
  /** False when the account has no subscription windows at all, such as an API key. */
  readonly metered?: boolean;
  readonly windows: readonly UsageWindowReading[];
  /** Epoch milliseconds when the levels were read; null when that is unknown. */
  readonly observedAt: number | null;
  /** The latest read failed; the levels are the previous reading, if there was one. */
  readonly readFailed: boolean;
  /** Prepaid credits that carry the account past a used-up window; null when it has none. */
  readonly credits: UsageCredits | null;
  /** A prepaid balance the account spends from; null when it has none. */
  readonly balance: UsageBalance | null;
}

/** One account's levels as a Host sends them to its owner's phone. */
export const UsageAccountSchema = z.looseObject({
  /** The brand mark to draw; a phone shows a generic Agent for one it does not know. */
  mark: z.string(),
  title: z.string(),
  account: z.string().nullable(),
  plan: z.string().nullable(),
  windows: z.array(
    z.looseObject({
      id: z.string(),
      label: z.string(),
      usedPercent: z.number(),
      resetsAt: z.number().nullable(),
      durationMins: z.number().nullable(),
      scope: z.enum(["account", "model"]),
      quota: z.string().optional(),
    }),
  ),
  observedAt: z.number().nullable(),
  readFailed: z.boolean(),
  credits: z.union([z.number(), z.literal("unlimited")]).nullable(),
  balance: z
    .looseObject({
      amount: z.number(),
      currency: z.string().nullable(),
      remainingPercent: z.number().nullable(),
      severity: UsageSeveritySchema.optional(),
    })
    .nullable(),
});
export type UsageAccount = z.infer<typeof UsageAccountSchema>;

export type UsageWindowView = UsageWindowReading &
  (
    | {
        readonly state: "measured";
        readonly remainingPercent: number;
        readonly severity: UsageSeverity;
      }
    /** The window reset after the reading, so its current level is unknown. */
    | { readonly state: "elapsed" }
  );

export type MeasuredUsageWindowView = Extract<UsageWindowView, { state: "measured" }>;

export interface UsageBalanceView extends UsageBalance {
  readonly severity: UsageSeverity;
}

export interface UsageArcs {
  readonly short: UsageWindowView;
  readonly long: UsageWindowView;
}

export interface UsageView<Reading extends UsageLevels = UsageLevels> {
  readonly reading: Reading;
  /**
   * `measured`: at least one window still describes now, or a balance is known. `unread`: nothing
   * current is known. `unmetered`: the account has no subscription windows.
   */
  readonly status: "measured" | "unread" | "unmetered";
  /** The account window with the least left: the one that stops work first. */
  readonly binding: MeasuredUsageWindowView | null;
  /** The balance and how loudly it should speak; null without one. */
  readonly balance: UsageBalanceView | null;
  /** What a ring without arcs draws: the binding window, else the balance since its last top-up. */
  readonly level: { readonly remainingPercent: number; readonly severity: UsageSeverity } | null;
  /**
   * The two windows the ring's arcs show: the longest of the quota that runs out first, and the
   * shorter one with the least left. Null when that quota has only one window of known length.
   */
  readonly arcs: UsageArcs | null;
  readonly windows: readonly UsageWindowView[];
  /** The reading is old enough that use elsewhere on the account may have moved it. */
  readonly stale: boolean;
  /** The next moment this view changes without new data: a reset or the reading going stale. */
  readonly nextChangeAt: number | null;
  /** The window that stops work first is used up, and credits are carrying the account past it. */
  readonly creditsInUse: boolean;
}

/** After this long a reading may no longer describe the account; it is shown, but dimmed. */
export const USAGE_READING_STALE_AFTER_MS = 30 * 60_000;

export function getRemainingRateLimitPercent(usedPercent: number): number {
  return Math.max(0, Math.min(100, Math.round(100 - usedPercent)));
}

/**
 * A balance is used up at zero; before that it runs low only against what it was last topped up
 * to, since an amount alone says nothing about how fast it is spent.
 */
export function resolveBalanceSeverity(balance: UsageBalance): UsageSeverity {
  if (balance.severity) return balance.severity;
  if (balance.amount <= 0) return "exhausted";
  if (balance.remainingPercent === null) return "normal";
  if (balance.remainingPercent <= 10) return "critical";
  if (balance.remainingPercent <= 25) return "low";
  return "normal";
}

function compareWindows(left: UsageWindowReading, right: UsageWindowReading): number {
  if (left.scope !== right.scope) return left.scope === "account" ? -1 : 1;
  return (left.durationMins ?? Infinity) - (right.durationMins ?? Infinity);
}

/** The window to show of several alike: the one with the least left, or one nobody has read since. */
function leastLeft(windows: readonly UsageWindowView[]): UsageWindowView | null {
  return windows.reduce<UsageWindowView | null>(
    (least, window) =>
      least === null ||
      (window.state === "measured" &&
        (least.state === "elapsed" || window.remainingPercent < least.remainingPercent))
        ? window
        : least,
    null,
  );
}

function windowArcs(
  windows: readonly UsageWindowView[],
  binding: MeasuredUsageWindowView | null,
): UsageArcs | null {
  if (binding?.scope !== "account" || binding.durationMins === null) return null;
  const quota = windows.filter(
    (window) =>
      window.scope === "account" && window.quota === binding.quota && window.durationMins !== null,
  );
  const lengthOf = (window: UsageWindowView) => window.durationMins ?? 0;
  const longest = Math.max(...quota.map(lengthOf));
  const short = leastLeft(quota.filter((window) => lengthOf(window) < longest));
  const long = leastLeft(quota.filter((window) => lengthOf(window) === longest));
  return short && long ? { short, long } : null;
}

/** Which arc of the account's ring shows this window; null when the ring leaves it out. */
export function usageRingArc(
  { arcs }: Pick<UsageView, "arcs">,
  window: UsageWindowView,
): UsageRingArc | null {
  if (arcs?.short.id === window.id) return "short";
  return arcs?.long.id === window.id ? "long" : null;
}

/**
 * Whether people are waiting for this window's reset, so it is counted down: the window is used up,
 * or it is the ring's short one and runs out before the long one.
 */
export function isUsageWindowAwaited(
  { arcs }: Pick<UsageView, "arcs">,
  window: UsageWindowView,
): boolean {
  if (window.state === "elapsed") return false;
  if (window.severity === "exhausted") return true;
  return (
    arcs?.short.id === window.id &&
    arcs.long.state === "measured" &&
    window.remainingPercent < arcs.long.remainingPercent
  );
}

/**
 * What would be left of a window now had it been spent evenly since it opened: the share of its time
 * still to come. Null when its length, its reset or its current level is unknown.
 */
export function usageEvenPacePercent(window: UsageWindowView, now: number): number | null {
  const { state, resetsAt, durationMins } = window;
  if (state === "elapsed" || resetsAt === null || !durationMins) return null;
  const share = (resetsAt - now) / (durationMins * 60_000);
  return Math.round(Math.max(0, Math.min(1, share)) * 100);
}

export function describeUsageMeter<Reading extends UsageLevels>(
  reading: Reading,
  now: number = Date.now(),
): UsageView<Reading> {
  const windows: UsageWindowView[] = [...reading.windows].sort(compareWindows).map((window) => {
    if (window.resetsAt !== null && window.resetsAt <= now) return { ...window, state: "elapsed" };
    const remainingPercent = getRemainingRateLimitPercent(window.usedPercent);
    return {
      ...window,
      state: "measured",
      remainingPercent,
      severity: resolveUsageSeverity(remainingPercent),
    };
  });
  const measured = windows.filter(
    (window): window is MeasuredUsageWindowView => window.state === "measured",
  );
  const accountWide = measured.filter((window) => window.scope === "account");
  const binding =
    (accountWide.length > 0 ? accountWide : measured).reduce<MeasuredUsageWindowView | null>(
      (least, window) =>
        least === null || window.remainingPercent < least.remainingPercent ? window : least,
      null,
    ) ?? null;
  const balance = reading.balance
    ? { ...reading.balance, severity: resolveBalanceSeverity(reading.balance) }
    : null;
  const status =
    reading.metered === false ? "unmetered" : binding || balance ? "measured" : "unread";
  const staleAt =
    reading.observedAt === null ? null : reading.observedAt + USAGE_READING_STALE_AFTER_MS;
  const stale = status === "measured" && staleAt !== null && staleAt <= now;
  const upcoming = [
    ...(status === "measured" && staleAt !== null && staleAt > now ? [staleAt] : []),
    ...measured.flatMap((window) => (window.resetsAt === null ? [] : [window.resetsAt])),
  ];
  return {
    reading,
    status,
    binding,
    balance,
    level: binding
      ? { remainingPercent: binding.remainingPercent, severity: binding.severity }
      : balance &&
          (balance.currency !== null || balance.remainingPercent !== null || balance.amount === 0)
        ? {
            remainingPercent: balance.amount <= 0 ? 0 : (balance.remainingPercent ?? 100),
            severity: balance.severity,
          }
        : null,
    arcs: windowArcs(windows, binding),
    windows,
    stale,
    nextChangeAt: upcoming.length > 0 ? Math.min(...upcoming) : null,
    creditsInUse: binding?.severity === "exhausted" && reading.credits !== null,
  };
}

export interface UsageRing {
  readonly gauge: UsageRingGauge;
  /** The reading is stale, so the levels fade. */
  readonly faded: boolean;
  /** The latest read failed, whatever the ring still shows. */
  readonly alert: boolean;
}

/** One meter's ring, for whichever screen draws it. */
export function describeUsageRing(view: UsageView): UsageRing {
  const { level, arcs } = view;
  const show = (remainingPercent: number, severity: UsageSeverity): UsageRingLevel => ({
    percent: remainingPercent,
    tone: severity === "exhausted" && view.creditsInUse ? "credits" : severity,
  });
  const arc = (window: UsageWindowView): UsageRingLevel =>
    window.state === "elapsed" ? "unknown" : show(window.remainingPercent, window.severity);
  return {
    gauge: arcs
      ? { kind: "arcs", short: arc(arcs.short), long: arc(arcs.long) }
      : {
          kind: "whole",
          level:
            view.status === "unread"
              ? "unknown"
              : level && show(level.remainingPercent, level.severity),
        },
    faded: view.stale,
    alert: view.reading.readFailed,
  };
}

/** The plan beside the account's title, without repeating it: `Claude` · `Max`, `Codex` · `ChatGPT Pro`. */
export function formatUsagePlan(reading: {
  readonly title: string;
  readonly plan: string | null;
}): string | null {
  const { title, plan } = reading;
  if (!plan) return null;
  const prefix = `${title} `;
  return plan.toLowerCase().startsWith(prefix.toLowerCase()) && plan.length > prefix.length
    ? plan.slice(prefix.length)
    : plan;
}
