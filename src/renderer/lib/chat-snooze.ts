import {
  offerSnoozeOptions,
  resolveSnoozeOption,
  formatSnoozeOption,
  splitSnoozeMinutes,
  type OfferedSnoozeOption,
  type SnoozeOption,
  type SnoozeUnit,
} from "@nodex/mobile-protocol/snooze-options";
import { getIntl, type MessageDescriptor } from "@/lib/i18n";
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
  /** The shortest name, for a row of choices that names each time on hover: "1 hour". */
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
export function formatSnoozeAmount(count: number, unit: SnoozeUnit): string {
  const intl = getIntl();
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
    const brief = formatSnoozeAmount(count, unit);
    return { name: inAmount(brief), brief };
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
  if (option.kind === "after") return formatSnoozeWakeLabel(at.toISOString(), now, locale);
  return option.day === "today"
    ? nameSnoozeOption(offered, now, locale).brief
    : // Always within the week, so the year goes without saying.
      new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(at);
}

/** How far off a return is, to the minute within a day and in calendar days after it. */
function formatSnoozeDistance(at: Date, now: Date): string {
  const minutes = Math.round((at.getTime() - now.getTime()) / MINUTE_MS);
  if (minutes < 60) return formatSnoozeAmount(minutes, "minutes");
  if (minutes >= 24 * 60) return formatSnoozeAmount(localDayDistance(at, now), "days");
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

/** How long a snooze still lasts, rounded to one unit; the exact time is a hover away. */
export function formatSnoozeRemaining(until: string, now: Date): string {
  const minutes = (Date.parse(until) - now.getTime()) / MINUTE_MS;
  if (minutes < 60) return formatSnoozeAmount(Math.max(1, Math.ceil(minutes)), "minutes");
  if (minutes < 48 * 60) return formatSnoozeAmount(Math.round(minutes / 60), "hours");
  return formatSnoozeAmount(Math.round(minutes / (24 * 60)), "days");
}

/** How long ago something happened, floored to one unit; null within the last minute. */
export function formatSnoozeElapsed(at: number, now: Date): string | null {
  const minutes = Math.floor((now.getTime() - at) / MINUTE_MS);
  if (minutes < 1) return null;
  if (minutes < 60) return formatSnoozeAmount(minutes, "minutes");
  if (minutes < 24 * 60) return formatSnoozeAmount(Math.floor(minutes / 60), "hours");
  return formatSnoozeAmount(Math.floor(minutes / (24 * 60)), "days");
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

/** A return this close names its time even past midnight, as a late three-hour snooze does. */
const WAKE_CLOCK_WINDOW_MS = 6 * 60 * 60 * 1000;

/**
 * When a snoozed chat returns, short enough for a row's trailing edge: its time within the day or
 * the next few hours, then "Tomorrow", a weekday within the week, and a date beyond it. A chat that
 * waits for its person says so.
 */
export function formatSnoozeWakeLabel(until: SnoozeEnd, now: Date, locale?: string): string | null {
  if (until === null)
    return getIntl().formatMessage({
      id: "lib.chatSnooze.untilWokenLabel",
      defaultMessage: "Until woken",
    });
  const at = new Date(until);
  if (!Number.isFinite(at.getTime())) return null;
  const days = localDayDistance(at, now);
  if (days <= 0 || at.getTime() - now.getTime() <= WAKE_CLOCK_WINDOW_MS)
    return formatTime(at, locale);
  if (days === 1)
    return getIntl().formatMessage({
      id: "lib.chatSnooze.tomorrowName",
      defaultMessage: "Tomorrow",
    });
  const resolvedLocale = locale ?? getIntl().locale;
  if (days < 7) return new Intl.DateTimeFormat(resolvedLocale, { weekday: "short" }).format(at);
  return formatDay(at, now, resolvedLocale);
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
    /** When the hidden chats that have a return time come back: "Mon – Dec 8". */
    readonly range: string | null;
  } | null;
  /** The next moment any row reads differently: the day turns, or a return comes within hours. */
  readonly nextChangeAt: number | null;
}

/** Reads the Snoozed lane in the order it shows at `now`; `shownId` is the chat on screen. */
export function presentSnoozedLane(
  chats: readonly { readonly id: string; readonly snooze: ChatSnoozeRequest | null }[],
  now: Date,
  locale?: string,
  shownId: string | null = null,
): SnoozedLanePresentation {
  const wakeLabels = new Map<string, string>();
  const later = new Set<string>();
  let lastSoon = -1;
  const tomorrow = startOfLocalDay(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  let nextChangeAt = chats.length > 0 ? tomorrow.getTime() : null;
  chats.forEach((chat, index) => {
    if (!chat.snooze || resolveSnoozeHorizon(chat.snooze.until, now) === "soon") lastSoon = index;
    else later.add(chat.id);
    if (!chat.snooze) return;
    const label = formatSnoozeWakeLabel(chat.snooze.until, now, locale);
    if (label) wakeLabels.set(chat.id, label);
    const clockFrom = snoozeEndsAt(chat.snooze) - WAKE_CLOCK_WINDOW_MS;
    if (nextChangeAt !== null && clockFrom > now.getTime() && clockFrom < nextChangeAt)
      nextChangeAt = clockFrom;
  });
  const from = lastSoon + 1;
  const hidden = chats.slice(from).filter((chat) => chat.id !== shownId && chat.snooze);
  const timed = hidden
    .filter((chat) => chat.snooze?.until)
    .toSorted((left, right) => compareSnoozeEnds(left.snooze, right.snooze));
  const first = timed[0] && wakeLabels.get(timed[0].id);
  const last = timed.at(-1) && wakeLabels.get(timed.at(-1)!.id);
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
    nextChangeAt,
  };
}
