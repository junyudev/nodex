import type { DateValue } from "../../../../shared/date-value";
import {
  DAY_MINUTES,
  dayNumber,
  dayText,
  isAllDaySlot,
  slotEnd,
  slotStart,
  weekdayOf,
  type CalendarPage,
  type ScheduleProposal,
  type ScheduleSlot,
} from "../../../../shared/page-schedule";
import { foldOf, heightOf, topOf, type DayAxis, type Stretch } from "./day-axis";

/**
 * What a calendar draws and where. Days are day numbers and times are wall-clock minutes, so
 * none of this knows about time zones, the DOM or React.
 */

export type CalendarMode = "day" | "three" | "week" | "month";

export const dayOf = (wall: number): number => Math.floor(wall / DAY_MINUTES);
export const minuteOf = (wall: number): number => wall - dayOf(wall) * DAY_MINUTES;
export const isWeekend = (day: number): boolean => weekdayOf(day) === 0 || weekdayOf(day) === 6;

export const firstDayOfMonth = (day: number): number => dayNumber(`${dayText(day).slice(0, 7)}-01`);

/** The same day some months away, or the last day of a shorter month. */
export const addMonths = (day: number, months: number): number => {
  const text = dayText(day);
  const target = new Date(
    Date.UTC(Number(text.slice(0, 4)), Number(text.slice(5, 7)) - 1 + months),
  );
  const first = target.getTime() / 86_400_000;
  const length = firstDayOfMonth(first + 31) - first;
  return first + Math.min(Number(text.slice(8, 10)), length) - 1;
};

export const startOfWeek = (day: number, firstWeekday: number): number =>
  day - ((weekdayOf(day) - firstWeekday + 7) % 7);

const span = (first: number, count: number): number[] =>
  Array.from({ length: count }, (_, index) => first + index);

/** The days a mode shows around a day. A month always starts and ends on whole weeks. */
export const calendarDays = (
  mode: CalendarMode,
  day: number,
  { firstWeekday, weekends }: { readonly firstWeekday: number; readonly weekends: boolean },
): readonly number[] => {
  const shown = (days: number[]) => (weekends ? days : days.filter((item) => !isWeekend(item)));
  switch (mode) {
    case "day":
      return [day];
    case "three":
      return shown(span(day, 7)).slice(0, 3);
    case "week":
      return shown(span(startOfWeek(day, firstWeekday), 7));
    case "month": {
      const first = firstDayOfMonth(day);
      const start = startOfWeek(first, firstWeekday);
      const last = addMonths(first, 1) - 1;
      return shown(span(start, Math.ceil((last - start + 1) / 7) * 7));
    }
  }
};

export const stepDay = (mode: CalendarMode, day: number, by: number): number =>
  mode === "month"
    ? addMonths(firstDayOfMonth(day), by)
    : day + by * (mode === "day" ? 1 : mode === "three" ? 3 : 7);

/**
 * What to read for the days on screen: their whole months and a week either side, so the next
 * week is already there and moving within a month reads nothing.
 */
export const readPeriod = (
  days: readonly number[],
): { readonly first: number; readonly last: number } => ({
  first: firstDayOfMonth(days[0]!) - 7,
  last: addMonths(firstDayOfMonth(days.at(-1)!), 1) + 6,
});

interface ItemBase {
  readonly id: string;
  readonly title: string;
  readonly slot: ScheduleSlot;
  /** A CSS colour, or `null` for the calendar's own. */
  readonly color: string | null;
  readonly done: boolean;
}

/** One time a Page happens. */
export interface OccurrenceItem extends ItemBase {
  readonly kind: "occurrence";
  readonly page: CalendarPage;
  readonly key: string;
  readonly repeating: boolean;
  /** Committed only on this screen so far: it can be seen, not edited. */
  readonly pending: boolean;
  /** A time someone suggested. Moving it accepts it, and removing it declines it. */
  readonly proposal: ScheduleProposal | null;
}

/** The value of a Date Property. */
export interface DateItem extends ItemBase {
  readonly kind: "date";
  readonly page: CalendarPage;
  readonly propertyId: string;
  readonly revision: number;
  /** Whether the value names its end. */
  readonly ranged: boolean;
  /** Drawn as a flag beside the plan rather than as the plan itself. */
  readonly marker: boolean;
}

/** Something from a calendar Nodex only reads. */
export interface EventItem extends ItemBase {
  readonly kind: "event";
  readonly calendarId: string;
  readonly location: string | null;
  readonly url: string | null;
  readonly notes: string | null;
}

