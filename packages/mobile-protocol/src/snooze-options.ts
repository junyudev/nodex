import { z } from "zod";

/**
 * The times a person offers themselves when they set something aside. Desktop keeps them as short
 * text in the Profile's settings and phones read the same list, so both sides parse and resolve
 * them here. Each side words them in its own language.
 */
export const SNOOZE_WEEKDAYS = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
] as const;

export type SnoozeWeekday = (typeof SNOOZE_WEEKDAYS)[number];
export type SnoozeDay = "today" | "tomorrow" | SnoozeWeekday;

export type SnoozeOption =
  | { readonly kind: "after"; readonly minutes: number }
  /** `minutes` count from local midnight; a weekday is the next one after today. */
  | { readonly kind: "at"; readonly day: SnoozeDay; readonly minutes: number };

export const MAX_SNOOZE_OPTIONS = 6;
export const MINUTES_PER_HOUR = 60;
export const MINUTES_PER_DAY = 24 * MINUTES_PER_HOUR;
/** The furthest ahead a snooze may return; Core refuses anything later. */
export const MAX_SNOOZE_DAYS = 366;
export const MAX_SNOOZE_MINUTES = MAX_SNOOZE_DAYS * MINUTES_PER_DAY;

export type SnoozeUnit = "minutes" | "hours" | "days";

/** Reads a length in the largest unit that keeps it whole: 90 minutes, 3 hours, 2 days. */
export function splitSnoozeMinutes(minutes: number): {
  readonly count: number;
  readonly unit: SnoozeUnit;
} {
  if (minutes % MINUTES_PER_DAY === 0) return { count: minutes / MINUTES_PER_DAY, unit: "days" };
  if (minutes % MINUTES_PER_HOUR === 0) return { count: minutes / MINUTES_PER_HOUR, unit: "hours" };
  return { count: minutes, unit: "minutes" };
}

const UNIT_MINUTES = { m: 1, h: MINUTES_PER_HOUR, d: MINUTES_PER_DAY } as const;

/** Writes an option as settings keep it: `1h`, `90m`, `tomorrow 9:00`. */
export function formatSnoozeOption(option: SnoozeOption): string {
  if (option.kind === "after") {
    const { count, unit } = splitSnoozeMinutes(option.minutes);
    return `${count}${unit[0]}`;
  }
  const minute = String(option.minutes % MINUTES_PER_HOUR).padStart(2, "0");
  return `${option.day} ${Math.floor(option.minutes / MINUTES_PER_HOUR)}:${minute}`;
}

const isSnoozeDay = (day: string): day is SnoozeDay =>
  day === "today" || day === "tomorrow" || SNOOZE_WEEKDAYS.some((weekday) => weekday === day);

export function parseSnoozeOption(text: string): SnoozeOption | null {
  const after = /^(\d{1,6})([mhd])$/u.exec(text);
  if (after) {
    const minutes = Number(after[1]) * UNIT_MINUTES[after[2] as keyof typeof UNIT_MINUTES];
    return minutes > 0 && minutes <= MAX_SNOOZE_MINUTES ? { kind: "after", minutes } : null;
  }
  const at = /^([a-z]+) (\d{1,2}):(\d{2})$/u.exec(text);
  const [day, hour, minute] = [at?.[1] ?? "", Number(at?.[2]), Number(at?.[3])];
  if (!isSnoozeDay(day) || !(hour < 24) || !(minute < 60)) return null;
  return { kind: "at", day, minutes: hour * MINUTES_PER_HOUR + minute };
}

export const DEFAULT_SNOOZE_OPTIONS: readonly string[] = [
  "1h",
  "3h",
  "today 18:00",
  "tomorrow 9:00",
  "monday 9:00",
];

export const SnoozeOptionsSchema = z
  .array(
    z.string().transform((text, context) => {
      const option = parseSnoozeOption(text);
      if (option) return formatSnoozeOption(option);
      context.addIssue({ code: "custom", message: "Not a snooze option" });
      return z.NEVER;
    }),
  )
  .max(MAX_SNOOZE_OPTIONS);

/** The options in a list that read, for a list another version may have written. */
export const parseSnoozeOptions = (texts: readonly string[]): readonly SnoozeOption[] =>
  texts.flatMap((text) => parseSnoozeOption(text) ?? []);

/** The last whole minute a snooze set at `now` may end. */
export const latestSnoozeInstant = (now: Date): Date =>
  new Date(Math.floor(now.getTime() / 60_000 + MAX_SNOOZE_MINUTES) * 60_000);

/** Adds a length of time: days keep the time of day, and anything shorter is elapsed time. */
export function addSnoozeMinutes(now: Date, minutes: number): Date {
  const days = Math.floor(minutes / MINUTES_PER_DAY);
  const start = new Date(now);
  start.setDate(start.getDate() + days);
  // Round elapsed time so a repeated local hour keeps its original offset.
  const target = start.getTime() + (minutes - days * MINUTES_PER_DAY) * 60_000;
  const rounded = Math.ceil(target / 60_000) * 60_000;
  return new Date(Math.min(rounded, latestSnoozeInstant(now).getTime()));
}

/** A morning snooze never lands sooner than this. */
const MIN_MORNING_LEAD_MS = 3 * 60 * 60 * 1000;
/** Until this hour the day has not begun, so tomorrow's morning is the one about to come. */
const SMALL_HOURS_END = 6;
const NOON = 12 * MINUTES_PER_HOUR;

function atLocalTime(now: Date, days: number, minutes: number): Date {
  return new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + days,
    Math.floor(minutes / MINUTES_PER_HOUR),
    minutes % MINUTES_PER_HOUR,
  );
}

/** When an option chosen at `now` ends, on the local clock; a time today may have passed. */
export function resolveSnoozeOption(option: SnoozeOption, now: Date): Date {
  if (option.kind === "after") return addSnoozeMinutes(now, option.minutes);
  if (option.day === "today") return atLocalTime(now, 0, option.minutes);
  if (option.day === "tomorrow") {
    const today = atLocalTime(now, 0, option.minutes);
    const morningAhead =
      option.minutes < NOON &&
      now.getHours() < SMALL_HOURS_END &&
      today.getTime() - now.getTime() >= MIN_MORNING_LEAD_MS;
    return morningAhead ? today : atLocalTime(now, 1, option.minutes);
  }
  const days = (SNOOZE_WEEKDAYS.indexOf(option.day) - now.getDay() + 7) % 7 || 7;
  return atLocalTime(now, days, option.minutes);
}

export interface OfferedSnoozeOption {
  readonly option: SnoozeOption;
  readonly at: Date;
}

/** The options a menu offers at `now`, soonest first: a passed time or a repeated one is left out. */
export function offerSnoozeOptions(
  options: readonly SnoozeOption[],
  now: Date,
): readonly OfferedSnoozeOption[] {
  const seen = new Set<number>();
  return options
    .map((option) => ({ option, at: resolveSnoozeOption(option, now) }))
    .sort((left, right) => left.at.getTime() - right.at.getTime())
    .filter(({ at }) => {
      if (at <= now || seen.has(at.getTime())) return false;
      seen.add(at.getTime());
      return true;
    });
}
