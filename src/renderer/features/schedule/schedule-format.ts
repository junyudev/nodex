import type { IntlShape } from "@/lib/i18n";
import {
  DAY_MINUTES,
  dayNumber,
  dayText,
  instantOf,
  isAllDaySlot,
  slotEnd,
  slotStart,
  wallTime,
  weekdayOf,
  type ScheduleRepeat,
  type ScheduleSlot,
} from "../../../shared/page-schedule";

/** How a schedule reads, in the display language, on the reader's own clock. */

export const today = (now = new Date()): number => Math.floor(wallTime(now) / DAY_MINUTES);

/** Where a time starts out on a day: the next half hour today, else nine in the morning. */
export const defaultStart = (day: number, now = wallTime(new Date())): number =>
  day === Math.floor(now / DAY_MINUTES)
    ? Math.min(Math.ceil((now + 1) / 30) * 30, day * DAY_MINUTES + 23 * 60)
    : day * DAY_MINUTES + 9 * 60;

const dayDate = (day: number): Date => instantOf(day * DAY_MINUTES);

/** The hour and minute, and the half of the day where the clock needs it said. */
const clockParts = (intl: IntlShape, wall: number): readonly Intl.DateTimeFormatPart[] => {
  const parts = intl.formatDateToParts(instantOf(wall), { hour: "numeric", minute: "2-digit" });
  if (parts.some(({ type }) => type === "dayPeriod")) return parts;
  // Languages differ on `7:00` and `07:00`, and Chinese on its own times and ranges.
  return parts.map((part) =>
    part.type === "hour" ? { ...part, value: part.value.padStart(2, "0") } : part,
  );
};

const joined = (parts: readonly Intl.DateTimeFormatPart[]): string =>
  parts
    .map(({ value }) => value)
    .join("")
    .trim();

/** `2 PM` says as much as `2:00 PM`; a 24-hour clock keeps its minutes. */
const withoutEmptyMinutes = (text: string): string =>
  /[ap]m/iu.test(text) ? text.replace(/:00(?!\d)/gu, "") : text;

export const formatTime = (intl: IntlShape, wall: number): string =>
  withoutEmptyMinutes(joined(clockParts(intl, wall)));

/** `2:05`, where the hours beside it already say which half of the day it is. */
export const formatClock = (intl: IntlShape, wall: number): string =>
  joined(clockParts(intl, wall).filter(({ type }) => type !== "dayPeriod"));

/**
 * `2 – 3:30 PM`, or `14:00–15:30`: a shared day period is said once. A range may pass midnight,
 * which its own times already show.
 */
export const formatTimeRange = (intl: IntlShape, start: number, end: number): string => {
  if (!clockParts(intl, start).some(({ type }) => type === "dayPeriod"))
    return `${formatTime(intl, start)}–${formatTime(intl, end)}`;
  if (Math.floor(start / DAY_MINUTES) !== Math.floor(end / DAY_MINUTES))
    return `${formatTime(intl, start)} – ${formatTime(intl, end)}`;
  return withoutEmptyMinutes(
    intl.formatDateTimeRange(instantOf(start), instantOf(end), {
      hour: "numeric",
      minute: "2-digit",
    }),
  );
};

export const formatDuration = (intl: IntlShape, minutes: number): string => {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0)
    return intl.formatMessage(
      { id: "schedule.format.minutes", defaultMessage: "{minutes}m" },
      { minutes: rest },
    );
  if (rest === 0)
    return intl.formatMessage(
      { id: "schedule.format.hours", defaultMessage: "{hours}h" },
      { hours },
    );
  return intl.formatMessage(
    { id: "schedule.format.hoursAndMinutes", defaultMessage: "{hours}h {minutes}m" },
    { hours, minutes: rest },
  );
};

const QUARTERS = ["", "¼", "½", "¾"] as const;

/** Hours to the nearest quarter, for a total in little room: `3½h`. */
export const formatHours = (intl: IntlShape, minutes: number): string => {
  const quarters = Math.max(1, Math.round(minutes / 15));
  const whole = Math.floor(quarters / 4);
  return intl.formatMessage(
    { id: "schedule.format.shortHours", defaultMessage: "{hours}h" },
    { hours: `${whole || ""}${QUARTERS[quarters % 4]}` },
  );
};

/** Today and its neighbours by name, then the weekday and date, with the year only when it differs. */
export const formatDay = (intl: IntlShape, day: number, now = today()): string => {
  if (day === now)
    return intl.formatMessage({ id: "schedule.format.today", defaultMessage: "Today" });
  if (day === now + 1)
    return intl.formatMessage({ id: "schedule.format.tomorrow", defaultMessage: "Tomorrow" });
  if (day === now - 1)
    return intl.formatMessage({ id: "schedule.format.yesterday", defaultMessage: "Yesterday" });
  return intl.formatDate(dayDate(day), {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(dayText(day).slice(0, 4) === dayText(now).slice(0, 4) ? {} : { year: "numeric" }),
  });
};

