import { describe, expect, it } from "vitest";
import {
  allDaySlot,
  dayNumber,
  dayText,
  timedSlot,
  wallMinutes,
  type CalendarPage,
  type ScheduleSlot,
} from "../../../../shared/page-schedule";
import { blockText, dayAxis, foldAt, HOUR, minuteAt, moveDayEnd, topOf } from "./day-axis";
import { dropTarget, type DragSubject, type DropZone } from "./calendar-drop";
import {
  addMonths,
  barLanes,
  calendarDays,
  plannedMinutes,
  readPeriod,
  stepDay,
  timeBlocks,
  type DateItem,
  type OccurrenceItem,
} from "./calendar-model";

const page = (id: string, estimate: string | null = null): CalendarPage => ({
  page_id: id,
  page_key: null,
  title: id,
  database_id: null,
  database_name: null,
  data_source_id: null,
  status: "plan",
  priority: null,
  estimate,
  due_date: null,
  assignee: null,
  auto_start: false,
  color: null,
});
const at = (start: string, length: number): ScheduleSlot => timedSlot(wallMinutes(start), length);
const occurrence = (id: string, slot: ScheduleSlot): OccurrenceItem => ({
  kind: "occurrence",
  id,
  title: id,
  slot,
  color: null,
  done: false,
  page: page(id),
  key: id,
  repeating: false,
  pending: false,
  proposal: null,
});
const date = (id: string, slot: ScheduleSlot, marker = false): DateItem => ({
  kind: "date",
  id,
  title: id,
  slot,
  color: null,
  done: false,
  page: page(id),
  propertyId: "due_date",
  revision: 1,
  ranged: false,
  marker,
});
const day = dayNumber("2026-12-24");
const wholeDay = dayAxis(null);
const monday = { firstWeekday: 1, weekends: true };

describe("the days on screen", () => {
  it("shows whole weeks around a day", () => {
    expect(calendarDays("week", day, monday).map(dayText)).toEqual([
      "2026-12-21",
      "2026-12-22",
      "2026-12-23",
      "2026-12-24",
      "2026-12-25",
      "2026-12-26",
      "2026-12-27",
    ]);
    const month = calendarDays("month", day, monday).map(dayText);
    expect([month[0], month.at(-1), month.length]).toEqual(["2026-11-30", "2027-01-03", 35]);
  });

  it("skips weekends in every mode except a single day", () => {
    const workdays = { firstWeekday: 1, weekends: false };
    expect(calendarDays("three", day, workdays).map(dayText)).toEqual([
      "2026-12-24",
      "2026-12-25",
      "2026-12-28",
    ]);
    expect(calendarDays("day", dayNumber("2026-12-26"), workdays)).toHaveLength(1);
  });

  it("steps by month without falling out of a shorter one", () => {
    expect(dayText(addMonths(dayNumber("2027-01-31"), 1))).toBe("2027-02-28");
    expect(dayText(stepDay("month", dayNumber("2027-01-31"), -1))).toBe("2026-12-01");
    expect(dayText(stepDay("week", day, 1))).toBe("2026-12-31");
  });

  it("reads the same period for every week inside a month", () => {
    const week = (text: string) => readPeriod(calendarDays("week", dayNumber(text), monday));
    expect(week("2026-12-09")).toEqual(week("2026-12-16"));
    expect(dayText(week("2026-12-09").first)).toBe("2026-11-24");
    expect(dayText(week("2026-12-09").last)).toBe("2027-01-07");
  });
});

