import {
  DEFAULT_SNOOZE_OPTIONS,
  offerSnoozeOptions,
  parseSnoozeOptions,
  splitSnoozeMinutes,
  type SnoozeOption,
} from "@nodex/mobile-protocol/snooze-options";

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const longWeekday = new Intl.DateTimeFormat(undefined, { weekday: "long" });
const monthDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const dated = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});

const localDay = (date: Date, offset: number): Date =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset);

/** Names an option by when it returns; a morning in the small hours is still today's. */
function optionLabel(option: SnoozeOption, at: Date, now: Date): string {
  if (option.kind === "after") {
    const { count, unit } = splitSnoozeMinutes(option.minutes);
    return `In ${count} ${count === 1 ? unit.slice(0, -1) : unit}`;
  }
  if (localDay(at, 0).getTime() === localDay(now, 0).getTime()) {
    const hour = at.getHours();
    const part = hour < 12 ? "This morning" : hour < 17 ? "This afternoon" : "This evening";
    return `${part}, ${clock.format(at)}`;
  }
  const day = option.day === "tomorrow" ? "Tomorrow" : longWeekday.format(at);
  return `${day}, ${clock.format(at)}`;
}

/** The snooze options set on the desktop, or its defaults until the phone has read them. */
export function offeredInboxSnoozes(
  options: readonly string[] | undefined,
  now: Date,
): readonly { readonly label: string; readonly snoozedUntil: string }[] {
  return offerSnoozeOptions(parseSnoozeOptions(options ?? DEFAULT_SNOOZE_OPTIONS), now).map(
    ({ option, at }) => ({ label: optionLabel(option, at, now), snoozedUntil: at.toISOString() }),
  );
}

/** A scheduled return as it reads on the phone, in the viewer's local time. */
export function formatInboxSnoozeTime(snoozedUntil: string, now: Date): string {
  const date = new Date(snoozedUntil);
  const day = localDay(date, 0).getTime();
  const label =
    day === localDay(now, 0).getTime()
      ? "Today"
      : day === localDay(now, 1).getTime()
        ? "Tomorrow"
        : formatSetAsideDate(date, now);
  return `${label}, ${clock.format(date)}`;
}

export function formatSetAsideDate(date: Date, now: Date): string {
  return (date.getFullYear() === now.getFullYear() ? monthDay : dated).format(date);
}
