import { getIntl } from "@/lib/i18n";
import type {
  UsageBalance,
  UsageCredits,
  UsageView,
  UsageWindowView,
} from "@nodex/mobile-protocol";
import type { SubscriptionUsageSnapshot } from "../../shared/agent-runtime-api";
import {
  codexUsageReading as readCodexUsage,
  runtimeUsageReading as readRuntimeUsage,
  subscriptionUsageAccounts as readSubscriptionAccounts,
  usageWindowSpan,
  type SubscriptionUsageAccount,
  type UsageReading,
  type UsageWindowSpan,
  type UsageWords,
} from "../../shared/usage-readings";
import type { CodexAccountSnapshot } from "./types";

/**
 * A window's side of a usage meter: account readings and moments in the display language. What a
 * reading holds is built in `src/shared/usage-readings.ts`; what a meter shows of it now is
 * decided in `@nodex/mobile-protocol`, which the phone's rings follow too.
 */
export {
  describeUsageMeter,
  describeUsageRing,
  drawUsageRing,
  drawUsageRingArcMark,
  isUsageWindowAwaited,
  usageEvenPacePercent,
  usageRingArc,
  USAGE_RING_VIEW_BOX,
  formatUsagePlan,
  getRemainingRateLimitPercent,
  resolveBalanceSeverity,
  resolveUsageSeverity,
  type MeasuredUsageWindowView,
  type UsageBalance,
  type UsageBalanceView,
  type UsageCredits,
  type UsageRing,
  type UsageRingGauge,
  type UsageRingStroke,
  type UsageSeverity,
  type UsageWindowReading,
  type UsageWindowView,
} from "@nodex/mobile-protocol";
export {
  formatChatGptPlan,
  type SubscriptionUsageAccount,
  type UsageProvider,
  type UsageReading,
} from "../../shared/usage-readings";

export type UsageMeterView = UsageView<UsageReading>;

const MINUTES_PER_HOUR = 60;
const MINUTES_PER_DAY = 24 * MINUTES_PER_HOUR;
const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
const MS_PER_DAY = MINUTES_PER_DAY * MS_PER_MINUTE;

function formatWindowSpan({ unit, count }: UsageWindowSpan): string {
  const intl = getIntl();
  switch (unit) {
    case "month":
      return count === 1
        ? intl.formatMessage({ id: "lib.usageMeter.monthly", defaultMessage: "Monthly" })
        : intl.formatMessage(
            { id: "lib.usageMeter.monthWindow", defaultMessage: "{count}-month" },
            { count },
          );
    case "week":
      return count === 1
        ? intl.formatMessage({ id: "lib.usageMeter.weekly", defaultMessage: "Weekly" })
        : intl.formatMessage(
            { id: "lib.usageMeter.weekWindow", defaultMessage: "{count}-week" },
            { count },
          );
    case "day":
      return count === 1
        ? intl.formatMessage({ id: "lib.usageMeter.daily", defaultMessage: "Daily" })
        : intl.formatMessage(
            { id: "lib.usageMeter.dayWindow", defaultMessage: "{count}-day" },
            { count },
          );
    case "hour":
      return intl.formatMessage(
        { id: "lib.usageMeter.hourWindow", defaultMessage: "{count}-hour" },
        { count },
      );
    case "minute":
      return intl.formatMessage(
        { id: "lib.usageMeter.minuteWindow", defaultMessage: "{count}-minute" },
        { count },
      );
  }
}

export function formatRateLimitWindowLabel(windowDurationMins?: number | null): string | null {
  const span = usageWindowSpan(windowDurationMins);
  return span && formatWindowSpan(span);
}

/** What readings call things, in the display language of the moment they are built. */
export const usageWords: UsageWords = {
  window: formatWindowSpan,
  openAiApiKey: () =>
    getIntl().formatMessage({
      id: "lib.usageMeter.openAiApiKey",
      defaultMessage: "OpenAI API key",
    }),
  apiKey: (hint) =>
    getIntl().formatMessage(
      { id: "providerKeys.providerKeyUsage.keyAccount", defaultMessage: "API key ••••{hint}" },
      { hint },
    ),
};

