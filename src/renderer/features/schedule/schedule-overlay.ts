import type { DateValue } from "../../../shared/date-value";
import {
  allDaySlot,
  DAY_MINUTES,
  isAllDaySlot,
  slotStart,
  timedSlot,
  type Calendar,
  type CalendarEntry,
  type CalendarPage,
  type PageSchedule,
  type PageScheduleChange,
  type ScheduleOccurrence,
  type ScheduleProposal,
  type ScheduleSlot,
  type UnscheduledPages,
} from "../../../shared/page-schedule";

/**
 * What a person just changed, drawn before Core answers. These functions only move what is
 * already on screen; Core decides what the change means, and its next read replaces the guess.
 */
export type CalendarEdit =
  | {
      readonly kind: "schedule";
      readonly pageId: string;
      readonly change: PageScheduleChange;
      /** How the Page reads if the calendar has not shown it yet. */
      readonly page?: CalendarPage;
    }
  | {
      readonly kind: "date";
      readonly pageId: string;
      readonly propertyId: string;
      readonly value: DateValue | null;
      readonly page?: CalendarPage;
    };

const PENDING_KEY = "pending";

/** Whether an occurrence Core has not named yet: it can be seen, not edited. */
export const isPendingEntry = (entry: CalendarEntry): boolean =>
  entry.placement.kind === "occurrence" && entry.placement.key === PENDING_KEY;

/** The slot after the same step a neighbour took: moved as far, resized alike. */
const follow = (slot: ScheduleSlot, from: ScheduleSlot, to: ScheduleSlot): ScheduleSlot => {
  if (isAllDaySlot(to)) {
    const days =
      Math.floor(slotStart(to) / DAY_MINUTES) - Math.floor(slotStart(from) / DAY_MINUTES);
    return allDaySlot(Math.floor(slotStart(slot) / DAY_MINUTES) + days, to.length);
  }
  const day = Math.floor(slotStart(slot) / DAY_MINUTES) * DAY_MINUTES;
  const fromDay = Math.floor(slotStart(from) / DAY_MINUTES) * DAY_MINUTES;
  return timedSlot(day + (slotStart(to) - fromDay), to.length);
};

interface Placed {
  readonly key: string;
  readonly slot: ScheduleSlot;
  readonly repeating: boolean;
  readonly done: boolean;
  readonly proposal?: ScheduleProposal | null;
}

/** A suggestion people act on becomes the plan, under the key of the time it moves. */
const accept = (
  occurrences: readonly Placed[],
  key: string,
): { readonly occurrences: readonly Placed[]; readonly key: string } => {
  const suggested = occurrences.find((item) => item.key === key);
  if (!suggested?.proposal) return { occurrences, key };
  const { proposal, ...accepted } = suggested;
  const moved = occurrences.find((item) => item.key === proposal.replaces);
  return {
    key: moved?.key ?? key,
    occurrences: occurrences.flatMap((item) => {
      if (item === moved) return [];
      return item === suggested ? [{ ...accepted, key: moved?.key ?? key }] : [item];
    }),
  };
};

/** One Page's occurrences after a change. */
const change = (before: readonly Placed[], edit: PageScheduleChange): readonly Placed[] => {
  const { occurrences, key } =
    edit.kind === "move_occurrence" ||
    edit.kind === "set_occurrence_done" ||
    edit.kind === "accept_proposal"
      ? accept(before, edit.key)
      : {
          occurrences: edit.kind === "set" ? before.filter((item) => !item.proposal) : before,
          key: "key" in edit ? edit.key : null,
        };
  const placed = (slot: ScheduleSlot): Placed => ({
    key: PENDING_KEY,
    slot,
    repeating: false,
    done: false,
  });
  const target = occurrences.find((item) => item.key === key);
  const following = (item: Placed) =>
    target !== undefined && item.repeating && slotStart(item.slot) >= slotStart(target.slot);
  switch (edit.kind) {
    case "set": {
      const open = occurrences.find((item) => !item.done && !item.repeating);
      if (!open) return [...occurrences, placed(edit.slot)];
      return occurrences.map((item) => (item === open ? { ...item, slot: edit.slot } : item));
    }
    case "add_occurrence":
      return [...occurrences, placed(edit.slot)];
    case "move_occurrence": {
      if (!target) return occurrences;
      return occurrences.map((item) => {
        if (item === target) return { ...item, slot: edit.slot };
        return edit.scope === "following" && following(item)
          ? { ...item, slot: follow(item.slot, target.slot, edit.slot) }
          : item;
      });
    }
    case "remove_occurrence":
      return occurrences.filter(
        (item) => item !== target && !(edit.scope === "following" && following(item)),
      );
    case "set_occurrence_done":
      return occurrences.map((item) => (item === target ? { ...item, done: edit.done } : item));
    case "clear":
      return occurrences.filter((item) => item.done);
    // Core shows a suggestion once it has checked it.
    case "propose":
    case "accept_proposal":
    case "set_repeat":
    case "set_zone":
    case "set_reminders":
      return occurrences;
  }
};

