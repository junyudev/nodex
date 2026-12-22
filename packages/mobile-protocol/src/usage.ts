import { z } from "zod";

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
  /**
   * Each account window limits only its own models' requests, as Antigravity's quota groups do,
   * so a shorter window never holds back a longer one.
   */
  readonly separateQuotas?: true | undefined;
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
  separateQuotas: z.literal(true).optional(),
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
  /** What the meter's ring draws: the binding window, else the balance since its last top-up. */
  readonly level: { readonly remainingPercent: number; readonly severity: UsageSeverity } | null;
  /**
   * The account's longest window while a shorter one runs out first: the shorter window holds
   * back the rest of this one's headroom until it resets, so the ring draws that rest faint.
   */
  readonly heldBack: MeasuredUsageWindowView | null;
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

export function resolveUsageSeverity(remainingPercent: number): UsageSeverity {
  if (remainingPercent <= 0) return "exhausted";
  if (remainingPercent <= 15) return "critical";
  if (remainingPercent <= 35) return "low";
  return "normal";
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

/** The longest account window with more left than the binding one, which is shorter. */
function heldBackWindow(
  accountWide: readonly MeasuredUsageWindowView[],
  binding: MeasuredUsageWindowView | null,
): MeasuredUsageWindowView | null {
  if (binding === null || binding.durationMins === null) return null;
  const bindingMins = binding.durationMins;
  const longest = accountWide.reduce<MeasuredUsageWindowView | null>(
    (longest, window) =>
      window.durationMins !== null && window.durationMins > (longest?.durationMins ?? bindingMins)
        ? window
        : longest,
    null,
  );
  return longest && longest.remainingPercent > binding.remainingPercent ? longest : null;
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
    heldBack: reading.separateQuotas ? null : heldBackWindow(accountWide, binding),
    windows,
    stale,
    nextChangeAt: upcoming.length > 0 ? Math.min(...upcoming) : null,
    creditsInUse: binding?.severity === "exhausted" && reading.credits !== null,
  };
}

/**
 * What lies under a ring's arc: `solid` below a measured level, `dotted` where nobody knows the
 * level, `spent` once a window is used up, and `credits` while credits carry the account past it.
 */
export type UsageRingTrack = "solid" | "dotted" | "spent" | "credits";

export interface UsageRing {
  readonly track: UsageRingTrack;
  /** The level from the top clockwise, faded once the reading is stale. */
  readonly arc: {
    readonly percent: number;
    readonly severity: UsageSeverity;
    readonly faded: boolean;
  } | null;
  /**
   * How far beyond the arc a longer window reaches: headroom the arc's window holds back until it
   * resets. A used-up window paints this stretch, which is what it blocks, instead of the track.
   */
  readonly heldBack: {
    readonly percent: number;
    readonly tone: UsageSeverity | "spent" | "credits";
  } | null;
  /** The latest read failed, whatever the ring still shows. */
  readonly alert: boolean;
}

/** One meter's ring, for whichever screen draws it. */
export function describeUsageRing(view: UsageView): UsageRing {
  const { level, heldBack } = view;
  const usedUp = view.creditsInUse ? "credits" : level?.severity === "exhausted" ? "spent" : null;
  return {
    track: view.status === "unread" ? "dotted" : heldBack ? "solid" : (usedUp ?? "solid"),
    arc: level
      ? { percent: level.remainingPercent, severity: level.severity, faded: view.stale }
      : null,
    heldBack: heldBack
      ? { percent: heldBack.remainingPercent, tone: usedUp ?? heldBack.severity }
      : null,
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
