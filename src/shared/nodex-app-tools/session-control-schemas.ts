import { AgentSnoozedUntilSchema } from "../chat-snooze";
import { SessionSettlementIdsSchema } from "../schemas/project-sessions";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { idempotencyKeySchema } from "./idempotency-key";
import { sessionExecutionSchema } from "./session-execution-target";
import { toolInputSchema } from "./tool-input-schema";

const id = z.string().regex(/\S/, "Must contain a non-whitespace character").min(1).max(512);
const idempotencyKey = idempotencyKeySchema.optional();
const target = { sessionId: id, execution: sessionExecutionSchema.optional() };
const queued = { ...target, queuedId: id, idempotencyKey };
export const sessionQueueSchema = z.discriminatedUnion("action", [
  z.strictObject({
    ...target,
    action: z.literal("list"),
    idempotencyKey,
    cursor: z.string().min(1).max(4096).optional(),
    limit: z.int().min(1).max(20).default(20),
  }),
  z.strictObject({ ...target, action: z.literal("read"), queuedId: id, idempotencyKey }),
  z.strictObject({
    ...queued,
    action: z.literal("edit"),
    text: z.string().regex(/\S/, "Must contain a non-whitespace character").min(1).max(100000),
  }),
  z.strictObject({ ...queued, action: z.literal("remove") }),
  z.strictObject({ ...queued, action: z.literal("reorder"), beforeId: id.nullable() }),
  z.strictObject({ ...queued, action: z.literal("steer") }),
]);
export const sessionQueueErrorSchema = z.strictObject({
  reason: z.enum(["not_queued", "invalid_cursor", "protected_entry", "unsupported"]),
  message: z.string(),
});
const queueEntrySchema = z.strictObject({
  queuedId: id,
  text: z.string().max(120000),
  truncated: z.boolean(),
  kind: z.enum(["message", "delegated_completion", "notification"]),
  held: z.boolean(),
});
export const sessionQueueResultSchema = z.union([
  z.strictObject({
    items: z.array(queueEntrySchema).max(20),
    nextCursor: z.string().max(4096).nullable(),
  }),
  queueEntrySchema,
  z.strictObject({ sequence: z.int().nonnegative() }),
]);
export const sessionQueueOwnerResultSchema = z.union([
  z.strictObject({ error: sessionQueueErrorSchema }),
  z.strictObject({ value: sessionQueueResultSchema }),
]);
export type SessionQueueInput = z.infer<typeof sessionQueueSchema>;
export const sessionControlSchemas = {
  stop_session: z.strictObject({
    ...target,
    reason: z
      .string()
      .regex(/\S/, "Must contain a non-whitespace character")
      .min(1)
      .max(2000)
      .optional(),
    idempotencyKey,
  }),
  set_session_snooze: z.strictObject({
    sessionId: id.optional(),
    until: AgentSnoozedUntilSchema.nullable(),
    idempotencyKey,
  }),
  set_session_unread: z.strictObject({
    sessionId: id.optional(),
    unread: z.boolean(),
    idempotencyKey,
  }),
  set_session_settled: z.strictObject({
    sessionIds: SessionSettlementIdsSchema,
    settled: z.boolean(),
    idempotencyKey,
  }),
  session_queue: sessionQueueSchema,
};
const descriptions: Record<keyof typeof sessionControlSchemas, string> = {
  stop_session:
    "Stop a Session's running work as the user's Stop does, including queued messages and delegated tasks. Use only when the user authorized it. A Session cannot stop itself.",
  set_session_snooze:
    'Snooze a chat for the Member you act for until an ISO 8601 instant up to 366 days ahead, "woken" to wait until they wake it, or null to wake it now. It returns unread then, or earlier when it needs the Member or receives a message. Omit sessionId for your own.',
  set_session_unread:
    "Mark a Session read or unread; omit sessionId for your own. Unread also reopens a settled chat.",
  set_session_settled:
    "Settle 1 to 200 chats for the Member you act for, or reopen them with settled false. Settling unpins them and ends their snooze. Work under way goes on, and a settled chat comes back by itself only when it needs the Member: a question, approval request, failure or result they must hear.",
  session_queue:
    "Manage messages queued behind a Session's active turn, or a child's via execution.threadId: list, read, edit, remove, reorder, or steer one into the active turn. Runtime deliveries are read-only, and a message that has started cannot change.",
};
export const sessionControlToolCatalog: readonly Tool[] = Object.entries(sessionControlSchemas).map(
  ([name, schema]) => ({
    name,
    description: descriptions[name as keyof typeof descriptions],
    inputSchema: toolInputSchema(schema),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }),
);
