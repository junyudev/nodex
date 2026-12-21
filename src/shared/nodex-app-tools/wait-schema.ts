import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { idempotencyKeySchema } from "./idempotency-key";
import { toolInputSchema } from "./tool-input-schema";

/** The longest a chat may wait for one thing: a week. */
export const MAX_WAIT_MINUTES = 7 * 24 * 60;

const withinMinutes = z
  .number()
  .int()
  .min(1)
  .max(MAX_WAIT_MINUTES)
  .describe(
    "Deadline in minutes. Defaults: checks 120, review 1440, merge 10080. Past it, Nodex wakes you anyway.",
  );

export const waitForSchema = z.union([
  z.strictObject({
    pullRequest: z.strictObject({
      url: z.string().url().max(4096).describe("GitHub pull request URL."),
      until: z
        .enum(["checks", "review", "merge"])
        .optional()
        .describe(
          "checks (default): every CI check on its current head has finished. review: a new review arrives. merge: it is merged or closed.",
        ),
    }),
    withinMinutes: withinMinutes.optional(),
    idempotencyKey: idempotencyKeySchema.optional(),
  }),
  z.strictObject({
    at: z.iso.datetime({ offset: true }).describe("Wake at this time (ISO 8601), within a week."),
    idempotencyKey: idempotencyKeySchema.optional(),
  }),
]);
export type WaitForInput = z.infer<typeof waitForSchema>;

export const waitForTool: Tool = {
  name: "wait_for",
  description:
    "Wait for something outside this computer that takes minutes or longer, or for a time that must survive restarts, then end your turn. Give exactly one of pullRequest (its CI checks, a new review or its merge) or at (a time). Nodex watches it and wakes this chat exactly once: when it happens, when the deadline passes, or if Nodex can no longer watch it. Commands, builds, tests and processes on this computer are not waits: run them with your own background tools, which tell you when they end. Use this instead of polling or sleeping, and never end a turn promising to check later without a wait. Waiting tells nobody until you finish after the wake; when you need the person, ask instead. If CI has already finished, the result returns at once and nothing waits. Fails with the reason when Nodex cannot watch it now.",
  inputSchema: toolInputSchema(waitForSchema),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
};

export const cancelWaitSchema = z.strictObject({
  waitId: z.string().regex(/\S/, "Wait is required").min(1).max(512),
});
export const cancelWaitTool: Tool = {
  name: "cancel_wait",
  description:
    "Stop one of this chat's waits without being woken, for example after you checked the result yourself.",
  inputSchema: toolInputSchema(cancelWaitSchema),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
};
