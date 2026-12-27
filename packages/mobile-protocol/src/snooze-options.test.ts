import { describe, expect, it } from "vitest";

import {
  DEFAULT_SNOOZE_OPTIONS,
  addSnoozeMinutes,
  formatSnoozeOption,
  offerSnoozeOptions,
  parseSnoozeOption,
  parseSnoozeOptions,
  resolveSnoozeOption,
} from "./snooze-options";

/** Wednesday, November 4 2026, unless a day is given. */
const local = (day: number, hour: number, minute = 0, second = 0) =>
  new Date(2026, 10, day, hour, minute, second);
const at = (text: string, now: Date) => resolveSnoozeOption(parseSnoozeOption(text)!, now);

describe("snooze option text", () => {
  it("reads back what it writes, in the largest whole unit", () => {
    for (const text of [...DEFAULT_SNOOZE_OPTIONS, "90m", "2d", "sunday 0:05"])
      expect(formatSnoozeOption(parseSnoozeOption(text)!)).toBe(text);
    expect(formatSnoozeOption({ kind: "after", minutes: 120 })).toBe("2h");
  });

  it("refuses lengths and times that cannot be offered", () => {
    for (const text of ["0h", "367d", "today 24:00", "today 9:60", "someday 9:00", "1 hour", ""])
      expect(parseSnoozeOption(text)).toBeNull();
  });
});

describe("resolveSnoozeOption", () => {
  it("rounds elapsed time up to the minute and keeps the clock across days", () => {
    expect(addSnoozeMinutes(local(4, 2, 13, 42), 60)).toEqual(local(4, 3, 14));
    expect(addSnoozeMinutes(local(4, 14, 20), 36 * 60)).toEqual(local(6, 2, 20));
  });

  it("means the coming morning while the day has not begun", () => {
    expect(at("tomorrow 9:00", local(4, 2))).toEqual(local(4, 9));
    // Someone up at half past six is already in today, however late their morning is.
    expect(at("tomorrow 11:00", local(4, 6, 30))).toEqual(local(5, 11));
    expect(at("tomorrow 18:00", local(4, 2))).toEqual(local(5, 18));
  });

  it("takes a weekday as the next one after today", () => {
    expect(at("monday 9:00", local(8, 11))).toEqual(local(9, 9));
    expect(at("wednesday 18:00", local(4, 11))).toEqual(local(11, 18));
  });
});

it("offers what is still ahead once each, soonest first", () => {
  const offered = (now: Date) =>
    offerSnoozeOptions(parseSnoozeOptions(DEFAULT_SNOOZE_OPTIONS), now).map(({ option }) =>
      formatSnoozeOption(option),
    );
  expect(offered(local(4, 14))).toEqual([
    "1h",
    "3h",
    "today 18:00",
    "tomorrow 9:00",
    "monday 9:00",
  ]);
  expect(offered(local(4, 19))).toEqual(["1h", "3h", "tomorrow 9:00", "monday 9:00"]);
  // On Sunday, tomorrow's morning is Monday's.
  expect(offered(local(8, 19))).toEqual(["1h", "3h", "tomorrow 9:00"]);
  // At 3 PM, three hours away is 6 PM.
  expect(offered(local(4, 15))).toEqual(["1h", "3h", "tomorrow 9:00", "monday 9:00"]);
});
