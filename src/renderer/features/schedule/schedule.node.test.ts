import { parseDateValue } from "../../../shared/date-value";
import { createIntl } from "react-intl";
import { describe, expect, test } from "vite-plus/test";
import {
  dayNumber,
  scheduleValue,
  type Calendar,
  type CalendarEntry,
  type PageSchedule,
  type PageScheduleChange,
} from "../../../shared/page-schedule";
import { createDateRevisions } from "./date-revisions";
import { lunarDay } from "./lunar-day";
import { formatTime, formatTimeRange, parseTimeText } from "./schedule-format";
import { calendarAfter, scheduleAfter, unscheduledAfter } from "./schedule-overlay";

const occurrence = (key: string, start: string, repeating = false): CalendarEntry => ({
  page_id: "page",
  slot: { start, length: 60 },
  placement: { kind: "occurrence", key, repeating, done: false },
});

const calendar = (...entries: readonly CalendarEntry[]): Calendar => ({
  zone: "UTC",
  first_day: "2026-12-21",
  last_day: "2026-12-27",
  entries,
  pages: [],
  events: [],
  truncated: false,
});

const starts = (value: Calendar): readonly string[] =>
  value.entries.map((entry) => entry.slot.start);

describe("schedule field text", () => {
  test("round-trips days and times that follow their reader", () => {
    for (const slot of [
      { start: "2026-12-24", length: 1 },
      { start: "2026-12-30", length: 4 },
      { start: "2026-12-24T23:30", length: 90 },
    ])
      expect(parseDateValue(scheduleValue(slot))?.slot).toEqual(slot);
    expect(scheduleValue({ start: "2026-12-30", length: 4 })).toBe("2026-12-30/2027-01-02");
  });
});

describe("shown times", () => {
  const nine = 9 * 60;
  const lateNight = 22 * 60 + 30;
  const said = (locale: string) => {
    const intl = createIntl({ locale });
    return [
      formatTime(intl, nine),
      formatTimeRange(intl, nine, nine + 45),
      formatTimeRange(intl, lateNight, lateNight + 180),
    ].map((text) => text.replace(/\s/gu, " "));
  };

  test("a 24-hour clock writes one time and a range the same way, past midnight too", () => {
    expect(said("zh-CN")).toEqual(["09:00", "09:00–09:45", "22:30–01:30"]);
    expect(said("en-US")).toEqual(["9 AM", "9 – 9:45 AM", "10:30 PM – 1:30 AM"]);
  });
});

describe("typed times", () => {
  test("reads times the way people write them", () => {
    expect(
      ["9", "930", "9:30", "21.05", "9pm", "12 am", "下午3点半", "上午10点", "24"].map((text) =>
        parseTimeText(text),
      ),
    ).toEqual([540, 570, 570, 1265, 1260, 0, 930, 600, 0]);
    expect(["", "25", "9:75", "noon"].map((text) => parseTimeText(text))).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });

  test("takes a small hour for the half of the day already shown", () => {
    expect(parseTimeText("3", 14 * 60)).toBe(15 * 60);
    expect(parseTimeText("9", 14 * 60)).toBe(9 * 60);
    expect(parseTimeText("3", 4 * 60)).toBe(3 * 60);
  });
});

describe("lunar days", () => {
  test("names festivals, the first of a month and every other day", () => {
    const days = {
      "2026-02-16": "除夕",
      "2026-02-17": "春节",
      "2025-07-25": "闰六月",
      "2026-09-25": "中秋",
      "2026-12-18": "初十",
      "2026-12-24": "十六",
      "2026-12-28": "二十",
      "2026-12-29": "廿一",
    };
    for (const [day, name] of Object.entries(days)) expect(lunarDay(dayNumber(day))).toBe(name);
  });
});