/** The signed-in Codex account's usage, or null while no account is known. */
export const codexUsageReading = (snapshot: CodexAccountSnapshot | null): UsageReading | null =>
  readCodexUsage(snapshot, usageWords);

/** A runtime Agent's catalog usage, retaining only the limits and account identity it reports. */
export const runtimeUsageReading = (
  provider: Parameters<typeof readRuntimeUsage>[0],
  readFailed: boolean,
): UsageReading => readRuntimeUsage(provider, readFailed, usageWords);

/** One meter per subscription account in Main's snapshot. */
export const subscriptionUsageAccounts = (
  snapshot: SubscriptionUsageSnapshot | null | undefined,
): readonly SubscriptionUsageAccount[] => readSubscriptionAccounts(snapshot, usageWords);

/**
 * Names a moment as precisely as it needs to be: a time today, a weekday and time within the
 * surrounding week, otherwise a date.
 */
export function formatUsageMoment(at: number, now: number = Date.now(), locale?: string): string {
  const time = { hour: "numeric", minute: "2-digit" } as const;
  if (new Date(at).toDateString() === new Date(now).toDateString()) {
    return new Intl.DateTimeFormat(locale ?? getIntl().locale, time).format(at);
  }
  if (Math.abs(at - now) < 6 * MS_PER_DAY) {
    return new Intl.DateTimeFormat(locale ?? getIntl().locale, {
      weekday: "short",
      ...time,
    }).format(at);
  }
  return new Intl.DateTimeFormat(locale ?? getIntl().locale, {
    month: "short",
    day: "numeric",
  }).format(at);
}

export function formatRateLimitResetLabel(
  resetsAt?: number | null,
  now: number = Date.now(),
  locale?: string,
): string | null {
  if (!resetsAt) return null;
  if (resetsAt <= now)
    return getIntl().formatMessage({ id: "lib.usageMeter.resetNow", defaultMessage: "now" });
  return formatUsageMoment(resetsAt, now, locale);
}

/** A short distance to a future moment: `in 42 min`, `in 3 h 10 min`, `in 2 days`. */
export function formatUsageCountdown(at: number, now: number = Date.now()): string {
  const minutes = Math.max(1, Math.ceil((at - now) / MS_PER_MINUTE));
  if (minutes < MINUTES_PER_HOUR)
    return getIntl().formatMessage(
      { id: "lib.usageMeter.inMinutes", defaultMessage: "in {count} min" },
      { count: minutes },
    );
  if (minutes < MINUTES_PER_DAY) {
    const hours = Math.floor(minutes / MINUTES_PER_HOUR);
    const rest = minutes % MINUTES_PER_HOUR;
    return rest === 0
      ? getIntl().formatMessage(
          { id: "lib.usageMeter.inHours", defaultMessage: "in {count} h" },
          { count: hours },
        )
      : getIntl().formatMessage(
          { id: "lib.usageMeter.inHoursMinutes", defaultMessage: "in {hours} h {minutes} min" },
          { hours, minutes: rest },
        );
  }
  const days = Math.round(minutes / MINUTES_PER_DAY);
  return days === 1
    ? getIntl().formatMessage({ id: "lib.usageMeter.inOneDay", defaultMessage: "in 1 day" })
    : getIntl().formatMessage(
        { id: "lib.usageMeter.inDays", defaultMessage: "in {count} days" },
        { count: days },
      );
}

/** How long ago a reading was taken: `just now`, `12 min ago`, `3 h ago`, `2 days ago`. */
export function formatUsageAge(observedAt: number, now: number = Date.now()): string {
  const elapsed = Math.max(0, now - observedAt);
  if (elapsed < MS_PER_MINUTE)
    return getIntl().formatMessage({ id: "lib.usageMeter.justNow", defaultMessage: "just now" });
  if (elapsed < MS_PER_HOUR)
    return getIntl().formatMessage(
      { id: "lib.usageMeter.minutesAgo", defaultMessage: "{count} min ago" },
      { count: Math.floor(elapsed / MS_PER_MINUTE) },
    );
  if (elapsed < MS_PER_DAY)
    return getIntl().formatMessage(
      { id: "lib.usageMeter.hoursAgo", defaultMessage: "{count} h ago" },
      { count: Math.floor(elapsed / MS_PER_HOUR) },
    );
  const days = Math.floor(elapsed / MS_PER_DAY);
  return days === 1
    ? getIntl().formatMessage({ id: "lib.usageMeter.oneDayAgo", defaultMessage: "1 day ago" })
    : getIntl().formatMessage(
        { id: "lib.usageMeter.daysAgo", defaultMessage: "{count} days ago" },
        { count: days },
      );
}

