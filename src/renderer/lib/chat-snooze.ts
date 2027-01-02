import {
  offerSnoozeOptions,
  resolveSnoozeOption,
  formatSnoozeOption,
  splitSnoozeMinutes,
  type OfferedSnoozeOption,
  type SnoozeOption,
  type SnoozeUnit,
} from "@nodex/mobile-protocol/snooze-options";
import { getIntl, type IntlShape, type MessageDescriptor } from "@/lib/i18n";
import {
  compareSnoozeEnds,
  snoozeEndsAt,
  type ChatSnooze,
  type ChatSnoozeRequest,
} from "../../shared/chat-snooze";

/**
 * A snooze sets a chat, a message or a Turn aside until a chosen time, or until its person wakes
 * it. Every surface that offers one, or says when one ends, reads this module, so the choices and
 * their wording stay identical.
 */

/** When a snooze ends: an ISO 8601 UTC instant, or null when only its person ends it. */
export type SnoozeEnd = ChatSnooze["until"];

export interface SnoozeChoice {
  /** The option as settings keep it, such as `tomorrow 9:00`. */
  readonly id: string;
  /** The choice alone, for a menu that shows the time beside it: "Tomorrow". */
  readonly name: string;
  /** Names the choice and, for a time of day, the time: "Tomorrow, 9:00 AM". */
  readonly label: string;
  /** The shortest name, for a row of choices that names each time on hover: "1h". */
  readonly brief: string;
  /** When the item comes back, as that menu shows it: "9:00 AM". */
  readonly when: string;
  /** The instant it comes back, as an ISO 8601 UTC string. */
  readonly until: string;
}

/** The two choices that follow a person's own options wherever a chat can be snoozed. */
export const SNOOZE_UNTIL_WOKEN: MessageDescriptor = {
  id: "shared.snoozeMenu.untilWoken",
  defaultMessage: "Until I wake it",
};
export const SNOOZE_CUSTOM: MessageDescriptor = {
  id: "shared.snoozeMenu.snoozeUntilEllipsis",
  defaultMessage: "Snooze until…",
};
/** Names what picks any other time, and what edits the person's own options. */
export const SNOOZE_CUSTOM_TITLE: MessageDescriptor = {
  id: "shared.snoozeMenu.customTitle",
  defaultMessage: "Snooze until",
};
export const SNOOZE_OPTIONS_TITLE: MessageDescriptor = {
  id: "shared.snoozeOptions.title",
  defaultMessage: "Snooze options",
};

const MINUTE_MS = 60_000;

function isSameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function isNextLocalDay(day: Date, now: Date): boolean {
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  return isSameLocalDay(day, tomorrow);
}

export function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function startOfNextLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
}

/** Calendar days from `now`'s day to `date`'s, in local time: 0 today, 1 tomorrow, -1 yesterday. */
export function localDayDistance(date: Date, now: Date): number {
  return Math.round(
    (startOfLocalDay(date).getTime() - startOfLocalDay(now).getTime()) / 86_400_000,
  );
}

