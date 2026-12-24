import {
  formatUsagePlan,
  isUsageWindowAwaited,
  usageRingHalf,
  type UsageAccount,
  type UsageBalance,
  type UsageRingHalf,
  type UsageSeverity,
  type UsageView,
  type UsageWindowView,
} from "@nodex/mobile-protocol";

import { formatCountdown, formatElapsed, formatMoment } from "../../ui/format";

type AccountView = UsageView<UsageAccount>;

/** A level is quiet until it runs low; `faint` is one nobody has read. */
export type UsageTone = "ink" | "warning" | "danger" | "faint";

/** One measured thing about an account: what it is, what is left of it, and a bar where it has a full mark. */
export interface UsageLine {
  readonly key: string;
  readonly label: string;
  /** The half of the ring that shows it, null for neither; absent when the ring has no halves. */
  readonly half?: UsageRingHalf | null;
  readonly note: string | null;
  readonly noteTone?: "warning";
  readonly value: string;
  readonly tone: UsageTone;
  /** `unknown` keeps the bar's place for a level that is no longer known. */
  readonly bar: { readonly percent: number; readonly severity: UsageSeverity } | "unknown" | null;
}

const SEVERITY_TONE: Readonly<Record<UsageSeverity, UsageTone>> = {
  normal: "ink",
  low: "warning",
  critical: "danger",
  exhausted: "danger",
};

const whole = new Intl.NumberFormat("en", { maximumFractionDigits: 0 });

/**
 * `$12.40` or `¥2.90`; a balance without a currency is counted in credits. The phone's engine has
 * no narrow symbols, so the country in front of a shared one, as in `CN¥`, is dropped here.
 */
export const formatUsageAmount = ({
  amount,
  currency,
}: Pick<UsageBalance, "amount" | "currency">): string => {
  if (currency === null) return `${whole.format(amount)} credits`;
  try {
    return new Intl.NumberFormat("en", {
      style: "currency",
      currency,
      maximumFractionDigits: 2,
    })
      .format(amount)
      .replace(/^(-?)[A-Z]+(?=\p{Sc})/u, "$1");
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
};

const windowLine = (window: UsageWindowView, view: AccountView, now: number): UsageLine => {
  const { id: key, label, resetsAt } = window;
  const half = view.halves ? { half: usageRingHalf(view, window) } : {};
  if (window.state === "elapsed") {
    return {
      key,
      label,
      ...half,
      note: resetsAt === null ? null : `Reset ${formatMoment(resetsAt, now)}`,
      value: "Not read since",
      tone: "faint",
      bar: "unknown",
    };
  }
  const usedUp = window.severity === "exhausted";
  // A wait is counted down; a reset nobody is waiting for is only named.
  const waited = isUsageWindowAwaited(view, window);
  return {
    key,
    label,
    ...half,
    note:
      resetsAt === null
        ? null
        : `Resets ${waited ? `in ${formatCountdown(resetsAt, now)}` : formatMoment(resetsAt, now)}`,
    value: usedUp ? "Limit reached" : `${window.remainingPercent}% left`,
    tone: SEVERITY_TONE[window.severity],
    bar: { percent: window.remainingPercent, severity: window.severity },
  };
};

/** Everything known about an account's levels, in the order the desktop's card lists it. */
export const usageLines = (view: AccountView, now: number): readonly UsageLine[] => {
  const { credits } = view.reading;
  const { balance } = view;
  return [
    ...view.windows.map((window) => windowLine(window, view, now)),
    ...(credits === null
      ? []
      : [
          {
            key: "credits",
            label: "Credits",
            note: view.creditsInUse ? "In use" : null,
            noteTone: "warning",
            // Rounded up, so credits that remain never read as none.
            value:
              credits === "unlimited" ? "Unlimited" : `${whole.format(Math.ceil(credits))} left`,
            tone: "ink",
            bar: null,
          } as const,
        ]),
    ...(balance === null
      ? []
      : [
          {
            key: "balance",
            label: "Balance",
            note:
              balance.remainingPercent === null || balance.severity === "exhausted"
                ? null
                : "Since last top-up",
            value:
              balance.severity === "exhausted" ? "Used up" : `${formatUsageAmount(balance)} left`,
            tone: SEVERITY_TONE[balance.severity],
            // Until a top-up has been seen there is no full mark to measure the balance against.
            bar:
              balance.severity === "exhausted"
                ? { percent: 0, severity: balance.severity }
                : balance.remainingPercent === null
                  ? null
                  : { percent: balance.remainingPercent, severity: balance.severity },
          } as const,
        ]),
  ];
};

/** Whose account this is, without the plan repeating the title: `Max · jun@example.com`. */
export const usageAccountLine = (reading: UsageAccount): string | null =>
  [formatUsagePlan(reading), reading.account].filter(Boolean).join(" · ") || null;

/** When the computer read this, and whether it has failed to since. */
export const usageReadLine = (
  { reading: { observedAt, readFailed }, status, windows }: AccountView,
  now: number,
): { readonly text: string; readonly failed: boolean } | null => {
  const read = observedAt === null ? null : formatElapsed(observedAt, now);
  if (readFailed)
    return { text: read ? `Couldn’t refresh, read ${read}` : "Couldn’t read", failed: true };
  if (read) return { text: `Read ${read}`, failed: false };
  return status === "unread" && windows.length === 0
    ? { text: "Not read yet", failed: false }
    : null;
};

const windowSummary = (window: UsageWindowView): string =>
  window.state === "elapsed"
    ? `${window.label} window reset since last read`
    : window.severity === "exhausted"
      ? `${window.label} limit reached`
      : `${window.remainingPercent}% left in ${window.label} window`;

/** What a ring says, for someone who hears it instead. */
export const usageSummary = ({
  reading: { title },
  binding,
  halves,
  balance,
}: AccountView): string => {
  if (binding)
    return [title, ...(halves ? [halves.short, halves.long] : [binding]).map(windowSummary)].join(
      ", ",
    );
  if (balance)
    return balance.severity === "exhausted"
      ? `${title}, balance used up`
      : `${title}, ${formatUsageAmount(balance)} left`;
  return `${title}, not read yet`;
};
