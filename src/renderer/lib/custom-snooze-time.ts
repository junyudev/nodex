import { casual as english, type Chrono, type ParsedResult } from "chrono-node/en";
import { casual as chinese } from "chrono-node/zh";
import {
  addSnoozeMinutes,
  latestSnoozeInstant,
  MAX_SNOOZE_MINUTES,
  MINUTES_PER_DAY,
  MINUTES_PER_HOUR,
  resolveSnoozeOption,
  type SnoozeUnit,
} from "@nodex/mobile-protocol/snooze-options";
import { localDayDistance, startOfLocalDay } from "./chat-snooze";
import type { SnoozeMode } from "./snooze-options";

export interface SnoozeDraft {
  /** The local calendar day, at local midnight. */
  readonly day: Date;
  /** Minutes after local midnight, 0..1439. */
  readonly minutes: number;
}

export interface SnoozeLength {
  /** As typed: a decimal number, or anything else while it is being written. */
  readonly count: string;
  readonly unit: SnoozeUnit;
}

/** A custom snooze is picked as a return date or as a length; only the shown one counts. */
export interface CustomSnooze {
  readonly mode: SnoozeMode;
  readonly draft: SnoozeDraft;
  readonly length: SnoozeLength;
  /** The side the person last changed; the other one is derived from it when they switch. */
  readonly edited: SnoozeMode | null;
}

export const SNOOZE_SLOT_STEP_MINUTES = 30;

const NOON_MINUTES = 12 * MINUTES_PER_HOUR;
const MORNING_MINUTES = 9 * MINUTES_PER_HOUR;
const MINUTE_MS = 60_000;
const DEFAULT_LENGTH: SnoozeLength = { count: "2", unit: "hours" };
const SLOT_MINUTES = Array.from(
  { length: MINUTES_PER_DAY / SNOOZE_SLOT_STEP_MINUTES },
  (_, index) => index * SNOOZE_SLOT_STEP_MINUTES,
);
const UNIT_MINUTES: Readonly<Record<SnoozeUnit, number>> = {
  minutes: 1,
  hours: MINUTES_PER_HOUR,
  days: MINUTES_PER_DAY,
};

function localMinutes(date: Date): number {
  return date.getHours() * MINUTES_PER_HOUR + date.getMinutes();
}

function draftFromInstant(instant: Date): SnoozeDraft {
  return { day: startOfLocalDay(instant), minutes: localMinutes(instant) };
}

/** The instant a draft names, using the platform's local time zone. */
export function snoozeDraftInstant(draft: SnoozeDraft): Date {
  const { day, minutes } = draft;
  return new Date(
    day.getFullYear(),
    day.getMonth(),
    day.getDate(),
    Math.floor(minutes / MINUTES_PER_HOUR),
    minutes % MINUTES_PER_HOUR,
  );
}

const earliestSnoozeInstant = (now: Date): Date =>
  new Date(Math.ceil(now.getTime() / MINUTE_MS + 1) * MINUTE_MS);

const isSelectable = (instant: Date, now: Date): boolean =>
  instant >= earliestSnoozeInstant(now) && instant <= latestSnoozeInstant(now);

/** Starts at the next morning, or at two hours when the person last picked a length. */
export function initialCustomSnooze(mode: SnoozeMode, now: Date): CustomSnooze {
  const morning = resolveSnoozeOption(
    { kind: "at", day: "tomorrow", minutes: MORNING_MINUTES },
    now,
  );
  return { mode, draft: draftFromInstant(morning), length: DEFAULT_LENGTH, edited: null };
}

/** When the shown side ends the snooze; null while its length does not read. */
export function customSnoozeInstant({ mode, draft, length }: CustomSnooze, now: Date): Date | null {
  if (mode === "date") return snoozeDraftInstant(draft);
  const minutes = Number(length.count) * UNIT_MINUTES[length.unit];
  if (!(minutes > 0) || !Number.isFinite(minutes)) return null;
  // Beyond the limit the sum says how far, instead of settling on the last moment allowed.
  return minutes > MAX_SNOOZE_MINUTES
    ? new Date(now.getTime() + minutes * MINUTE_MS)
    : addSnoozeMinutes(now, minutes);
}