describe("overlapping time", () => {
  const places = (items: readonly OccurrenceItem[]) =>
    timeBlocks(items, day, wholeDay).map(({ item, left, width }) => [item.id, left, width]);

  it("gives each overlap its own column and rejoins afterwards", () => {
    expect(
      places([
        occurrence("a", at("2026-12-24T09:00", 60)),
        occurrence("b", at("2026-12-24T09:15", 60)),
        occurrence("c", at("2026-12-24T10:15", 30)),
      ]),
    ).toEqual([
      ["a", 0, 50],
      ["b", 50, 50],
      ["c", 0, 100],
    ]);
  });

  it("rests a clearly later block on the earlier one", () => {
    expect(
      places([
        occurrence("long", at("2026-12-24T09:00", 180)),
        occurrence("late", at("2026-12-24T10:00", 60)),
      ]),
    ).toEqual([
      ["long", 0, 100],
      ["late", 42, 58],
    ]);
  });

  it("splits a night over both days", () => {
    const night = occurrence("night", at("2026-12-24T23:00", 120));
    expect(timeBlocks([night], day, wholeDay)[0]).toMatchObject({
      from: 1380,
      to: 1440,
      continuesAfter: true,
    });
    expect(timeBlocks([night], day + 1, wholeDay)[0]).toMatchObject({
      from: 0,
      to: 60,
      continuesBefore: true,
    });
    expect(plannedMinutes([night], day)).toBe(60);
  });

  it("counts shared time once", () => {
    expect(
      plannedMinutes(
        [
          occurrence("a", at("2026-12-24T09:00", 120)),
          occurrence("b", at("2026-12-24T10:00", 30)),
          occurrence("c", at("2026-12-24T10:30", 60)),
        ],
        day,
      ),
    ).toBe(150);
  });
});

describe("a folded night", () => {
  const axis = dayAxis({ morning: 7, evening: 22 });
  const [before, after] = axis.folds;

  it("maps every minute to a place and back", () => {
    expect(axis.height).toBe(15 * HOUR + 80);
    expect([0, 420, 480, 1320, 1440].map((minute) => topOf(axis, minute))).toEqual([
      0,
      40,
      40 + HOUR,
      40 + 15 * HOUR,
      axis.height,
    ]);
    for (const shown of [axis, wholeDay, dayAxis({ morning: 0, evening: 20 })])
      for (const minute of [0, 90, 420, 725, 1320, 1400, 1440])
        expect(minuteAt(shown, topOf(shown, minute))).toBeCloseTo(minute);
    expect([419, 420, 1320, 1321].map((minute) => foldAt(axis, minute))).toEqual([
      before,
      null,
      null,
      after,
    ]);
  });

  it("keeps everything in it in sight and out of the day's columns", () => {
    const night = (id: string, start: string) => occurrence(id, at(`2026-12-24T${start}`, 30));
    const early = occurrence("early", at("2026-12-24T06:30", 60));
    const blocks = timeBlocks(
      [night("a", "01:00"), night("b", "03:00"), night("c", "06:30"), early, night("d", "23:00")],
      day,
      axis,
    );
    expect(blocks.map(({ item, top, left, width }) => [item.id, top, left, width])).toEqual([
      ["early", 40, 0, 100],
      ["a", 1, 0, 50],
      ["b", 1, 50, 50],
      ["c", 21, 0, 50],
      ["d", topOf(axis, 1320) + 21, 0, 100],
    ]);
    expect(blocks[0]).toMatchObject({ from: 420, to: 450, continuesBefore: true });
  });

  it("leaves a day between its two ends", () => {
    const hours = { morning: 7, evening: 22 };
    expect(moveDayEnd(hours, "morning", 21)).toEqual({ morning: 18, evening: 22 });
    expect(moveDayEnd(hours, "evening", 26)).toEqual({ morning: 7, evening: 24 });
  });
});

describe("the text of a block", () => {
  it("gets smaller before it is cut off", () => {
    const quarters = [1, 2, 3, 4].map((count) => blockText((count * HOUR) / 4 - 1));
    expect(quarters.map(({ fontSize, lines }) => [fontSize, lines])).toEqual([
      [10, 1],
      [12, 1],
      [12, 2],
      [12, 3],
    ]);
  });
});

describe("bars over days", () => {
  it("keeps one lane along a bar and puts due markers last", () => {
    const days = calendarDays("week", day, monday);
    const bars = barLanes(
      [
        date("due", allDaySlot(day, 1), true),
        occurrence("trip", allDaySlot(day - 1, 3)),
        occurrence("before", allDaySlot(day - 5, 3)),
        occurrence("call", at("2026-12-24T09:00", 30)),
      ],
      days,
    );
    expect(
      bars.map((bar) => [bar.item.id, bar.from, bar.to, bar.lane, bar.continuesBefore]),
    ).toEqual([
      ["before", 0, 0, 0, true],
      ["trip", 2, 4, 0, false],
      ["call", 3, 3, 1, false],
      ["due", 3, 3, 2, false],
    ]);
  });
});