/** An amount of money in its own currency's symbol: `¥2.90`, `$12.40`. */
export function formatUsageBalance(
  balance: Pick<UsageBalance, "amount" | "currency">,
  locale: string = getIntl().locale,
): string {
  if (balance.currency === null)
    return getIntl().formatMessage(
      { id: "lib.usageMeter.creditAmount", defaultMessage: "{amount, number} credits" },
      { amount: balance.amount },
    );
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: balance.currency,
      currencyDisplay: "narrowSymbol",
      maximumFractionDigits: 2,
    }).format(balance.amount);
  } catch {
    return `${getIntl().formatNumber(balance.amount, { maximumFractionDigits: 2 })} ${balance.currency}`;
  }
}

/** Whole credits, rounded up so a balance that remains never reads as none. */
export function formatUsageCredits(credits: UsageCredits): string {
  return credits === "unlimited"
    ? getIntl().formatMessage({ id: "lib.usageMeter.unlimited", defaultMessage: "Unlimited" })
    : getIntl().formatNumber(Math.ceil(credits));
}

function describeCreditsInUse({ creditsInUse, reading: { credits } }: UsageMeterView): string {
  if (!creditsInUse || credits === null) return "";
  return credits === "unlimited"
    ? getIntl().formatMessage({
        id: "lib.usageMeter.usingCredits",
        defaultMessage: ", using credits",
      })
    : getIntl().formatMessage(
        {
          id: "lib.usageMeter.usingCreditsWithBalance",
          defaultMessage: ", using credits, {balance} left",
        },
        { balance: formatUsageCredits(credits) },
      );
}

/** What is left in one window, or since when nobody knows, as the rail announces it. */
function describeWindowLevel(window: UsageWindowView, now: number): string {
  const name = window.label.toLocaleLowerCase(getIntl().locale);
  if (window.state === "elapsed")
    return getIntl().formatMessage(
      { id: "lib.usageMeter.windowReset", defaultMessage: "{window} window reset since last read" },
      { window: name },
    );
  if (window.severity !== "exhausted")
    return getIntl().formatMessage(
      { id: "lib.usageMeter.remaining", defaultMessage: "{percent}% left in {window} window" },
      { percent: window.remainingPercent, window: name },
    );
  return window.resetsAt
    ? getIntl().formatMessage(
        {
          id: "lib.usageMeter.exhaustedReset",
          defaultMessage: "{window} limit reached, resets {countdown}",
        },
        { window: name, countdown: formatUsageCountdown(window.resetsAt, now) },
      )
    : getIntl().formatMessage(
        { id: "lib.usageMeter.exhausted", defaultMessage: "{window} limit reached" },
        { window: name },
      );
}

