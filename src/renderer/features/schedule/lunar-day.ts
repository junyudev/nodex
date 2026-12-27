import { DAY_MINUTES } from "../../../shared/page-schedule";

const calendar = new Intl.DateTimeFormat("zh-CN-u-ca-chinese", {
  month: "long",
  day: "numeric",
  timeZone: "UTC",
});

const DIGITS = ["十", "一", "二", "三", "四", "五", "六", "七", "八", "九"] as const;

const dayName = (day: number): string => {
  if (day === 20) return "二十";
  if (day === 30) return "三十";
  return `${["初", "十", "廿"][Math.floor((day - 1) / 10)] ?? ""}${DIGITS[day % 10]!}`;
};

const FESTIVALS: Readonly<Record<string, string>> = {
  "正月-1": "春节",
  "正月-15": "元宵",
  "五月-5": "端午",
  "七月-7": "七夕",
  "八月-15": "中秋",
  "九月-9": "重阳",
  "腊月-8": "腊八",
};

const partsOf = (day: number): { readonly month: string; readonly day: number } => {
  const parts = calendar.formatToParts(new Date(day * DAY_MINUTES * 60_000));
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return { month: value("month"), day: Number(value("day")) };
};

const names = new Map<number, string>();

/** A day in the traditional Chinese calendar: its festival, its month on the first, else the day. */
export const lunarDay = (day: number): string => {
  const known = names.get(day);
  if (known) return known;
  const { month, day: date } = partsOf(day);
  const name =
    FESTIVALS[`${month}-${date}`] ??
    (FESTIVALS[`${partsOf(day + 1).month}-${partsOf(day + 1).day}`] === "春节"
      ? "除夕"
      : date === 1
        ? month
        : dayName(date));
  names.set(day, name);
  return name;
};

/** Whether the reader is likely to live by it, so others never see the choice. */
export const readsLunarDays = (locale: string): boolean =>
  [locale, ...navigator.languages].some((language) => language.toLowerCase().startsWith("zh"));