export type CalendarItem = OccurrenceItem | DateItem | EventItem;

export const dateOf = ({ slot, ranged }: DateItem): DateValue => ({ slot, ended: ranged });
export type PageItem = Exclude<CalendarItem, EventItem>;

export const isEditableItem = (item: CalendarItem): item is OccurrenceItem | DateItem =>
  item.kind !== "event" && !(item.kind === "occurrence" && item.pending);

export const isSuggestedItem = (item: CalendarItem): item is OccurrenceItem =>
  item.kind === "occurrence" && item.proposal !== null;

/** Whether the time comes after the day the Page is due. */
export const isPastDue = (page: CalendarPage, slot: ScheduleSlot): boolean =>
  page.due_date != null && dayOf(slotStart(slot)) > dayNumber(page.due_date);

const byStart = (left: ScheduleSlot, right: ScheduleSlot): number =>
  slotStart(left) - slotStart(right) || slotEnd(right) - slotEnd(left);

/** The part of a timed item that lies on one day, in minutes of that day. */
interface DayPiece extends Stretch {
  readonly item: CalendarItem;
  readonly continuesBefore: boolean;
  readonly continuesAfter: boolean;
}

/** A piece where it is drawn. */
export interface TimeBlock extends DayPiece {
  readonly top: number;
  readonly height: number;
  /** Percentages of the day's width. */
  readonly left: number;
  readonly width: number;
}

/** A shorter block is still drawn this long, so it takes this long when blocks share a column. */
const MIN_BLOCK_MINUTES = 15;
/** How far apart two overlapping starts must be for the later block to rest on the earlier one. */
const CASCADE_MINUTES = 40;
const CASCADE_LEFT = 42;

const dayPieces = (items: readonly CalendarItem[], day: number): readonly DayPiece[] => {
  const midnight = day * DAY_MINUTES;
  return items
    .filter(
      (item) =>
        !isAllDaySlot(item.slot) &&
        item.slot.length < DAY_MINUTES &&
        slotStart(item.slot) < midnight + DAY_MINUTES &&
        slotEnd(item.slot) > midnight,
    )
    .sort((left, right) => byStart(left.slot, right.slot) || left.id.localeCompare(right.id))
    .map((item) => {
      const from = slotStart(item.slot) - midnight;
      const to = slotEnd(item.slot) - midnight;
      return {
        item,
        from: Math.max(0, from),
        to: Math.min(DAY_MINUTES, to),
        continuesBefore: from < 0,
        continuesAfter: to > DAY_MINUTES,
      };
    });
};

/** Pieces side by side where they overlap. */
const inColumns = (pieces: readonly DayPiece[], axis: DayAxis): readonly TimeBlock[] => {
  const blocks: TimeBlock[] = [];
  let group: { readonly piece: DayPiece; readonly column: number; readonly end: number }[] = [];
  const settle = () => {
    const columns = Math.max(0, ...group.map((member) => member.column)) + 1;
    const cascade =
      columns === 2 &&
      group.every(
        (member, index) =>
          index === 0 || member.piece.from - group[index - 1]!.piece.from >= CASCADE_MINUTES,
      );
    for (const { piece, column } of group) {
      const left = cascade ? column * CASCADE_LEFT : (column / columns) * 100;
      blocks.push({
        ...piece,
        top: topOf(axis, piece.from),
        height: heightOf(axis, piece),
        left,
        width: cascade ? 100 - left : 100 / columns,
      });
    }
    group = [];
  };
  for (const piece of pieces) {
    if (group.every((member) => member.end <= piece.from)) settle();
    const taken = new Set(
      group.filter((member) => member.end > piece.from).map((member) => member.column),
    );
    let column = 0;
    while (taken.has(column)) column += 1;
    group.push({ piece, column, end: Math.max(piece.to, piece.from + MIN_BLOCK_MINUTES) });
  }
  settle();
  return blocks;
};

/**
 * Everything in a folded stretch, in two rows of the strip. It is out of the way there, not out
 * of sight: more of it gets narrower, and nothing is left out.
 */
const inFold = (
  pieces: readonly DayPiece[],
  axis: DayAxis,
  fold: Stretch,
): readonly TimeBlock[] => {
  const top = topOf(axis, fold.from);
  const row = (topOf(axis, fold.to) - top) / 2;
  const columns = Math.ceil(pieces.length / 2);
  return pieces.map((piece, index) => {
    // One on its own stands in the half of the night it belongs to.
    const second =
      pieces.length === 1
        ? piece.from + piece.to > fold.from + fold.to
        : Math.floor(index / columns) === 1;
    return {
      ...piece,
      top: top + (second ? row : 0) + 1,
      height: row - 2,
      left: ((index % columns) / columns) * 100,
      width: 100 / columns,
    };
  });
};