const withPage = (calendar: Calendar, page: CalendarPage | undefined): readonly CalendarPage[] =>
  !page || calendar.pages.some((known) => known.page_id === page.page_id)
    ? calendar.pages
    : [...calendar.pages, page];

export const calendarAfter = (calendar: Calendar, edit: CalendarEdit): Calendar => {
  const pages = withPage(calendar, edit.page);
  const mine = (entry: CalendarEntry) =>
    entry.page_id === edit.pageId &&
    (edit.kind === "date"
      ? entry.placement.kind === "property" && entry.placement.property_id === edit.propertyId
      : entry.placement.kind === "occurrence");
  const others = calendar.entries.filter((entry) => !mine(entry));
  if (edit.kind === "date") {
    const known = calendar.entries.find(mine);
    if (!edit.value) return { ...calendar, entries: others };
    return {
      ...calendar,
      pages,
      entries: [
        ...others,
        {
          page_id: edit.pageId,
          slot: edit.value.slot,
          placement: {
            kind: "property",
            property_id: edit.propertyId,
            ranged: edit.value.ended,
            revision: known?.placement.kind === "property" ? known.placement.revision : 0,
          },
        },
      ],
    };
  }
  const occurrences = calendar.entries.flatMap((entry) =>
    mine(entry) && entry.placement.kind === "occurrence"
      ? [
          {
            slot: entry.slot,
            key: entry.placement.key,
            repeating: entry.placement.repeating,
            done: entry.placement.done,
            ...(entry.placement.proposal ? { proposal: entry.placement.proposal } : {}),
          },
        ]
      : [],
  );
  return {
    ...calendar,
    pages,
    entries: [
      ...others,
      ...change(occurrences, edit.change).map(({ slot, ...occurrence }): CalendarEntry => ({
        page_id: edit.pageId,
        slot,
        placement: { kind: "occurrence", ...occurrence },
      })),
    ],
  };
};

export const scheduleAfter = (
  schedule: PageSchedule | null,
  edit: CalendarEdit,
): PageSchedule | null => {
  if (edit.kind !== "schedule" || (schedule && schedule.page_id !== edit.pageId)) return schedule;
  if (edit.change.kind === "clear") return null;
  if (!schedule) {
    if (edit.change.kind !== "set" && edit.change.kind !== "add_occurrence") return null;
    const current: ScheduleOccurrence = {
      key: PENDING_KEY,
      slot: edit.change.slot,
      done: false,
      repeating: false,
    };
    return {
      page_id: edit.pageId,
      revision: 0,
      zone: null,
      reminders: [],
      repeat: (edit.change.kind === "set" ? edit.change.repeat : null) ?? null,
      current,
      occurrences: [current],
      done_count: 0,
    };
  }
  if (edit.change.kind === "set_zone") return { ...schedule, zone: edit.change.zone ?? null };
  if (edit.change.kind === "set_reminders")
    return { ...schedule, reminders: edit.change.reminders };
  if (edit.change.kind === "set_repeat") return { ...schedule, repeat: edit.change.repeat ?? null };
  const occurrences = change(schedule.occurrences, edit.change);
  const planned = occurrences.filter((item) => !item.proposal);
  return {
    ...schedule,
    occurrences,
    current:
      planned.find((item) => item.key === schedule.current?.key) ??
      planned.find((item) => !item.done) ??
      planned.at(-1) ??
      null,
  };
};

/** A Page with a place ahead leaves the tray; it returns only when Core reads it again. */
export const unscheduledAfter = (
  waiting: UnscheduledPages,
  edit: CalendarEdit,
): UnscheduledPages => {
  if (edit.kind !== "schedule") return waiting;
  const { kind } = edit.change;
  if (
    kind !== "set" &&
    kind !== "add_occurrence" &&
    kind !== "move_occurrence" &&
    kind !== "accept_proposal"
  )
    return waiting;
  const items = waiting.items.filter((item) => item.page.page_id !== edit.pageId);
  if (items.length === waiting.items.length) return waiting;
  return { items, total: waiting.total - 1 };
};
