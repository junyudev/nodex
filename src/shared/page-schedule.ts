import type { components } from "@nodex/core-protocol";
import { z } from "zod";
import type { CoreDatabaseViewPreferencesOverride } from "./core-database-view-preferences";

type Schemas = components["schemas"];
type LibraryRead = Schemas["LibraryReadRequest"]["read"];
type LibraryIntent = Schemas["LibraryApplyRequest"]["intent"];
type LibraryReadValue = Extract<
  Schemas["LibraryReadResponse"],
  { readonly status: "ok" }
>["payload"]["value"];

export type ScheduleSlot = Schemas["ScheduleSlot"];
export type ScheduleRepeat = Schemas["ScheduleRepeat"];
export type ScheduleFrequency = Schemas["ScheduleFrequency"];
export type ScheduleScope = Schemas["ScheduleScope"];
export type ScheduleOccurrence = Schemas["ScheduleOccurrence"];
export type ScheduleProposal = Schemas["ScheduleProposal"];
export type PageSchedule = Schemas["PageSchedule"];
export type PageScheduleDraft = Schemas["PageScheduleDraft"];
export type PageScheduleChange = Schemas["PageScheduleChange"];
export type PageScheduleEdit = Schemas["PageScheduleEdit"];
export type PageScheduleSnapshot = Schemas["PageScheduleSnapshot"];
export type PageScheduleCommit = Schemas["PageScheduleCommit"];
export type Calendar = Schemas["Calendar"];
export type CalendarEntry = Schemas["CalendarEntry"];
export type CalendarPage = Schemas["CalendarPage"];
export type CalendarScope = Schemas["CalendarScope"];
export type UnscheduledPages = Schemas["UnscheduledPages"];
export type CalendarEvent = Schemas["CalendarEvent"];
export type CalendarSources = Schemas["CalendarSources"];
export type CalendarDatabase = Schemas["CalendarDatabase"];
export type CalendarSubscription = Schemas["CalendarSubscription"];
export type CalendarFeedProblem = Schemas["CalendarFeedProblem"];
export type CalendarFeedAnswer = Schemas["CalendarFeedAnswer"];

export type ScheduleReadKind =
  | "page_schedule"
  | "calendar"
  | "calendar_sources"
  | "unscheduled_pages";
export type ScheduleRead = Extract<LibraryRead, { readonly kind: ScheduleReadKind }>;
export type ScheduleReadValue<Kind extends ScheduleReadKind = ScheduleReadKind> = Extract<
  LibraryReadValue,
  { readonly kind: Kind }
>;
export type ScheduleIntent = Extract<
  LibraryIntent,
  {
    readonly kind:
      | "change_page_schedules"
      | "restore_page_schedules"
      | "create_page_from_text"
      | "put_calendar_subscription"
      | "remove_calendar_subscription";
  }
>;

/** What one read saw, with the position it saw it at. */
export interface ScheduleReadResult<Kind extends ScheduleReadKind = ScheduleReadKind> {
  readonly value: ScheduleReadValue<Kind>;
  readonly storeEpoch: string;
  readonly commitSeq: number;
}

export interface ScheduleApplyInput {
  readonly operationId: string;
  readonly intent: ScheduleIntent;
}

export interface ScheduleApplyValue {
  readonly schedules: readonly PageScheduleCommit[];
  readonly createdPageId: string | null;
}

/*
 * Core owns what a schedule may say. These schemas only establish the shape a renderer or a
 * Host caller sent, so a malformed request fails with its field's name.
 */
const id = z.string().min(1).max(512);
const zone = z.string().min(1).max(256).nullable();
const slot = z.strictObject({
  start: z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/u),
  length: z.number().int().min(1),
});
const repeat = z.strictObject({
  frequency: z.enum(["daily", "weekly", "monthly", "yearly"]),
  interval: z.number().int().min(1).max(999),
  weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  until: z.string().nullable().optional(),
});
const reminders = z.array(z.number().int().min(0)).max(10);
const scope = z.enum(["one", "following"]);

export const pageScheduleDraftSchema = z.strictObject({
  slot,
  repeat: repeat.nullable().optional(),
  reminders: reminders.optional(),
  zone: zone.optional(),
}) satisfies z.ZodType<PageScheduleDraft>;

export const pageScheduleChangeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("set"), slot, repeat: repeat.nullable().optional() }),
  z.strictObject({ kind: z.literal("add_occurrence"), slot }),
  z.strictObject({ kind: z.literal("move_occurrence"), key: id, slot, scope: scope.optional() }),
  z.strictObject({ kind: z.literal("remove_occurrence"), key: id, scope: scope.optional() }),
  z.strictObject({ kind: z.literal("set_occurrence_done"), key: id, done: z.boolean() }),
  z.strictObject({ kind: z.literal("set_repeat"), key: id, repeat: repeat.nullable().optional() }),
  z.strictObject({ kind: z.literal("set_zone"), zone: zone.optional() }),
  z.strictObject({ kind: z.literal("set_reminders"), reminders }),
  z.strictObject({ kind: z.literal("clear") }),
  z.strictObject({
    kind: z.literal("propose"),
    slots: z.array(slot).min(1).max(20),
    note: z.string().max(1_000).nullable().optional(),
  }),
  z.strictObject({ kind: z.literal("accept_proposal"), key: id }),
]) satisfies z.ZodType<PageScheduleChange>;

const isRecord = (value: unknown): boolean => typeof value === "object" && value !== null;