export type CustomSnoozeProblem = "missing" | "past" | "far";

export function customSnoozeProblem(instant: Date | null, now: Date): CustomSnoozeProblem | null {
  if (!instant || Number.isNaN(instant.getTime())) return "missing";
  if (instant < earliestSnoozeInstant(now)) return "past";
  return instant > latestSnoozeInstant(now) ? "far" : null;
}

/** A return time as a length that reads well: minutes when near, then hours, then days. */
function lengthUntil(instant: Date, now: Date): SnoozeLength {
  const minutes = (instant.getTime() - now.getTime()) / MINUTE_MS;
  if (minutes < 3 * MINUTES_PER_HOUR)
    return { count: String(Math.max(1, Math.round(minutes))), unit: "minutes" };
  if (minutes < 3 * MINUTES_PER_DAY)
    return { count: String(Math.round(minutes / MINUTES_PER_HOUR)), unit: "hours" };
  return { count: String(localDayDistance(instant, now)), unit: "days" };
}

/**
 * Shows the other side. It takes over what was changed on this one, so looking at the other side
 * and coming back changes nothing, even where a length rounds the time.
 */
export function switchCustomSnooze(state: CustomSnooze, mode: SnoozeMode, now: Date): CustomSnooze {
  if (mode === state.mode) return state;
  const instant = customSnoozeInstant(state, now);
  if (state.edited !== state.mode || !instant || customSnoozeProblem(instant, now))
    return { ...state, mode };
  return mode === "date"
    ? { ...state, mode, draft: draftFromInstant(instant) }
    : { ...state, mode, length: lengthUntil(instant, now) };
}

/** Steps a length by one, never below one. */
export function stepSnoozeLength(length: SnoozeLength, step: 1 | -1): SnoozeLength {
  const next = Math.max(1, (Number(length.count) || 0) + step);
  return { ...length, count: String(Math.round(next * 100) / 100) };
}

/** Keeps the chosen time on another day, or takes the first time that day still offers. */
export function snoozeDraftOnDay(day: Date, minutes: number, now: Date): SnoozeDraft {
  const earliest = draftFromInstant(earliestSnoozeInstant(now));
  const selectedDay = startOfLocalDay(day);
  const draft = { day: selectedDay < earliest.day ? earliest.day : selectedDay, minutes };
  const instant = snoozeDraftInstant(draft);
  if (instant > latestSnoozeInstant(now)) return draftFromInstant(latestSnoozeInstant(now));
  if (isSelectable(instant, now)) return draft;
  const firstSlot = SLOT_MINUTES.find((slot) =>
    isSelectable(snoozeDraftInstant({ day: draft.day, minutes: slot }), now),
  );
  return firstSlot === undefined ? earliest : { day: draft.day, minutes: firstSlot };
}

export interface SnoozeTimeSlot {
  readonly minutes: number;
  readonly label: string;
  readonly disabled: boolean;
}

/** The half hours of a day, with the ones out of reach at `now` disabled. */
export function snoozeTimeSlots(day: Date, now: Date, locale: string): readonly SnoozeTimeSlot[] {
  return SLOT_MINUTES.map((minutes) => ({
    minutes,
    label: formatClockMinutes(minutes, locale),
    disabled: !isSelectable(snoozeDraftInstant({ day, minutes }), now),
  }));
}

/** A time of day as its field shows it. */
export const formatClockMinutes = (minutes: number, locale: string): string =>
  new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(minutes * MINUTE_MS);

/**
 * Reads a time of day as people type one: "1520", "15:20", "9", "3pm", "下午3点". A bare hour up
 * to six is the afternoon, as it is in a phrase. Null when the text names no time, or a day too.
 */