describe("dropping", () => {
  const none = { minutes: 0, days: 0 };
  const time = (minute: number): DropZone => ({ kind: "time", day, minute });
  const slotOf = (subject: DragSubject, zone: DropZone, grab = none) => {
    const target = dropTarget(subject, zone, grab);
    return target?.kind === "slot" ? target.slot : target;
  };
  const move = (item: OccurrenceItem | DateItem): DragSubject => ({ kind: "move", item });
  const call = occurrence("call", at("2026-12-22T09:00", 45));

  it("keeps the point it was grabbed at and snaps to a quarter hour", () => {
    expect(slotOf(move(call), time(14 * 60 + 32), { minutes: 20, days: 0 })).toEqual(
      at("2026-12-24T14:15", 45),
    );
  });

  it("gives a Page from the tray the time its estimate asks for", () => {
    const subject: DragSubject = {
      kind: "page",
      page: page("p", "m"),
      dateRevision: null,
      dayOnly: false,
    };
    expect(slotOf(subject, time(600))).toEqual(at("2026-12-24T10:00", 120));
    expect(slotOf(subject, { kind: "all-day", day })).toEqual(allDaySlot(day, 1));
    expect(slotOf({ ...subject, dateRevision: 0, dayOnly: true }, time(600))).toEqual(
      allDaySlot(day, 1),
    );
  });

  it("keeps the time of day in a month and drops it in the all-day row", () => {
    expect(slotOf(move(call), { kind: "day", day })).toEqual(at("2026-12-24T09:00", 45));
    expect(slotOf(move(call), { kind: "all-day", day })).toEqual(allDaySlot(day, 1));
  });

  it("moves days by days and lets only a place go back to the tray", () => {
    const trip = occurrence("trip", allDaySlot(day - 3, 3));
    expect(slotOf(move(trip), { kind: "day", day }, { minutes: 0, days: 1 })).toEqual(
      allDaySlot(day - 1, 3),
    );
    expect(dropTarget(move(trip), { kind: "tray" }, none)).toEqual({ kind: "tray" });
    expect(
      dropTarget(move(date("due", allDaySlot(day, 1), true)), { kind: "tray" }, none),
    ).toBeNull();
  });

  it("keeps a time that is folded away, and takes others to the edge of the fold", () => {
    const morning: DropZone = { kind: "folded", day, fold: { from: 0, to: 420 } };
    const evening: DropZone = { kind: "folded", day, fold: { from: 1320, to: 1440 } };
    const early = occurrence("early", at("2026-12-22T03:00", 45));
    expect(slotOf(move(early), morning, { minutes: 30, days: 0 })).toEqual(
      at("2026-12-24T03:00", 45),
    );
    expect(slotOf(move(call), morning)).toEqual(at("2026-12-24T06:15", 45));
    expect(slotOf(move(call), evening)).toEqual(at("2026-12-24T22:00", 45));
    expect(
      slotOf({ kind: "resize-end", item: occurrence("late", at("2026-12-24T21:00", 30)) }, evening),
    ).toEqual(at("2026-12-24T21:00", 60));
  });

  it("resizes either edge without turning a time inside out", () => {
    const item = occurrence("call", at("2026-12-24T09:00", 60));
    expect(slotOf({ kind: "resize-end", item }, time(8 * 60))).toEqual(at("2026-12-24T09:00", 15));
    expect(slotOf({ kind: "resize-start", item }, time(12 * 60))).toEqual(
      at("2026-12-24T09:45", 15),
    );
    expect(
      slotOf({ kind: "resize-end", item }, { kind: "time", day: day + 1, minute: 60 }),
    ).toEqual(at("2026-12-24T09:00", 960));
  });

  it("draws a new time in either direction", () => {
    const subject: DragSubject = {
      kind: "new",
      anchor: wallMinutes("2026-12-24T10:00"),
      allDay: false,
    };
    expect(slotOf(subject, time(11 * 60))).toEqual(at("2026-12-24T10:00", 60));
    expect(slotOf(subject, time(9 * 60))).toEqual(at("2026-12-24T09:00", 75));
    expect(
      slotOf({ kind: "new", anchor: day, allDay: true }, { kind: "day", day: day - 2 }),
    ).toEqual(allDaySlot(day - 2, 3));
  });
});