/** `December 21 – 27`, or `12月21日–27日`: a shared month is said once. */
export const formatDayRange = (
  intl: IntlShape,
  first: number,
  last: number,
  options: { readonly month: "short" | "long"; readonly year?: "numeric" },
): string => {
  const [start, end] = [dayDate(first), dayDate(last)];
  // The platform's own ranges in Chinese are bare numbers, such as `12/21 – 12/27`.
  if (!intl.locale.startsWith("zh"))
    return intl.formatDateTimeRange(start, end, { ...options, day: "numeric" });
  const sameYear = start.getFullYear() === end.getFullYear();
  const month = sameYear && start.getMonth() === end.getMonth() ? undefined : options.month;
  return `${intl.formatDate(start, { ...options, day: "numeric" })}–${intl.formatDate(end, {
    ...(sameYear ? {} : { year: options.year }),
    month,
    day: "numeric",
  })}`;
};

export const formatSlot = (intl: IntlShape, slot: ScheduleSlot, now = today()): string => {
  const start = slotStart(slot);
  const end = slotEnd(slot);
  const first = Math.floor(start / DAY_MINUTES);
  if (isAllDaySlot(slot)) {
    if (slot.length === 1) return formatDay(intl, first, now);
    return formatDayRange(intl, first, first + slot.length - 1, { month: "short" });
  }
  // A night's work still reads as one time on the day it starts.
  if (slot.length < DAY_MINUTES)
    return `${formatDay(intl, first, now)} ${formatTimeRange(intl, start, end)}`;
  return `${formatDay(intl, first, now)} ${formatTime(intl, start)} – ${formatDay(intl, Math.floor(end / DAY_MINUTES), now)} ${formatTime(intl, end)}`;
};

/** `Due tomorrow`, or the day once it is further away. */
export const formatDue = (intl: IntlShape, day: number, now = today()): string =>
  intl.formatMessage(
    {
      id: "schedule.calendar.dueOn",
      defaultMessage:
        "{when, select, yesterday {Due yesterday} today {Due today} tomorrow {Due tomorrow} other {Due {day}}}",
    },
    {
      when: ({ "-1": "yesterday", 0: "today", 1: "tomorrow" } as const)[day - now] ?? "other",
      day: formatDay(intl, day, now),
    },
  );

/** When something that has passed began: the hour today, the weekday this week, else the date. */
export const formatPassed = (intl: IntlShape, slot: ScheduleSlot, now = today()): string => {
  const start = slotStart(slot);
  const day = Math.floor(start / DAY_MINUTES);
  const time = isAllDaySlot(slot) ? "" : formatTime(intl, start);
  if (day === now && time) return time;
  if (now - day < 7) return `${formatWeekday(intl, weekdayOf(day))} ${time}`.trim();
  return intl.formatDate(dayDate(day), { month: "short", day: "numeric" });
};

const WEEKDAYS = [1, 2, 3, 4, 5];

export const formatWeekday = (
  intl: IntlShape,
  weekday: number,
  style: "narrow" | "short" | "long" = "short",
): string => intl.formatDate(Date.UTC(2024, 0, 7 + weekday), { weekday: style, timeZone: "UTC" });

/** The weekdays a weekly repeat falls on, which default to the one it starts on. */
export const repeatWeekdays = (repeat: ScheduleRepeat, start: string): readonly number[] =>
  repeat.weekdays?.length ? repeat.weekdays : [weekdayOf(dayNumber(start))];

export const isEveryWorkday = (repeat: ScheduleRepeat): boolean =>
  repeat.frequency === "weekly" &&
  repeat.interval === 1 &&
  repeat.weekdays?.length === 5 &&
  WEEKDAYS.every((weekday) => repeat.weekdays?.includes(weekday));