/** How a person sees a View passes through; Core reads and checks it with the View itself. */
const calendarScope = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("library"), assigned_to_me: z.boolean().optional() }),
  z.strictObject({
    kind: z.literal("view"),
    view_id: id,
    preferences_override: z.custom<CoreDatabaseViewPreferencesOverride>(isRecord).optional(),
  }),
]);

export const scheduleReadSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("page_schedule"), page_id: id, zone: zone.optional() }),
  z.strictObject({
    kind: z.literal("calendar"),
    scope: calendarScope,
    first_day: z.string(),
    last_day: z.string(),
    zone: zone.optional(),
  }),
  z.strictObject({ kind: z.literal("calendar_sources") }),
  z.strictObject({
    kind: z.literal("unscheduled_pages"),
    scope: calendarScope,
    query: z.string().max(1_000).nullable().optional(),
    zone: zone.optional(),
  }),
]) satisfies z.ZodType<ScheduleRead>;

/** A snapshot is what Core returned, so it passes through as it came. */
const snapshot = z.custom<PageScheduleSnapshot>(
  (value) => typeof value === "object" && value !== null && "page_id" in value,
);

export const scheduleApplySchema = z.strictObject({
  operationId: id,
  intent: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("change_page_schedules"),
      zone: zone.optional(),
      edits: z
        .array(z.strictObject({ page_id: id, change: pageScheduleChangeSchema }))
        .min(1)
        .max(200),
    }),
    z.strictObject({
      kind: z.literal("restore_page_schedules"),
      zone: zone.optional(),
      snapshots: z.array(snapshot).min(1).max(200),
    }),
    // A Page written straight onto the calendar.
    z.strictObject({
      kind: z.literal("create_page_from_text"),
      title_markdown: z.string().max(10_000),
      markdown: z.literal(""),
      destination: z.discriminatedUnion("kind", [
        z.strictObject({ kind: z.literal("library") }),
        z.strictObject({
          kind: z.literal("data_source"),
          data_source_id: id,
          view_id: id.nullable().optional(),
        }),
      ]),
      values: z
        .array(z.strictObject({ property_id: id, value: z.unknown() }))
        .max(1)
        .optional(),
      schedule: pageScheduleDraftSchema.nullable().optional(),
    }),
    z.strictObject({
      kind: z.literal("put_calendar_subscription"),
      subscription_id: id,
      url: z.string().max(4_096),
      name: z.string().max(200).nullable().optional(),
    }),
    z.strictObject({ kind: z.literal("remove_calendar_subscription"), subscription_id: id }),
  ]),
}) satisfies z.ZodType<ScheduleApplyInput>;

export const DAY_MINUTES = 1440;

/** Days since 1970-01-01 of a `YYYY-MM-DD` day. */
export const dayNumber = (day: string): number =>
  Date.parse(`${day.slice(0, 10)}T00:00:00Z`) / 86_400_000;

export const dayText = (day: number): string =>
  new Date(day * 86_400_000).toISOString().slice(0, 10);

/** 0 is Sunday, as in a repeat's weekdays. */
export const weekdayOf = (day: number): number => (((day + 4) % 7) + 7) % 7;

export const isAllDaySlot = (value: ScheduleSlot): boolean => value.start.length === 10;

/**
 * A wall-clock time as minutes since 1970-01-01 00:00, without a zone. Every position on a
 * calendar is one of these, so drawing and dragging never meet a clock change.
 */
export const wallMinutes = (start: string): number =>
  dayNumber(start) * DAY_MINUTES +
  (start.length === 10 ? 0 : Number(start.slice(11, 13)) * 60 + Number(start.slice(14, 16)));

export const slotStart = (value: ScheduleSlot): number => wallMinutes(value.start);

/** The first minute after the slot. */
export const slotEnd = (value: ScheduleSlot): number =>
  slotStart(value) + value.length * (isAllDaySlot(value) ? DAY_MINUTES : 1);

export const timedSlot = (start: number, minutes: number): ScheduleSlot => {
  const day = Math.floor(start / DAY_MINUTES);
  const minute = start - day * DAY_MINUTES;
  const two = (value: number) => String(value).padStart(2, "0");
  return {
    start: `${dayText(day)}T${two(Math.floor(minute / 60))}:${two(minute % 60)}`,
    length: minutes,
  };
};

export const allDaySlot = (day: number, days: number): ScheduleSlot => ({
  start: dayText(day),
  length: days,
});

export const sameSlot = (left: ScheduleSlot, right: ScheduleSlot): boolean =>
  left.start === right.start && left.length === right.length;

/** Where an instant falls on the reader's clock. */
export const wallTime = (instant: Date): number =>
  Math.floor((instant.getTime() - instant.getTimezoneOffset() * 60_000) / 60_000);

/** The instant a wall-clock time names on the reader's clock. */
export const instantOf = (wall: number): Date => {
  const clock = new Date(wall * 60_000);
  const year = clock.getUTCFullYear();
  const instant = new Date(
    year,
    clock.getUTCMonth(),
    clock.getUTCDate(),
    clock.getUTCHours(),
    clock.getUTCMinutes(),
  );
  // A two-digit year otherwise means one in the last century.
  if (year < 100) instant.setFullYear(year);
  return instant;
};

/** The Schedule field of a time that follows its reader; `parseDateValue` reads it back. */
export const scheduleValue = (value: ScheduleSlot): string => {
  if (isAllDaySlot(value))
    return value.length === 1
      ? value.start
      : `${value.start}/${dayText(dayNumber(value.start) + value.length - 1)}`;
  return `${value.start}/${timedSlot(slotEnd(value), 0).start}`;
};