export function parseClockMinutes(text: string, locale: string): number | null {
  // Formatted times put a narrow no-break space before AM and PM.
  const typed = text.normalize("NFKC").replace(/\s+/gu, " ").trim();
  const digits = /^(\d{1,2}):?(\d{2})$/u.exec(typed);
  if (digits) {
    const [hour, minute] = [Number(digits[1]), Number(digits[2])];
    return hour < 24 && minute < 60 ? hour * MINUTES_PER_HOUR + minute : null;
  }
  if (/^\d{1,2}$/u.test(typed)) {
    const hour = Number(typed);
    if (hour >= 24) return null;
    return (hour >= 1 && hour <= 6 ? hour + 12 : hour) * MINUTES_PER_HOUR;
  }
  const noon = new Date(2000, 0, 3, 12);
  const start = parseLocalizedPhrase(typed, noon, locale);
  if (!start?.isCertain("hour") || start.isCertain("day") || start.isCertain("weekday"))
    return null;
  const parsed = parseSnoozePhrase(typed, noon, locale, 0);
  return parsed.kind === "time" && !isRelativeToNow(typed, start, noon, locale)
    ? parsed.draft.minutes
    : null;
}

export type SnoozePhraseResult =
  | { readonly kind: "empty" }
  | { readonly kind: "unreadable" }
  | { readonly kind: "time"; readonly draft: SnoozeDraft };

function parseWholePhrase(
  parser: Chrono,
  phrase: string,
  now: Date,
): ParsedResult["start"] | undefined {
  const [result, ...others] = parser.parse(phrase, now, { forwardDate: true });
  if (others.length > 0 || result?.index !== 0 || result.text !== phrase) return undefined;
  return result.start;
}

function parseLocalizedPhrase(
  phrase: string,
  now: Date,
  locale: string,
): ParsedResult["start"] | undefined {
  return (
    (locale.toLowerCase().startsWith("zh") ? parseWholePhrase(chinese, phrase, now) : undefined) ??
    parseWholePhrase(english, phrase, now)
  );
}

const RELATIVE_PROBE_MS = 60_000;

/**
 * A phrase counted from now, such as "两小时后", moves with the moment it is read; a clock time
 * such as "at 5" stays put. Only a clock time is read as the afternoon.
 */
function isRelativeToNow(
  phrase: string,
  start: ParsedResult["start"],
  now: Date,
  locale: string,
): boolean {
  const later = parseLocalizedPhrase(phrase, new Date(now.getTime() + RELATIVE_PROBE_MS), locale);
  return later?.date().getTime() === start.date().getTime() + RELATIVE_PROBE_MS;
}

export function parseSnoozePhrase(
  text: string,
  now: Date,
  locale: string,
  fallbackMinutes: number,
): SnoozePhraseResult {
  const trimmed = text.trim();
  if (!trimmed) return { kind: "empty" };

  const phrase = trimmed.replace(/[.。]$/u, "").trimEnd();
  const start = parseLocalizedPhrase(phrase, now, locale);
  if (!start) return { kind: "unreadable" };

  const year = start.get("year");
  const month = start.get("month");
  const date = start.get("day");
  if (year === null || month === null || date === null) return { kind: "unreadable" };

  const day = new Date(year, month - 1, date);
  const hour = start.get("hour") ?? 12;
  const minutes = hour * MINUTES_PER_HOUR + (start.get("minute") ?? 0);

  if (start.isCertain("hour")) {
    const assumePm =
      !start.isCertain("meridiem") &&
      hour >= 1 &&
      hour <= 6 &&
      !isRelativeToNow(phrase, start, now, locale);
    if (!assumePm) return { kind: "time", draft: { day, minutes } };

    const pmMinutes = minutes + NOON_MINUTES;
    if (start.isCertain("day") || start.isCertain("weekday")) {
      return { kind: "time", draft: { day, minutes: pmMinutes } };
    }

    // Chrono may have advanced an ambiguous morning time before we interpret it as PM.
    const today = { day: startOfLocalDay(now), minutes: pmMinutes };
    if (snoozeDraftInstant(today) >= earliestSnoozeInstant(now))
      return { kind: "time", draft: today };
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    return { kind: "time", draft: { day: tomorrow, minutes: pmMinutes } };
  }

  // A day-only parse implies either noon or the reference time, depending on the locale and phrase.
  if (minutes === NOON_MINUTES || minutes === localMinutes(now)) {
    return { kind: "time", draft: snoozeDraftOnDay(day, fallbackMinutes, now) };
  }

  return {
    kind: "time",
    draft: { day, minutes: minutes < NOON_MINUTES ? MORNING_MINUTES : minutes },
  };
}