/** The timed items of one day, each where the day's axis puts it. */
export const timeBlocks = (
  items: readonly CalendarItem[],
  day: number,
  axis: DayAxis,
): readonly TimeBlock[] => {
  const { open } = axis;
  const pieces = dayPieces(items, day);
  return [
    ...inColumns(
      pieces
        .filter((piece) => !foldOf(axis, piece))
        // What reaches into a fold is cut off at its edge, like a night at midnight.
        .map((piece) => ({
          item: piece.item,
          from: Math.max(open.from, piece.from),
          to: Math.min(open.to, piece.to),
          continuesBefore: piece.continuesBefore || piece.from < open.from,
          continuesAfter: piece.continuesAfter || piece.to > open.to,
        })),
      axis,
    ),
    ...axis.folds.flatMap((fold) =>
      inFold(
        pieces.filter((piece) => foldOf(axis, piece) === fold),
        axis,
        fold,
      ),
    ),
  ];
};

/** An item drawn as a bar over the days it covers. */
export interface Bar {
  readonly item: CalendarItem;
  /** Positions among the days on screen, both included. */
  readonly from: number;
  readonly to: number;
  readonly lane: number;
  readonly continuesBefore: boolean;
  readonly continuesAfter: boolean;
}

/** All-day work first, then timed work, then the due markers that only point at a day. */
const barRank = (item: CalendarItem): number =>
  item.kind === "date" && item.marker ? 2 : isAllDaySlot(item.slot) ? 0 : 1;

/** Items as bars in as few lanes as they fit. A lane never changes along one bar. */
export const barLanes = (
  items: readonly CalendarItem[],
  days: readonly number[],
): readonly Bar[] => {
  const lanes: { readonly from: number; readonly to: number }[][] = [];
  return items
    .flatMap((item) => {
      const first = dayOf(slotStart(item.slot));
      // A night's work belongs to the day it starts; a longer time covers every day it touches.
      const last =
        isAllDaySlot(item.slot) || item.slot.length >= DAY_MINUTES
          ? dayOf(slotEnd(item.slot) - 1)
          : first;
      const from = days.findIndex((day) => day >= first && day <= last);
      if (from < 0) return [];
      const to = days.findLastIndex((day) => day >= first && day <= last);
      return [
        {
          item,
          from,
          to,
          continuesBefore: first < days[from]!,
          continuesAfter: last > days[to]!,
        },
      ];
    })
    .sort(
      (left, right) =>
        barRank(left.item) - barRank(right.item) ||
        left.from - right.from ||
        right.to - right.from - (left.to - left.from) ||
        byStart(left.item.slot, right.item.slot) ||
        left.item.id.localeCompare(right.item.id),
    )
    .map((bar) => {
      let lane = 0;
      while (lanes[lane]?.some((other) => other.from <= bar.to && other.to >= bar.from)) lane += 1;
      (lanes[lane] ??= []).push(bar);
      return { ...bar, lane };
    });
};

export const isBarItem = (item: CalendarItem): boolean =>
  isAllDaySlot(item.slot) || item.slot.length >= DAY_MINUTES;

/** Minutes planned on a day, which is how full it is. Overlapping time counts once, and a
 * suggestion counts only once it is accepted. */
export const plannedMinutes = (items: readonly CalendarItem[], day: number): number => {
  const from = day * DAY_MINUTES;
  let total = 0;
  let until = from;
  for (const item of items
    .filter((candidate) => !isBarItem(candidate) && !isSuggestedItem(candidate))
    .sort((left, right) => byStart(left.slot, right.slot))) {
    const start = Math.max(until, slotStart(item.slot));
    const end = Math.min(from + DAY_MINUTES, slotEnd(item.slot));
    if (end <= start) continue;
    total += end - start;
    until = end;
  }
  return total;
};

const ESTIMATE_MINUTES: Readonly<Record<string, number>> = {
  xs: 30,
  s: 60,
  m: 120,
  l: 240,
  xl: 240,
};

/** How long a Page gets when it is first put on the calendar. */
export const estimatedMinutes = (page: CalendarPage | null): number =>
  ESTIMATE_MINUTES[page?.estimate ?? ""] ?? 60;
