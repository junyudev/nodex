import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { CalendarPlaceSchema } from "../nodex-agent-tools/base-schemas";
import { idempotencyKeySchema } from "./idempotency-key";
import { toolInputSchema } from "./tool-input-schema";

/** More days than this say more than an Agent can weigh at once. */
export const MAX_CALENDAR_DAYS = 62;

const id = z.string().regex(/\S/, "Must contain a non-whitespace character").min(1).max(512);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const timeZone = z
  .string()
  .min(1)
  .max(256)
  .optional()
  .describe("IANA zone of every time in this call and its result. Defaults to this computer's.");

export const readCalendarSchema = z.strictObject({
  firstDay: day.describe("First day, YYYY-MM-DD."),
  lastDay: day.describe(`Last day, included; at most ${MAX_CALENDAR_DAYS} days in all.`),
  timeZone,
  viewId: id
    .optional()
    .describe("Read the Pages of one Calendar View instead of the person's whole calendar."),
  everyone: z
    .boolean()
    .optional()
    .describe("Also Pages assigned to other people. The default is the person's own work."),
  unscheduled: z
    .boolean()
    .optional()
    .describe("Also list open Pages with nothing planned ahead, most urgent first."),
});

export const readCalendarTool: Tool = {
  name: "read_calendar",
  description:
    "Read what is planned between two days: the times Pages are scheduled, their due dates, times suggested but not yet accepted, and events of the person's subscribed calendars, which Nodex cannot change. Set unscheduled to see what still needs a time. Read it before you plan or suggest times, and keep clear of what is already there.",
  inputSchema: toolInputSchema(readCalendarSchema),
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
};

const scheduleItem = z.strictObject({
  pageId: id,
  times: z
    .array(CalendarPlaceSchema)
    .min(1)
    .max(20)
    .optional()
    .describe("Where the Page goes; several split its work into sittings. Omit it to clear."),
  occurrenceKey: id
    .optional()
    .describe(
      "From read_calendar: move this one occurrence to the single time given, or clear only it, and leave the Page's other times alone.",
    ),
  note: z
    .string()
    .max(1_000)
    .optional()
    .describe("With suggest: why this time, in one short sentence the person reads."),
  repeat: z
    .strictObject({
      frequency: z.enum(["daily", "weekly", "monthly", "yearly"]),
      interval: z.number().int().min(1).max(999).optional().describe("Every how many. Default 1."),
      weekdays: z
        .array(z.number().int().min(0).max(6))
        .min(1)
        .max(7)
        .optional()
        .describe("For weekly; 0 is Sunday."),
      until: day.optional().describe("Last day it may repeat on."),
    })
    .optional()
    .describe("With set and one time."),
  reminders: z
    .array(z.number().int().min(0).max(40_320))
    .max(10)
    .optional()
    .describe("With set: minutes before the start. A whole day counts from 09:00."),
});

export const schedulePagesSchema = z.strictObject({
  mode: z
    .enum(["suggest", "set", "clear"])
    .describe(
      "suggest: the person accepts or declines each time on their calendar. set: it takes effect now. clear: the Page has no time ahead.",
    ),
  pages: z.array(scheduleItem).min(1).max(50),
  timeZone,
  idempotencyKey: idempotencyKeySchema.optional(),
});
export type SchedulePagesInput = z.infer<typeof schedulePagesSchema>;

export const schedulePagesTool: Tool = {
  name: "schedule_pages",
  description:
    "Plan when Pages are worked on. The calendar is the person's time: suggest unless they named the time or asked you to plan for them outright, then set. Suggesting again replaces your earlier suggestion for a Page, and set replaces its planned times. A due date is a separate Property, changed with set_page_properties. A Page set to Start automatically with an Agent Assignee waits for its scheduled time and starts then. To run Agent work on a timer without a Page, use automations_update.",
  inputSchema: toolInputSchema(schedulePagesSchema),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
};