describe("changes drawn before Core answers", () => {
  const week = calendar(
    occurrence("a", "2026-12-21T09:00", true),
    occurrence("b", "2026-12-22T09:00", true),
    occurrence("c", "2026-12-23T09:00", true),
  );

  test("moving one occurrence leaves the repeat, and moving the rest carries it along", () => {
    const move = (scope: "one" | "following") =>
      starts(
        calendarAfter(week, {
          kind: "schedule",
          pageId: "page",
          change: {
            kind: "move_occurrence",
            key: "b",
            slot: { start: "2026-12-22T14:30", length: 30 },
            scope,
          },
        }),
      );
    expect(move("one")).toEqual(["2026-12-21T09:00", "2026-12-22T14:30", "2026-12-23T09:00"]);
    expect(move("following")).toEqual(["2026-12-21T09:00", "2026-12-22T14:30", "2026-12-23T14:30"]);
  });

  test("skipping the rest keeps what came before", () => {
    expect(
      starts(
        calendarAfter(week, {
          kind: "schedule",
          pageId: "page",
          change: { kind: "remove_occurrence", key: "b", scope: "following" },
        }),
      ),
    ).toEqual(["2026-12-21T09:00"]);
  });

  test("a suggestion people act on takes the place of the time it moves", () => {
    const proposal = { replaces: "a", note: null, session_id: null };
    const suggested = calendar(occurrence("a", "2026-12-21T09:00"), {
      page_id: "page",
      slot: { start: "2026-12-22T10:00", length: 60 },
      placement: { kind: "occurrence", key: "s", repeating: false, done: false, proposal },
    });
    const keys = (change: PageScheduleChange) =>
      calendarAfter(suggested, { kind: "schedule", pageId: "page", change }).entries.map(
        ({ slot, placement }) => [placement.kind === "occurrence" && placement.key, slot.start],
      );
    const moved = { start: "2026-12-22T15:00", length: 60 };
    expect(keys({ kind: "accept_proposal", key: "s" })).toEqual([["a", "2026-12-22T10:00"]]);
    expect(keys({ kind: "move_occurrence", key: "s", slot: moved })).toEqual([["a", moved.start]]);
    expect(keys({ kind: "remove_occurrence", key: "s" })).toEqual([["a", "2026-12-21T09:00"]]);
    expect(keys({ kind: "set", slot: moved })).toEqual([["a", moved.start]]);
  });

  test("a Page dragged from the tray appears with its title and leaves the tray", () => {
    const page = {
      page_id: "page",
      page_key: null,
      title: "Write the brief",
      database_id: null,
      database_name: null,
      data_source_id: null,
      status: null,
      priority: null,
      estimate: null,
      due_date: null,
      assignee: null,
      auto_start: false,
      color: null,
    };
    const edit = {
      kind: "schedule",
      pageId: "page",
      page,
      change: { kind: "set", slot: { start: "2026-12-24", length: 1 } },
    } as const;
    const after = calendarAfter(calendar(), edit);
    expect(after.pages).toEqual([page]);
    expect(starts(after)).toEqual(["2026-12-24"]);
    expect(unscheduledAfter({ items: [{ page, missed: null }], total: 9 }, edit)).toEqual({
      items: [],
      total: 8,
    });
  });

  test("the current occurrence follows its own move", () => {
    const current = {
      key: "a",
      slot: { start: "2026-12-24", length: 1 },
      done: false,
      repeating: false,
    };
    const schedule: PageSchedule = {
      page_id: "page",
      revision: 1,
      zone: null,
      reminders: [],
      repeat: null,
      current,
      occurrences: [current],
      done_count: 0,
    };
    expect(
      scheduleAfter(schedule, {
        kind: "schedule",
        pageId: "page",
        change: { kind: "move_occurrence", key: "a", slot: { start: "2026-12-25", length: 2 } },
      })?.current?.slot,
    ).toEqual({ start: "2026-12-25", length: 2 });
  });
});

test("date edits are taken back one after another, whatever revisions that makes", () => {
  const revisions = createDateRevisions();
  let stored = 1;
  /** Core's own rule: an edit names the revision it replaces and makes the next one. */
  const write = (revision: number, restores?: number) => {
    const edit = { pageId: "page", propertyId: "publish", revision };
    const replaced = revisions.toReplace(edit, restores);
    expect(replaced).toBe(stored);
    stored += 1;
    revisions.committed(edit, replaced, stored, restores);
    return { revision: stored, restores: replaced };
  };
  // The second and third are drawn from the calendar as it was first read.
  const done = [write(1), write(1), write(1)];
  const undone = done.toReversed().map((edit) => write(edit.revision, edit.restores));
  undone.toReversed().forEach((edit) => write(edit.revision, edit.restores));
  expect(stored).toBe(10);

  // Someone else wrote after the last read, so the edit still names what it saw.
  expect(revisions.toReplace({ pageId: "other", propertyId: "publish", revision: 1 })).toBe(1);
});
