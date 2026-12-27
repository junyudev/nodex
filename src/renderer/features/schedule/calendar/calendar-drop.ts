import { isDayOnly } from "../../../../shared/date-value";
import {
  allDaySlot,
  DAY_MINUTES,
  isAllDaySlot,
  slotEnd,
  slotStart,
  timedSlot,
  type CalendarPage,
  type ScheduleSlot,
} from "../../../../shared/page-schedule";
import type { Stretch } from "./day-axis";
import {
  dayOf,
  estimatedMinutes,
  minuteOf,
  type DateItem,
  type OccurrenceItem,
} from "./calendar-model";

/** Every change a pointer makes on a calendar is one of these, wherever it starts. */
export type DragSubject =
  | {
      readonly kind: "move" | "resize-start" | "resize-end";
      readonly item: OccurrenceItem | DateItem;
    }
  /**
   * A Page from the tray. `dateRevision` belongs to the empty Date Property this calendar places
   * Pages by, and is `null` where their schedule does; `dayOnly` is a date without a time.
   */
  | {
      readonly kind: "page";
      readonly page: CalendarPage;
      readonly dateRevision: number | null;
      readonly dayOnly: boolean;
    }
  /** An empty stretch of time, pressed at `slot`. */
  | { readonly kind: "new"; readonly anchor: number; readonly allDay: boolean };

/** What the pointer is over. */
export type DropZone =
  | { readonly kind: "time"; readonly day: number; readonly minute: number }
  /** Hours that are folded into a strip, which says no more than that it is somewhere in them. */
  | { readonly kind: "folded"; readonly day: number; readonly fold: Stretch }
  | { readonly kind: "all-day"; readonly day: number }
  /** A day as a whole, in a month: work keeps its time of day there. */
  | { readonly kind: "day"; readonly day: number }
  | { readonly kind: "tray" };

export type DropTarget =
  | { readonly kind: "slot"; readonly slot: ScheduleSlot }
  | { readonly kind: "tray" };

/** Where on the thing the press landed, so it does not jump under the pointer. */
export interface Grab {
  readonly minutes: number;
  readonly days: number;
}

export const SNAP_MINUTES = 15;
const snap = (minute: number): number => Math.round(minute / SNAP_MINUTES) * SNAP_MINUTES;
const clamp = (value: number, low: number, high: number): number =>
  Math.min(high, Math.max(low, value));

const slotTarget = (slot: ScheduleSlot): DropTarget => ({ kind: "slot", slot });

const newTarget = (
  subject: Extract<DragSubject, { readonly kind: "new" }>,
  zone: DropZone,
): DropTarget | null => {
  if (zone.kind === "tray") return null;
  if (subject.allDay) {
    const first = Math.min(subject.anchor, zone.day);
    return slotTarget(allDaySlot(first, Math.max(subject.anchor, zone.day) - first + 1));
  }
  if (zone.kind !== "time") return null;
  const from = subject.anchor;
  const to = dayOf(from) * DAY_MINUTES + clamp(snap(zone.minute), 0, DAY_MINUTES);
  // The quarter hour the press landed in always belongs to the range.
  if (to <= from) return slotTarget(timedSlot(to, from + SNAP_MINUTES - to));
  return slotTarget(timedSlot(from, Math.max(SNAP_MINUTES, to - from)));
};

const resizeTarget = (
  slot: ScheduleSlot,
  edge: "resize-start" | "resize-end",
  zone: DropZone,
): DropTarget | null => {
  if (zone.kind === "tray") return null;
  if (isAllDaySlot(slot)) {
    const first = dayOf(slotStart(slot));
    const last = first + slot.length - 1;
    if (edge === "resize-end")
      return slotTarget(allDaySlot(first, Math.max(1, zone.day - first + 1)));
    const start = Math.min(zone.day, last);
    return slotTarget(allDaySlot(start, last - start + 1));
  }
  if (zone.kind !== "time") return null;
  const at = zone.day * DAY_MINUTES + clamp(snap(zone.minute), 0, DAY_MINUTES);
  if (edge === "resize-end") {
    const start = slotStart(slot);
    return slotTarget(timedSlot(start, Math.max(SNAP_MINUTES, at - start)));
  }
  const end = slotEnd(slot);
  const start = Math.min(at, end - SNAP_MINUTES);
  return slotTarget(timedSlot(start, end - start));
};

const pageOf = (subject: DragSubject): CalendarPage | null =>
  subject.kind === "new" ? null : subject.kind === "page" ? subject.page : subject.item.page;

/**
 * What a folded stretch means for a drag: work that is in those hours keeps its time, and anything
 * else goes as far as their edge.
 */
const minuteInFold = (subject: DragSubject, { from, to }: Stretch): number => {
  const edge = from === 0 ? to : from;
  if (subject.kind !== "move" && subject.kind !== "page") return edge;
  const slot = subject.kind === "move" ? subject.item.slot : null;
  const timed = slot && !isAllDaySlot(slot) ? slot : null;
  if (timed) {
    const minute = minuteOf(slotStart(timed));
    if (minute >= from && minute < to) return minute;
  }
  const length = timed?.length ?? estimatedMinutes(pageOf(subject));
  return from === 0 ? Math.max(0, to - length) : from;
};

/** Where a drag would leave its subject, or `null` where it cannot go. */
export const dropTarget = (subject: DragSubject, zone: DropZone, grab: Grab): DropTarget | null => {
  if (zone.kind === "folded")
    return dropTarget(
      subject,
      { kind: "time", day: zone.day, minute: minuteInFold(subject, zone.fold) },
      { ...grab, minutes: 0 },
    );
  if (subject.kind === "new") return newTarget(subject, zone);
  if (subject.kind === "resize-start" || subject.kind === "resize-end")
    return resizeTarget(subject.item.slot, subject.kind, zone);

  const item = subject.kind === "move" ? subject.item : null;
  if (zone.kind === "tray") {
    // A due date is not a place on the calendar that could be given up.
    if (item?.kind === "date" && item.marker) return null;
    return { kind: "tray" };
  }

  const dayOnly = item
    ? item.kind === "date" && isDayOnly(item.propertyId)
    : subject.kind === "page" && subject.dayOnly;
  if (dayOnly) return slotTarget(allDaySlot(zone.day, 1));

  const slot = item?.slot ?? null;
  const allDay = slot !== null && isAllDaySlot(slot);
  if (zone.kind === "time") {
    const minutes = slot && !allDay ? slot.length : estimatedMinutes(pageOf(subject));
    const grabbed = slot && !allDay ? grab.minutes : 0;
    const start =
      zone.day * DAY_MINUTES +
      clamp(
        snap(zone.minute - grabbed),
        grabbed > zone.minute ? -DAY_MINUTES : 0,
        DAY_MINUTES - SNAP_MINUTES,
      );
    return slotTarget(timedSlot(start, minutes));
  }
  if (zone.kind === "day" && slot && !allDay)
    return slotTarget(
      timedSlot((zone.day - grab.days) * DAY_MINUTES + minuteOf(slotStart(slot)), slot.length),
    );
  return slotTarget(allDaySlot(zone.day - (allDay ? grab.days : 0), allDay ? slot.length : 1));
};
