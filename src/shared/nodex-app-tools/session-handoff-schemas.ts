import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { idempotencyKeySchema } from "./idempotency-key";
import { toolInputSchema } from "./tool-input-schema";

const sessionId = z.string().regex(/\S/, "Must contain a non-whitespace character").min(1).max(512);
const operationId = z
  .string()

  .min(1)
  .max(512)
  .describe("Server-issued operationId returned by handoff_session; echo it unchanged.");
export const sessionHandoffSchema = z.strictObject({
  sessionId,
  destinationHostId: z
    .string()
    .regex(/\S/, "Must contain a non-whitespace character")
    .min(1)
    .max(512)
    .optional(),
  followUpPrompt: z
    .string()
    .regex(/\S/, "Must contain a non-whitespace character")
    .min(1)
    .max(100_000)
    .optional(),
  idempotencyKey: idempotencyKeySchema.optional(),
});
export const handoffStatusSchema = z.strictObject({
  sessionId,
  operationId,
  afterRevision: z.number().int().min(0).optional(),
  waitMs: z.number().int().min(0).max(60_000).default(0),
});
export const sessionHandoffTool: Tool = {
  name: "handoff_session",
  description:
    "Move another Session between its checkout and managed worktree, or to a chosen execution host; running work is interrupted. Use only when the user authorizes the move. followUpPrompt sends a message after it succeeds. Returns an operationId for get_handoff_status. A Session cannot move itself.",
  inputSchema: toolInputSchema(sessionHandoffSchema),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
};
export const handoffStatusTool: Tool = {
  name: "get_handoff_status",
  description:
    "Read a handoff_session operation by Session and operation ID; afterRevision with waitMs up to 60000 waits for a change. An unknown operation does not mean a move is safe to repeat.",
  inputSchema: toolInputSchema(handoffStatusSchema),
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
};
