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
    "Deadline in minutes. Defaults: checks 120, review 1440, merge 10080, script 60. Past it, Nodex wakes you anyway.",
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
  z.strictObject({
    script: z.strictObject({
      command: z
        .string()
        .regex(/\S/, "Command is empty")
        .max(4000)
        .describe(
          "Shell command run in this chat's folder. Print something and exit 0 when the condition holds; print nothing while it does not; a non-zero exit is a failure.",
        ),
      label: z
        .string()
        .regex(/\S/, "Label is empty")
        .max(120)
        .describe("What you are waiting for, in a few words, such as 'staging deploy healthy'."),
      everySeconds: z.number().int().min(30).max(3600).optional().describe("Default 60."),
    }),
    withinMinutes: withinMinutes.optional(),
    idempotencyKey: idempotencyKeySchema.optional(),
  }),
]);
export type WaitForInput = z.infer<typeof waitForSchema>;

export const waitForTool: Tool = {
  name: "wait_for",
  description:
    "Wait for something that takes minutes or longer, then end your turn. Nodex watches it and wakes this chat exactly once: when it happens, when the deadline passes, or if Nodex can no longer watch it. Use this instead of polling, sleeping or watching inside a turn, and never end a turn promising to check later without a wait. Waiting tells nobody until you finish after the wake; when you need the person, ask instead. Give exactly one of pullRequest (its CI checks, a new review or its merge), at (a time) or script (a command Nodex runs every interval until it prints something; Full access chats only). If CI has already finished, the result returns at once and nothing waits. Fails with the reason when Nodex cannot watch it now.",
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
