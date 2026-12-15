import { getIntl, type IntlShape } from "@/lib/i18n";
import type { AutomationTrigger, AutomationTriggerInput } from "@/lib/types";
import { parseAutomationRruleFields } from "./automation-rrule";

const WEEKDAY_CODES = ["MO", "TU", "WE", "TH", "FR"];

/** How often a script trigger checks, in the largest whole unit. */
function scriptIntervalParts(intervalMs: number): {
  readonly amount: number;
  readonly unit: "day" | "hour" | "minute" | "second";
} {
  const seconds = Math.max(1, Math.round(intervalMs / 1_000));
  if (seconds % 86_400 === 0) return { amount: seconds / 86_400, unit: "day" };
  if (seconds % 3_600 === 0) return { amount: seconds / 3_600, unit: "hour" };
  if (seconds % 60 === 0) return { amount: seconds / 60, unit: "minute" };
  return { amount: seconds, unit: "second" };
}

/** A script trigger's interval, such as “5 minutes” or “1 day”. */
export function formatAutomationScriptInterval(
  intervalMs: number,
  intl: Pick<IntlShape, "formatMessage"> = getIntl(),
): string {
  return intl.formatMessage(
    {
      id: "lib.automationDisplay.scriptInterval",
      defaultMessage:
        "{unit, select, day {{amount, plural, one {# day} other {# days}}} hour {{amount, plural, one {# hour} other {# hours}}} minute {{amount, plural, one {# minute} other {# minutes}}} other {{amount, plural, one {# second} other {# seconds}}}}",
    },
    scriptIntervalParts(intervalMs),
  );
}

/** What starts an Automation, in a few words: its schedule, GitHub events or its script. */
export function formatAutomationTriggerSummary(
  trigger: AutomationTrigger | AutomationTriggerInput | null | undefined,
): string | null {
  if (!trigger) return null;
  if (trigger.kind === "event")
    return getIntl().formatMessage({
      id: "lib.automationDisplay.gitHubEvents",
      defaultMessage: "GitHub events",
    });
  if (trigger.kind === "script") return formatAutomationScriptSchedule(trigger.intervalMs);
  return formatAutomationRruleSummary(trigger.rrule);
}

/** A script trigger in a few words, such as “Script every 5 minutes”. */
export function formatAutomationScriptSchedule(
  intervalMs: number,
  intl: Pick<IntlShape, "formatMessage"> = getIntl(),
): string {
  return intl.formatMessage(
    {
      id: "lib.automationDisplay.scriptEvery",
      defaultMessage:
        "{unit, select, day {{amount, plural, one {Script every day} other {Script every # days}}} hour {{amount, plural, one {Script every hour} other {Script every # hours}}} minute {{amount, plural, one {Script every minute} other {Script every # minutes}}} other {{amount, plural, one {Script every second} other {Script every # seconds}}}}",
    },
    scriptIntervalParts(intervalMs),
  );
}

export function formatAutomationRruleSummary(rrule: string | null): string | null {
  if (!rrule) return null;

  const fields = parseAutomationRruleFields(rrule);
  const frequency = fields.get("FREQ");
  const interval = Number.parseInt(fields.get("INTERVAL") ?? "1", 10);
  const normalizedInterval = Number.isFinite(interval) && interval > 1 ? interval : 1;

  if (frequency === "DAILY") {
    return normalizedInterval === 1
      ? getIntl().formatMessage({ id: "lib.automationDisplay.daily", defaultMessage: "Daily" })
      : getIntl().formatMessage(
          { id: "lib.automationDisplay.everyDays", defaultMessage: "Every {interval} days" },
          { interval: normalizedInterval },
        );
  }

  if (frequency === "WEEKLY") {
    const byDay = fields.get("BYDAY")?.split(",").filter(Boolean) ?? [];
    const isWeekday =
      byDay.length === WEEKDAY_CODES.length && WEEKDAY_CODES.every((day) => byDay.includes(day));
    if (isWeekday && normalizedInterval === 1)
      return getIntl().formatMessage({
        id: "lib.automationDisplay.weekday",
        defaultMessage: "Every weekday",
      });
    return normalizedInterval === 1
      ? getIntl().formatMessage({ id: "lib.automationDisplay.weekly", defaultMessage: "Weekly" })
      : getIntl().formatMessage(
          { id: "lib.automationDisplay.everyWeeks", defaultMessage: "Every {interval} weeks" },
          { interval: normalizedInterval },
        );
  }

  if (frequency === "MONTHLY") {
    return normalizedInterval === 1
      ? getIntl().formatMessage({ id: "lib.automationDisplay.monthly", defaultMessage: "Monthly" })
      : getIntl().formatMessage(
          { id: "lib.automationDisplay.everyMonths", defaultMessage: "Every {interval} months" },
          { interval: normalizedInterval },
        );
  }

  if (frequency === "YEARLY") {
    return normalizedInterval === 1
      ? getIntl().formatMessage({ id: "lib.automationDisplay.yearly", defaultMessage: "Yearly" })
      : getIntl().formatMessage(
          { id: "lib.automationDisplay.everyYears", defaultMessage: "Every {interval} years" },
          { interval: normalizedInterval },
        );
  }

  return getIntl().formatMessage({
    id: "lib.automationDisplay.custom",
    defaultMessage: "Custom schedule",
  });
}

function isSameLocalDate(left: Date, right: Date): boolean {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

function addLocalDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function formatTime(date: Date): string {
  return new Intl.DateTimeFormat(getIntl().locale, {
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function formatAutomationNextRunLabel(nextRunAt: number | null, now = new Date()): string {
  if (nextRunAt === null || !Number.isFinite(nextRunAt))
    return getIntl().formatMessage({
      id: "lib.automationDisplay.noUpcomingRun",
      defaultMessage: "No upcoming run",
    });

  const nextRun = new Date(nextRunAt);
  if (isSameLocalDate(nextRun, now))
    return getIntl().formatMessage(
      { id: "lib.automationDisplay.today", defaultMessage: "today at {time}" },
      { time: formatTime(nextRun) },
    );
  if (isSameLocalDate(nextRun, addLocalDays(now, 1)))
    return getIntl().formatMessage(
      { id: "lib.automationDisplay.tomorrow", defaultMessage: "tomorrow at {time}" },
      { time: formatTime(nextRun) },
    );

  return new Intl.DateTimeFormat(getIntl().locale, {
    month: "short",
    day: "numeric",
    year: nextRun.getFullYear() === now.getFullYear() ? undefined : "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(nextRun);
}
