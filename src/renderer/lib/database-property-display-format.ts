import { getIntl } from "@/lib/i18n";
import type {
  DatabaseDateFormatV2,
  DatabaseNumberFormatV2,
  DatabaseTimeFormatV2,
} from "../../shared/database-module-v2";
import { firstDay, lastDay, type DateValue } from "../../shared/date-value";
import {
  DAY_MINUTES,
  instantOf,
  isAllDaySlot,
  slotEnd,
  slotStart,
} from "../../shared/page-schedule";

export const formatDatabaseNumber = (
  value: number,
  format: DatabaseNumberFormatV2,
  locale?: string,
): string => {
  if (format.kind === "percent") {
    return new Intl.NumberFormat(locale ?? getIntl().locale, {
      style: "percent",
      maximumFractionDigits: 6,
    }).format(value);
  }
  if (format.kind === "currency") {
    return new Intl.NumberFormat(locale ?? getIntl().locale, {
      style: "currency",
      currency: format.currencyCode.toUpperCase(),
      maximumFractionDigits: 6,
    }).format(value);
  }
  return new Intl.NumberFormat(locale ?? getIntl().locale, { maximumFractionDigits: 15 }).format(
    value,
  );
};

const localDay = (date: Date): Date =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate());

const relativeDate = (date: Date, now: Date): string => {
  const dayOffset = Math.round((localDay(date).getTime() - localDay(now).getTime()) / 86_400_000);
  if (dayOffset === 0)
    return getIntl().formatMessage({
      id: "lib.databasePropertyDisplayFormat.today",
      defaultMessage: "Today",
    });
  if (dayOffset === 1)
    return getIntl().formatMessage({
      id: "lib.databasePropertyDisplayFormat.tomorrow",
      defaultMessage: "Tomorrow",
    });
  if (dayOffset === -1)
    return getIntl().formatMessage({
      id: "lib.databasePropertyDisplayFormat.yesterday",
      defaultMessage: "Yesterday",
    });
  return dayOffset > 0
    ? getIntl().formatMessage(
        { id: "lib.databasePropertyDisplayFormat.inDays", defaultMessage: "In {count} days" },
        { count: dayOffset },
      )
    : getIntl().formatMessage(
        { id: "lib.databasePropertyDisplayFormat.daysAgo", defaultMessage: "{count} days ago" },
        { count: Math.abs(dayOffset) },
      );
};

const dateOptions = (format: DatabaseDateFormatV2): Intl.DateTimeFormatOptions => {
  if (format === "full") return { year: "numeric", month: "long", day: "numeric" };
  if (format === "month_day_year") {
    return { year: "numeric", month: "2-digit", day: "2-digit" };
  }
  if (format === "day_month_year") {
    return { year: "numeric", month: "2-digit", day: "2-digit" };
  }
  return { year: "numeric", month: "2-digit", day: "2-digit" };
};

const localeForDateFormat = (format: DatabaseDateFormatV2, locale?: string): string | undefined => {
  if (format === "month_day_year") return "en-US";
  if (format === "day_month_year") return "en-GB";
  if (format === "year_month_day") return "sv-SE";
  return locale;
};

const timeOptions = (format: DatabaseTimeFormatV2): Intl.DateTimeFormatOptions =>
  format === "twelve_hour"
    ? { hour: "numeric", minute: "2-digit", hourCycle: "h12" }
    : { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };

const formatTimeOfDay = (date: Date, format: DatabaseTimeFormatV2, locale?: string): string =>
  new Intl.DateTimeFormat(locale ?? getIntl().locale, timeOptions(format)).format(date);

export const formatDatabaseDate = (input: {
  readonly date: Date;
  readonly dateFormat: DatabaseDateFormatV2;
  readonly timeFormat?: DatabaseTimeFormatV2;
  readonly locale?: string;
  readonly now?: Date;
}): string => {
  if (input.dateFormat === "relative") {
    const relative = relativeDate(input.date, input.now ?? new Date());
    if (!input.timeFormat) return relative;
    return getIntl().formatMessage(
      { id: "lib.databasePropertyDisplayFormat.dayAndTime", defaultMessage: "{day}, {time}" },
      { day: relative, time: formatTimeOfDay(input.date, input.timeFormat, input.locale) },
    );
  }
  return new Intl.DateTimeFormat(
    localeForDateFormat(input.dateFormat, input.locale ?? getIntl().locale),
    {
      ...dateOptions(input.dateFormat),
      ...(input.timeFormat && timeOptions(input.timeFormat)),
    },
  ).format(input.date);
};

/** A Date Property value: a day, a moment, or where it starts and ends. */
export const formatDatabaseDateValue = ({
  value,
  timeFormat,
  ...format
}: {
  readonly value: DateValue;
  readonly dateFormat: DatabaseDateFormatV2;
  readonly timeFormat: DatabaseTimeFormatV2;
  readonly locale?: string;
  readonly now?: Date;
}): string => {
  const { slot, ended } = value;
  if (isAllDaySlot(slot)) {
    const day = (number: number) =>
      formatDatabaseDate({ ...format, date: instantOf(number * DAY_MINUTES) });
    const first = day(firstDay(value));
    return ended ? `${first} → ${day(lastDay(value))}` : first;
  }
  const [start, end] = [instantOf(slotStart(slot)), instantOf(slotEnd(slot))];
  const from = formatDatabaseDate({ ...format, date: start, timeFormat });
  if (!ended) return from;
  const until =
    localDay(start).getTime() === localDay(end).getTime()
      ? formatTimeOfDay(end, timeFormat, format.locale)
      : formatDatabaseDate({ ...format, date: end, timeFormat });
  return `${from} → ${until}`;
};