export const formatRepeat = (intl: IntlShape, repeat: ScheduleRepeat, start: string): string => {
  const first = dayDate(dayNumber(start));
  const rule = ((): string => {
    const { interval } = repeat;
    if (isEveryWorkday(repeat))
      return intl.formatMessage({
        id: "schedule.format.everyWorkday",
        defaultMessage: "Every weekday",
      });
    switch (repeat.frequency) {
      case "daily":
        return intl.formatMessage(
          {
            id: "schedule.format.everyDay",
            defaultMessage: "{interval, plural, one {Every day} other {Every # days}}",
          },
          { interval },
        );
      case "weekly":
        return intl.formatMessage(
          {
            id: "schedule.format.everyWeek",
            defaultMessage:
              "{interval, plural, one {Every week} other {Every # weeks}} on {weekdays}",
          },
          {
            interval,
            weekdays: intl.formatList(
              [...repeatWeekdays(repeat, start)]
                .sort((left, right) => ((left + 6) % 7) - ((right + 6) % 7))
                .map((weekday) => formatWeekday(intl, weekday)),
              { type: "unit" },
            ),
          },
        );
      case "monthly":
        return intl.formatMessage(
          {
            id: "schedule.format.everyMonth",
            defaultMessage:
              "{interval, plural, one {Every month} other {Every # months}} on day {day}",
          },
          { interval, day: first.getDate() },
        );
      case "yearly":
        return intl.formatMessage(
          {
            id: "schedule.format.everyYear",
            defaultMessage: "{interval, plural, one {Every year} other {Every # years}} on {date}",
          },
          { interval, date: intl.formatDate(first, { month: "short", day: "numeric" }) },
        );
    }
  })();
  if (!repeat.until) return rule;
  return intl.formatMessage(
    { id: "schedule.format.until", defaultMessage: "{rule}, until {date}" },
    {
      rule,
      date: intl.formatDate(dayDate(dayNumber(repeat.until)), {
        year: "numeric",
        month: "short",
        day: "numeric",
      }),
    },
  );
};

/** All-day reminders count back from nine in the morning, so they name that hour. */
export const formatReminder = (intl: IntlShape, minutes: number, allDay: boolean): string => {
  if (allDay) {
    const at = 9 * 60 - minutes;
    const days = Math.ceil(-at / DAY_MINUTES);
    return intl.formatMessage(
      {
        id: "schedule.format.allDayReminder",
        defaultMessage:
          "{days, plural, =0 {On the day at {time}} one {The day before at {time}} other {# days before at {time}}}",
      },
      { days: Math.max(0, days), time: formatTime(intl, at + Math.max(0, days) * DAY_MINUTES) },
    );
  }
  if (minutes === 0)
    return intl.formatMessage({ id: "schedule.format.atStart", defaultMessage: "At start" });
  if (minutes % DAY_MINUTES === 0)
    return intl.formatMessage(
      {
        id: "schedule.format.daysBefore",
        defaultMessage: "{count, plural, one {# day before} other {# days before}}",
      },
      { count: minutes / DAY_MINUTES },
    );
  if (minutes % 60 === 0)
    return intl.formatMessage(
      {
        id: "schedule.format.hoursBefore",
        defaultMessage: "{count, plural, one {# hour before} other {# hours before}}",
      },
      { count: minutes / 60 },
    );
  return intl.formatMessage(
    {
      id: "schedule.format.minutesBefore",
      defaultMessage: "{count, plural, one {# minute before} other {# minutes before}}",
    },
    { count: minutes },
  );
};

/** The one reminder there is, or how many. */
export const formatReminders = (
  intl: IntlShape,
  reminders: readonly number[],
  allDay: boolean,
): string =>
  reminders.length === 1
    ? formatReminder(intl, reminders[0]!, allDay)
    : intl.formatMessage(
        { id: "schedule.editor.reminderCount", defaultMessage: "{count} reminders" },
        { count: reminders.length },
      );

/**
 * Reads a time as people type it: `9`, `930`, `9:30`, `21.30`, `9pm`, `下午3点半`. Without a day
 * period, `near` settles which half of the day a small hour means.
 */
export const parseTimeText = (text: string, near?: number): number | null => {
  const value = text.trim().toLowerCase().replace(/\s+/gu, "").replace(/：/gu, ":");
  const match =
    /^(上午|早上|中午|下午|晚上)?(\d{1,2})(?:[:.点时h]?(半|\d{2}))?分?[点时h]?(a|p|am|pm)?$/u.exec(
      value,
    );
  if (!match) return null;
  let hour = Number(match[2]);
  const minute = match[3] === "半" ? 30 : Number(match[3] ?? 0);
  if (hour > 24 || minute > 59) return null;
  const period = match[4] ?? match[1];
  const afternoon = period === "p" || period === "pm" || period === "下午" || period === "晚上";
  const morning = period === "a" || period === "am" || period === "上午" || period === "早上";
  if (afternoon && hour < 12) hour += 12;
  if (morning && hour === 12) hour = 0;
  if (!period && near !== undefined && hour > 0 && hour <= 12) {
    const other = hour === 12 ? 0 : hour + 12;
    if (Math.abs(other * 60 + minute - near) < Math.abs(hour * 60 + minute - near) - 6 * 60)
      hour = other;
  }
  return hour * 60 + minute === 24 * 60
    ? 0
    : hour * 60 + minute < 24 * 60
      ? hour * 60 + minute
      : null;
};

/** 0 is Sunday. */
export const firstWeekday = (locale: string): number => (locale === "zh-CN" ? 1 : 0);

/** The weekdays in the order a week shows them. */
export const orderedWeekdays = (locale: string): readonly number[] =>
  Array.from({ length: 7 }, (_, index) => (index + firstWeekday(locale)) % 7);