function formatTime(date: Date, locale?: string): string {
  return new Intl.DateTimeFormat(locale ?? getIntl().locale, {
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

/** A length of time in one unit: "3 hours". */
export function formatSnoozeAmount(
  count: number,
  unit: SnoozeUnit,
  intl: IntlShape = getIntl(),
): string {
  switch (unit) {
    case "minutes":
      return intl.formatMessage(
        {
          id: "lib.chatSnooze.minutes",
          defaultMessage: "{count, plural, one {# minute} other {# minutes}}",
        },
        { count },
      );
    case "hours":
      return intl.formatMessage(
        {
          id: "lib.chatSnooze.hours",
          defaultMessage: "{count, plural, one {# hour} other {# hours}}",
        },
        { count },
      );
    case "days":
      return intl.formatMessage(
        {
          id: "lib.chatSnooze.days",
          defaultMessage: "{count, plural, one {# day} other {# days}}",
        },
        { count },
      );
  }
}

const COMPACT_UNITS: Readonly<Record<SnoozeUnit, string>> = { minutes: "m", hours: "h", days: "d" };

/** The same length in the least space, read alike in every language: "3h". */
const formatCompactAmount = (count: number, unit: SnoozeUnit): string =>
  `${count}${COMPACT_UNITS[unit]}`;

const inAmount = (amount: string): string =>
  getIntl().formatMessage(
    { id: "lib.chatSnooze.inAmount", defaultMessage: "In {amount}" },
    { amount },
  );

const NOON_HOUR = 12;

/** The part of today a time falls in, as a full name and as a brief one. */
function todayNames(at: Date): { readonly name: string; readonly brief: string } {
  const intl = getIntl();
  const hour = at.getHours();
  if (hour < NOON_HOUR)
    return {
      name: intl.formatMessage({
        id: "lib.chatSnooze.thisMorningName",
        defaultMessage: "This morning",
      }),
      brief: intl.formatMessage({ id: "lib.chatSnooze.morning", defaultMessage: "Morning" }),
    };
  if (hour < 13)
    return {
      name: intl.formatMessage({ id: "lib.chatSnooze.thisNoonName", defaultMessage: "Midday" }),
      brief: intl.formatMessage({ id: "lib.chatSnooze.noon", defaultMessage: "Midday" }),
    };
  if (hour < 17)
    return {
      name: intl.formatMessage({
        id: "lib.chatSnooze.thisAfternoonName",
        defaultMessage: "This afternoon",
      }),
      brief: intl.formatMessage({ id: "lib.chatSnooze.afternoon", defaultMessage: "Afternoon" }),
    };
  if (hour < 19)
    return {
      name: intl.formatMessage({
        id: "lib.chatSnooze.thisEveningName",
        defaultMessage: "This evening",
      }),
      brief: intl.formatMessage({ id: "lib.chatSnooze.evening", defaultMessage: "Evening" }),
    };
  return {
    name: intl.formatMessage({ id: "lib.chatSnooze.tonightName", defaultMessage: "Tonight" }),
    brief: intl.formatMessage({ id: "lib.chatSnooze.night", defaultMessage: "Tonight" }),
  };
}

/** What an option is called when it ends at `at`; people never type these names. */
export function nameSnoozeOption(
  { option, at }: OfferedSnoozeOption,
  now: Date,
  locale = getIntl().locale,
): { readonly name: string; readonly brief: string } {
  if (option.kind === "after") {
    const { count, unit } = splitSnoozeMinutes(option.minutes);
    return {
      name: inAmount(formatSnoozeAmount(count, unit)),
      brief: formatCompactAmount(count, unit),
    };
  }
  // In the small hours, tomorrow's morning is the one about to come.
  if (option.day === "today" || (option.day === "tomorrow" && isSameLocalDay(at, now)))
    return todayNames(at);
  if (option.day === "tomorrow") {
    const tomorrow = getIntl().formatMessage({
      id: "lib.chatSnooze.tomorrowName",
      defaultMessage: "Tomorrow",
    });
    return { name: tomorrow, brief: tomorrow };
  }
  const weekday = (style: "long" | "short") =>
    new Intl.DateTimeFormat(locale, { weekday: style }).format(at);
  return { name: weekday(locale.startsWith("zh") ? "short" : "long"), brief: weekday("short") };
}

/** A name with its time of day: "Tomorrow, 9:00 AM". */
const nameAtTime = (name: string, time: string): string =>
  getIntl().formatMessage(
    { id: "lib.chatSnooze.nameAtTime", defaultMessage: "{name}, {time}" },
    { name, time },
  );

/** The person's own options as a menu offers them at `now`, soonest first. */
export function snoozeChoices(
  options: readonly SnoozeOption[],
  now: Date,
  locale = getIntl().locale,
): readonly SnoozeChoice[] {
  const named = offerSnoozeOptions(options, now).map((offered) => ({
    ...offered,
    ...nameSnoozeOption(offered, now, locale),
    time: formatTime(offered.at, locale),
  }));
  return named.map(({ option, at, name, brief, time }) => {
    const repeated = named.filter((other) => other.brief === brief).length > 1;
    return {
      id: formatSnoozeOption(option),
      name,
      label: option.kind === "after" ? name : nameAtTime(name, time),
      brief: repeated ? `${brief} ${time}` : brief,
      when:
        option.kind === "after" && localDayDistance(at, now) > 1
          ? `${formatDay(at, now, locale)} ${time}`
          : time,
      until: at.toISOString(),
    };
  });
}

/** Options in the order they return, with a time that has passed today at the end. */
export function sortSnoozeOptions(
  options: readonly SnoozeOption[],
  now: Date,
): readonly OfferedSnoozeOption[] {
  const endsAt = ({ at }: OfferedSnoozeOption): number =>
    at > now ? at.getTime() : Number.MAX_SAFE_INTEGER;
  return options
    .map((option) => ({ option, at: resolveSnoozeOption(option, now) }))
    .toSorted((left, right) => endsAt(left) - endsAt(right));
}

/** All of a person's options in one line, or what menus offer without any. */
export function describeSnoozeOptions(
  options: readonly SnoozeOption[],
  now: Date,
  locale = getIntl().locale,
): string {
  if (options.length === 0)
    return getIntl().formatMessage({
      id: "shared.snoozeOptions.empty",
      defaultMessage: "Menus offer only “Until I wake it” and “Snooze until…”.",
    });
  return sortSnoozeOptions(options, now)
    .map((offered) => {
      const { name } = nameSnoozeOption(offered, now, locale);
      return offered.option.kind === "after"
        ? name
        : nameAtTime(name, formatTime(offered.at, locale));
    })
    .join(" · ");
}

function formatDay(date: Date, now: Date, locale: string, weekday?: "short"): string {
  return new Intl.DateTimeFormat(locale, {
    weekday,
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" as const }),
  }).format(date);
}

/** A picked return day: "Tomorrow, Dec 30", "Fri, Jan 1". */
export function formatSnoozeDay(day: Date, now: Date, locale = getIntl().locale): string {
  const intl = getIntl();
  const distance = localDayDistance(day, now);
  if (distance > 1) return formatDay(day, now, locale, "short");
  const date = formatDay(day, now, locale);
  return distance === 1
    ? intl.formatMessage(
        { id: "lib.chatSnooze.tomorrowDate", defaultMessage: "Tomorrow, {date}" },
        { date },
      )
    : intl.formatMessage(
        { id: "lib.chatSnooze.todayDate", defaultMessage: "Today, {date}" },
        { date },
      );
}

/** A return this close names its time even past midnight, as a late three-hour length does. */
const CLOCK_WINDOW_MS = 6 * 60 * MINUTE_MS;

/** The moment a length ends at, by the nearest thing that tells it apart: a time, then a day. */
function formatNearestReturn(at: Date, now: Date, locale: string): string {
  const days = localDayDistance(at, now);
  if (days <= 0 || at.getTime() - now.getTime() <= CLOCK_WINDOW_MS) return formatTime(at, locale);
  if (days === 1)
    return getIntl().formatMessage({
      id: "lib.chatSnooze.tomorrowName",
      defaultMessage: "Tomorrow",
    });
  if (days < 7) return new Intl.DateTimeFormat(locale, { weekday: "short" }).format(at);
  return formatDay(at, now, locale);
}

/**
 * What an option's own words leave out: the moment a length ends at, the part of today a time falls
 * in, or the date behind "Tomorrow" and a weekday.
 */
export function noteSnoozeOption(
  offered: OfferedSnoozeOption,
  now: Date,
  locale = getIntl().locale,
): string | null {
  const { option, at } = offered;
  if (option.kind === "after") return formatNearestReturn(at, now, locale);
  return option.day === "today"
    ? nameSnoozeOption(offered, now, locale).brief
    : // Always within the week, so the year goes without saying.
      new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(at);
}

/** Whether a return reads in days. The day clocks go back lasts 25 hours, and its last is still today. */
const isDaysAway = (at: Date, now: Date, minutes: number): boolean =>
  minutes >= 24 * 60 && localDayDistance(at, now) > 0;

/** How far off a return is, to the minute within a day and in calendar days after it. */
function formatSnoozeDistance(at: Date, now: Date): string {
  const minutes = Math.round((at.getTime() - now.getTime()) / MINUTE_MS);
  if (minutes < 60) return formatSnoozeAmount(minutes, "minutes");
  if (isDaysAway(at, now, minutes)) return formatSnoozeAmount(localDayDistance(at, now), "days");
  const hours = Math.floor(minutes / 60);
  return minutes % 60 === 0
    ? formatSnoozeAmount(hours, "hours")
    : getIntl().formatMessage(
        {
          id: "lib.chatSnooze.hoursAndMinutes",
          defaultMessage: "{hours, plural, one {# hour} other {# hours}} {minutes} min",
        },
        { hours, minutes: minutes % 60 },
      );
}

/** "In 3 days", beside a return time that was typed. */
export const describeSnoozeDistance = (at: Date, now: Date): string =>
  inAmount(formatSnoozeDistance(at, now));

/** "Returns in 3 days", under a return date that was picked. */
export const describeReturnDistance = (at: Date, now: Date): string =>
  getIntl().formatMessage(
    { id: "lib.chatSnooze.returnsIn", defaultMessage: "Returns in {amount}" },
    { amount: formatSnoozeDistance(at, now) },
  );

/** "Returns tomorrow at 9:00 AM", wherever a set snooze is described or changed. */
export const describeSnoozeReturn = (until: SnoozeEnd, now: Date, locale?: string): string =>
  until === null
    ? getIntl().formatMessage({
        id: "lib.chatSnooze.noReturnTime",
        defaultMessage: "No return time",
      })
    : getIntl().formatMessage(
        { id: "lib.chatSnooze.returnsAt", defaultMessage: "Returns {time}" },
        { time: formatChatSnoozeTime(until, now, locale) },
      );

/**
 * How long a snooze still lasts, in the one unit that says enough: minutes within the hour, hours
 * within the day, then calendar days, so "2 days" is always the day after tomorrow. A part of an
 * hour counts as a whole one, so three hours read as three until one has passed; the seconds a
 * return is rounded up by do not count, or three hours would begin as four.
 */
function measureSnoozeRemaining(
  at: number,
  now: Date,
): { readonly count: number; readonly unit: SnoozeUnit } {
  const minutes = Math.max(1, Math.ceil((at - now.getTime()) / MINUTE_MS));
  if (minutes < 60) return { count: minutes, unit: "minutes" };
  if (isDaysAway(new Date(at), now, minutes))
    return { count: localDayDistance(new Date(at), now), unit: "days" };
  return { count: Math.ceil((minutes - 1) / 60), unit: "hours" };
}

/** When what is left of a snooze next reads differently. */
function snoozeRemainingChangesAt(at: number, now: Date): number {
  const { count, unit } = measureSnoozeRemaining(at, now);
  const whenLeft = (minutes: number): number => at - minutes * MINUTE_MS;
  if (unit === "minutes") return whenLeft(count - 1);
  if (unit === "hours") return whenLeft(count === 1 ? 59 : (count - 1) * 60 + 1);
  return Math.min(startOfNextLocalDay(now), whenLeft(24 * 60 - 1));
}

/** How long a snooze still lasts, for a sentence; the exact time is a hover away. */
export function formatSnoozeRemaining(until: string, now: Date, intl?: IntlShape): string {
  const { count, unit } = measureSnoozeRemaining(Date.parse(until), now);
  return formatSnoozeAmount(count, unit, intl);
}

/** How long ago something happened, floored to one unit; null within the last minute. */
export function formatSnoozeElapsed(at: number, now: Date, intl?: IntlShape): string | null {
  const minutes = Math.floor((now.getTime() - at) / MINUTE_MS);
  if (minutes < 1) return null;
  if (minutes < 60) return formatSnoozeAmount(minutes, "minutes", intl);
  if (minutes < 24 * 60) return formatSnoozeAmount(Math.floor(minutes / 60), "hours", intl);
  return formatSnoozeAmount(Math.floor(minutes / (24 * 60)), "days", intl);
}

const untilWoken = (): string =>
  getIntl().formatMessage({
    id: "lib.chatSnooze.untilWoken",
    defaultMessage: "Snoozed until you wake it",
  });

/** When a pending snooze fires, relative to `now`: "today at 4:12 PM", "tomorrow at 9:00 AM". */
export function formatChatSnoozeTime(
  snoozedUntil: string,
  now: Date,
  locale?: string,
): string | null {
  const at = new Date(snoozedUntil);
  if (!Number.isFinite(at.getTime())) return null;
  const time = formatTime(at, locale);
  if (isSameLocalDay(at, now))
    return getIntl().formatMessage(
      { id: "lib.chatSnooze.today", defaultMessage: "today at {time}" },
      { time },
    );
  if (isNextLocalDay(at, now))
    return getIntl().formatMessage(
      { id: "lib.chatSnooze.tomorrow", defaultMessage: "tomorrow at {time}" },
      { time },
    );
  const date = formatDay(at, now, locale ?? getIntl().locale, "short");
  return getIntl().formatMessage(
    { id: "lib.chatSnooze.dateAtTime", defaultMessage: "{date} at {time}" },
    { date, time },
  );
}

/** Confirms a snooze the person just set: "Snoozed until tomorrow at 9:00 AM". */
export function formatChatSnoozeConfirmation(until: SnoozeEnd, now: Date, locale?: string): string {
  if (until === null) return untilWoken();
  const time = formatChatSnoozeTime(until, now, locale);
  return time
    ? getIntl().formatMessage(
        { id: "lib.chatSnooze.setFor", defaultMessage: "Snoozed until {time}" },
        { time },
      )
    : getIntl().formatMessage({ id: "lib.chatSnooze.set", defaultMessage: "Snoozed" });
}

/**
 * Names a pending snooze's time without reference to now, for text that may outlive the moment
 * it was rendered, such as a row's accessible description: "Snoozed until Tue, Nov 3, 9:00 AM".
 */
export function describeChatSnoozeAbsolute(until: SnoozeEnd, locale?: string): string {
  if (until === null) return untilWoken();
  const at = new Date(until);
  if (!Number.isFinite(at.getTime()))
    return getIntl().formatMessage({ id: "lib.chatSnooze.set", defaultMessage: "Snoozed" });
  const when = new Intl.DateTimeFormat(locale ?? getIntl().locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(at);
  return getIntl().formatMessage(
    { id: "lib.chatSnooze.absoluteTime", defaultMessage: "Snoozed until {when}" },
    { when },
  );
}

/** Describes a pending snooze relative to `now`, for menus and hover cards. */
export function describeChatSnooze(until: SnoozeEnd, now: Date, locale?: string): string {
  if (until === null) return untilWoken();
  const at = new Date(until);
  if (!Number.isFinite(at.getTime()) || at.getTime() <= now.getTime())
    return getIntl().formatMessage({ id: "lib.chatSnooze.due", defaultMessage: "Snooze ended" });
  return getIntl().formatMessage(
    { id: "lib.chatSnooze.relativeTime", defaultMessage: "Snoozed until {time}" },
    { time: formatChatSnoozeTime(until, now, locale) },
  );
}

/**
 * How far off a snoozed chat's return is. One back by the end of tomorrow is `soon`: its person
 * meets it again within a day. Anything after that, or without a return time, is `later` and steps
 * back until it nears.
 */
export type SnoozeHorizon = "soon" | "later";

export function resolveSnoozeHorizon(until: SnoozeEnd, now: Date): SnoozeHorizon {
  if (until === null) return "later";
  const at = new Date(until);
  return Number.isFinite(at.getTime()) && localDayDistance(at, now) > 1 ? "later" : "soon";
}

/** What a list shows for a chat that waits for its person: no time brings it back. */
export const NO_RETURN_LABEL = "∞";

/**
 * How long until a snoozed chat returns, short enough for a row's trailing edge: "42m", "3h", "6d".
 * The exact time is in the row's description and its hover card.
 */
export function formatSnoozeWakeLabel(until: SnoozeEnd, now: Date): string | null {
  if (until === null) return NO_RETURN_LABEL;
  const at = Date.parse(until);
  if (!Number.isFinite(at)) return null;
  const { count, unit } = measureSnoozeRemaining(at, now);
  return formatCompactAmount(count, unit);
}

/** What the Snoozed lane says about its chats at one moment. */
export interface SnoozedLanePresentation {
  /** When each chat returns, as its row says it, by chat id. */
  readonly wakeLabels: ReadonlyMap<string, string>;
  /** The chats returning after tomorrow; their rows step back. */
  readonly later: ReadonlySet<string>;
  /**
   * Where the fold begins: after the last chat returning soon, so a held lane that lists a later
   * chat above a sooner one never folds the sooner one. Null when the fold would hide nothing.
   */
  readonly fold: {
    readonly from: number;
    /** The chats it hides; the chat on screen always shows. */
    readonly count: number;
    /** How long until the hidden chats return, from the first to the last: "6d – ∞". */
    readonly range: string | null;
  } | null;
  /** The next moment any row reads differently, or null while none will. */
  readonly nextChangeAt: number | null;
}

/** Reads the Snoozed lane in the order it shows at `now`; `shownId` is the chat on screen. */
export function presentSnoozedLane(
  chats: readonly { readonly id: string; readonly snooze: ChatSnoozeRequest | null }[],
  now: Date,
  shownId: string | null = null,
): SnoozedLanePresentation {
  const wakeLabels = new Map<string, string>();
  const later = new Set<string>();
  const changes: number[] = [];
  let lastSoon = -1;
  chats.forEach((chat, index) => {
    if (!chat.snooze || resolveSnoozeHorizon(chat.snooze.until, now) === "soon") lastSoon = index;
    else later.add(chat.id);
    if (!chat.snooze) return;
    const label = formatSnoozeWakeLabel(chat.snooze.until, now);
    if (label) wakeLabels.set(chat.id, label);
    const endsAt = snoozeEndsAt(chat.snooze);
    if (!Number.isFinite(endsAt)) return;
    changes.push(snoozeRemainingChangesAt(endsAt, now));
    // A chat comes near as a day turns, which its label may not show: some days last 23 hours.
    if (later.has(chat.id)) changes.push(startOfNextLocalDay(now));
  });
  const upcoming = changes.filter((at) => at > now.getTime());
  const from = lastSoon + 1;
  const hidden = chats.slice(from).filter((chat) => chat.id !== shownId && chat.snooze);
  const returns = hidden
    .toSorted((left, right) => compareSnoozeEnds(left.snooze, right.snooze))
    .flatMap((chat) => wakeLabels.get(chat.id) ?? []);
  const [first] = returns;
  const last = returns.at(-1);
  const range =
    first === undefined || last === undefined
      ? null
      : first === last
        ? first
        : getIntl().formatMessage(
            { id: "lib.chatSnooze.wakeRange", defaultMessage: "{first} – {last}" },
            { first, last },
          );
  return {
    wakeLabels,
    later,
    fold: hidden.length > 0 ? { from, count: hidden.length, range } : null,
    nextChangeAt: upcoming.length > 0 ? Math.min(...upcoming) : null,
  };
}