/** What the rail announces for one meter: what its ring shows, top to bottom. */
export function describeUsageMeterLabel(view: UsageMeterView, now: number = Date.now()): string {
  const { reading, binding } = view;
  if (view.status === "unmetered") {
    return getIntl().formatMessage(
      { id: "lib.usageMeter.unmetered", defaultMessage: "{title}: {plan} has no usage limits" },
      {
        title: reading.title,
        plan:
          reading.plan ??
          getIntl().formatMessage({ id: "lib.usageMeter.account", defaultMessage: "this account" }),
      },
    );
  }
  if (!binding && view.balance) {
    return getIntl().formatMessage(
      { id: "lib.usageMeter.balanceSummary", defaultMessage: "{title}: {balance} left{failed}" },
      {
        title: reading.title,
        balance: formatUsageBalance(view.balance),
        failed: reading.readFailed
          ? getIntl().formatMessage({
              id: "lib.usageMeter.balanceReadFailed",
              defaultMessage: ", couldn’t refresh",
            })
          : "",
      },
    );
  }
  if (!binding) {
    return reading.readFailed
      ? getIntl().formatMessage(
          {
            id: "lib.usageMeter.summaryReadFailed",
            defaultMessage: "{title} usage couldn't be read",
          },
          { title: reading.title },
        )
      : getIntl().formatMessage(
          { id: "lib.usageMeter.summaryNotRead", defaultMessage: "{title} usage not read yet" },
          { title: reading.title },
        );
  }
  const level = view.arcs
    ? getIntl().formatMessage(
        { id: "lib.usageMeter.bothWindows", defaultMessage: "{short}, {long}" },
        {
          short: describeWindowLevel(view.arcs.short, now),
          long: describeWindowLevel(view.arcs.long, now),
        },
      )
    : describeWindowLevel(binding, now);
  const age =
    view.stale && reading.observedAt !== null
      ? getIntl().formatMessage(
          { id: "lib.usageMeter.statusAge", defaultMessage: ", read {age}" },
          { age: formatUsageAge(reading.observedAt, now) },
        )
      : "";
  return getIntl().formatMessage(
    {
      id: "lib.usageMeter.summary",
      defaultMessage: "{title} usage: {level}{credits}{age}",
    },
    { title: reading.title, level, credits: describeCreditsInUse(view), age },
  );
}

/**
 * Where the reading came from and how current it is. The limits belong to the account and count
 * use from every app and device; the reading is only what this computer last saw of them.
 */
export function describeUsageProvenance(
  view: UsageMeterView,
  hostLabel: string,
  now: number = Date.now(),
): { readonly status: string; readonly detail: string | null } {
  const { reading } = view;
  if (reading.readFailed) {
    return view.status === "measured" && reading.observedAt !== null
      ? {
          status: getIntl().formatMessage(
            { id: "lib.usageMeter.refreshFailed", defaultMessage: "Couldn't refresh on {host}" },
            { host: hostLabel },
          ),
          detail: getIntl().formatMessage(
            {
              id: "lib.usageMeter.showingReading",
              defaultMessage: "Showing the reading from {when}.",
            },
            { when: formatUsageMoment(reading.observedAt, now) },
          ),
        }
      : {
          status: getIntl().formatMessage(
            { id: "lib.usageMeter.readFailed", defaultMessage: "Couldn't read usage on {host}" },
            { host: hostLabel },
          ),
          detail: null,
        };
  }
  if (view.status !== "measured" && reading.observedAt === null) {
    return {
      status: getIntl().formatMessage(
        { id: "lib.usageMeter.notRead", defaultMessage: "Not read on {host} yet" },
        { host: hostLabel },
      ),
      detail: null,
    };
  }
  const age = reading.observedAt === null ? "" : ` ${formatUsageAge(reading.observedAt, now)}`;
  return {
    status:
      reading.windows.length === 0 && reading.balance
        ? getIntl().formatMessage(
            {
              id: "lib.usageMeter.balanceProvenance",
              defaultMessage: "Account balance · read on {host}{age}",
            },
            { host: hostLabel, age },
          )
        : getIntl().formatMessage(
            {
              id: "lib.usageMeter.provenance",
              defaultMessage: "Account limits · read on {host}{age}",
            },
            { host: hostLabel, age },
          ),
    detail: null,
  };
}

/** What holds a subscription slot before anything is known: a read in progress, or why it failed. */
export type SubscriptionUsagePlaceholder =
  | { readonly kind: "loading" }
  | { readonly kind: "unavailable"; readonly reason: string | null };

export function subscriptionUsagePlaceholder(
  snapshot: SubscriptionUsageSnapshot | null | undefined,
): SubscriptionUsagePlaceholder | null {
  if (!snapshot || snapshot.providers !== null) return null;
  if (snapshot.status === "loading") return { kind: "loading" };
  if (snapshot.status === "unavailable") return { kind: "unavailable", reason: snapshot.reason };
  return null;
}
