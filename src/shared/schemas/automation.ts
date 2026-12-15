import { z } from "zod";

const boundedText = (maxBytes: number) =>
  z.string().regex(/\S/, "Must contain a non-whitespace character").min(1).max(maxBytes);

const eventFilter = z.strictObject({
  sourceId: boundedText(512).nullable(),
  repositories: z.array(boundedText(512)).max(100),
  events: z
    .array(
      z.enum([
        "new_issue",
        "new_pr",
        "comment",
        "review",
        "check_failed",
        "check_passed",
        "label_added",
        "label_removed",
      ]),
    )
    .min(1)
    .max(8),
  labels: z.array(boundedText(100)).max(100),
  actorClass: z.enum(["person", "any"]),
});

export const AutomationEventTriggerSchema = z.strictObject({
  kind: z.literal("event"),
  filter: eventFilter,
});

export const AutomationClockTriggerInputSchema = z.strictObject({
  kind: z.literal("clock"),
  rrule: boundedText(16 * 1024),
  timezone: boundedText(512).optional(),
});

/** A script trigger checks every 30 seconds to every 24 hours. */
export const AUTOMATION_SCRIPT_INTERVAL_MS = { min: 30_000, max: 86_400_000 } as const;

export const AutomationScriptTriggerInputSchema = z.strictObject({
  kind: z.literal("script"),
  command: boundedText(8 * 1024),
  intervalMs: z
    .number()
    .int()
    .min(AUTOMATION_SCRIPT_INTERVAL_MS.min)
    .max(AUTOMATION_SCRIPT_INTERVAL_MS.max),
  workingDirectory: boundedText(16 * 1024).optional(),
});

export const AutomationTriggerInputSchema = z.discriminatedUnion("kind", [
  AutomationClockTriggerInputSchema,
  AutomationEventTriggerSchema,
  AutomationScriptTriggerInputSchema,
]);

/** A heartbeat continues its chat on a clock or once per new script record. */
export const AutomationHeartbeatTriggerInputSchema = z.discriminatedUnion("kind", [
  AutomationClockTriggerInputSchema,
  AutomationScriptTriggerInputSchema,
]);

export const AutomationTriggerSchema = z.discriminatedUnion("kind", [
  AutomationClockTriggerInputSchema.extend({
    timezone: AutomationClockTriggerInputSchema.shape.timezone.unwrap(),
    nextRunAt: z.number().nullable(),
  }),
  AutomationEventTriggerSchema,
  AutomationScriptTriggerInputSchema.extend({
    workingDirectory: AutomationScriptTriggerInputSchema.shape.workingDirectory.unwrap(),
    nextCheckAt: z.number().nullable(),
  }),
]);
