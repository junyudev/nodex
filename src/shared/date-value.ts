import {
  allDaySlot,
  DAY_MINUTES,
  dayNumber,
  dayText,
  instantOf,
  isAllDaySlot,
  slotEnd,
  slotStart,
  timedSlot,
  wallMinutes,
  wallTime,
  type ScheduleSlot,
} from "./page-schedule";

/** A Date Property value on the reader's clock. */
export interface DateValue {
  readonly slot: ScheduleSlot;
  /** Whether the value names its end. One without an end is a day or a moment. */
  readonly ended: boolean;
}

/** How long a value that names only a moment looks on a calendar. */
const MOMENT_MINUTES = 30;
const DEFAULT_MINUTES = 60;

const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const CLOCK = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/u;
const INSTANT =
  /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,9})?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/u;

/** A due date is always a whole day; every other Date Property may carry a time and an end. */
export const isDayOnly = (propertyId: string): boolean => propertyId === "due_date";

/** Days since 1970-01-01 of a `YYYY-MM-DD` day that exists. */
export const parseDay = (text: string): number | null => {
  const day = DAY.test(text) ? dayNumber(text) : Number.NaN;
  return Number.isFinite(day) && dayText(day) === text ? day : null;
};

const wall = (text: string): number | null => {
  if (parseDay(text.slice(0, 10)) === null) return null;
  if (CLOCK.test(text)) return wallMinutes(text);
  return INSTANT.test(text) ? wallTime(new Date(text)) : null;
};

/**
 * Reads a day (`2026-03-02`), a time on the reader's clock (`2026-03-02T09:30`) or an instant
 * (`2026-03-02T01:30:00.000Z`), alone or as a range `START/END`. The last day of an all-day range
 * is part of it.
 */
export const parseDateValue = (value: unknown): DateValue | null => {
  if (typeof value !== "string") return null;
  const [from = "", to, ...rest] = value.split("/");
  if (rest.length > 0) return null;
  const first = parseDay(from);
  if (first !== null) {
    const last = to === undefined ? first : parseDay(to);
    if (last === null || last < first) return null;
    return { slot: allDaySlot(first, last - first + 1), ended: last > first };
  }
  const start = wall(from);
  const end = to === undefined ? null : wall(to);
  if (start === null || (to !== undefined && (end === null || end < start))) return null;
  return {
    slot: timedSlot(start, end === null ? MOMENT_MINUTES : Math.max(1, end - start)),
    ended: end !== null,
  };
};

/** The text a Date Property stores. A time is written as the instant it names. */
export const dateValueText = ({ slot, ended }: DateValue): string => {
  if (isAllDaySlot(slot)) {
    const last = dayText(dayNumber(slot.start) + slot.length - 1);
    return last === slot.start ? slot.start : `${slot.start}/${last}`;
  }
  const instant = (minutes: number) => instantOf(minutes).toISOString();
  return ended ? `${instant(slotStart(slot))}/${instant(slotEnd(slot))}` : instant(slotStart(slot));
};

const dayOf = (minutes: number): number => Math.floor(minutes / DAY_MINUTES);

/** The slot that written text names. Core says what is wrong with text that names none. */
export const writtenSlot = (text: string): ScheduleSlot =>
  parseDateValue(text)?.slot ?? { start: text, length: 1 };

export const firstDay = ({ slot }: DateValue): number => dayOf(slotStart(slot));
/** The last day the value reaches. One that ends at midnight ends with the day before. */
export const lastDay = ({ slot }: DateValue): number => dayOf(slotEnd(slot) - 1);

const days = (first: number, last: number): DateValue => ({
  slot: allDaySlot(first, last - first + 1),
  ended: last > first,
});
const range = (start: number, end: number): DateValue => ({
  slot: timedSlot(start, end - start),
  ended: true,
});
const moment = (start: number): DateValue => ({
  slot: timedSlot(start, MOMENT_MINUTES),
  ended: false,
});

/** The value on another day, at the same time and as long as before. */
export const startingOn = (value: DateValue | null, day: number): DateValue => {
  if (!value) return days(day, day);
  const { slot, ended } = value;
  return isAllDaySlot(slot)
    ? days(day, day + slot.length - 1)
    : {
        slot: timedSlot(slotStart(slot) + (day - firstDay(value)) * DAY_MINUTES, slot.length),
        ended,
      };
};

/** The value lasting through another day, or `null` when that would end it before it starts. */
export const endingOn = (value: DateValue, day: number): DateValue | null => {
  if (isAllDaySlot(value.slot)) return day < firstDay(value) ? null : days(firstDay(value), day);
  const start = slotStart(value.slot);
  const end = slotEnd(value.slot) + (day - lastDay(value)) * DAY_MINUTES;
  return end > start ? range(start, end) : null;
};

/** The value at another time of day, as long as before. */
export const startingAt = ({ slot, ended }: DateValue, start: number): DateValue => ({
  slot: timedSlot(start, slot.length),
  ended,
});

export const endingAt = ({ slot }: DateValue, end: number): DateValue =>
  range(slotStart(slot), end);

/** The value with an end to set, or with its start alone. */
export const withEnd = (value: DateValue, ended: boolean): DateValue => {
  const first = firstDay(value);
  if (isAllDaySlot(value.slot)) return days(first, ended ? first + 1 : first);
  const start = slotStart(value.slot);
  return ended ? range(start, start + DEFAULT_MINUTES) : moment(start);
};

/** The value starting at `start` on its first day, or on whole days when that is `null`. */
export const withTime = (value: DateValue, start: number | null): DateValue => {
  const first = firstDay(value);
  const last = lastDay(value);
  if (start === null) return days(first, value.ended ? last : first);
  return value.ended
    ? range(start, start + (last - first) * DAY_MINUTES + DEFAULT_MINUTES)
    : moment(start);
};

/** The value a calendar leaves behind: a moment that only moved stays one, the rest has an end. */
export const placedValue = (slot: ScheduleSlot, before: DateValue | null): DateValue => {
  if (isAllDaySlot(slot)) return { slot, ended: slot.length > 1 };
  const stillMoment =
    before !== null &&
    !before.ended &&
    !isAllDaySlot(before.slot) &&
    before.slot.length === slot.length;
  return { slot, ended: !stillMoment };
};
