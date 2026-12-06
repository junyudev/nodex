import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { idempotencyKeySchema } from "./idempotency-key";
import { toolInputSchema } from "./tool-input-schema";

export const sessionMergeSchema = z.strictObject({
  sessionId: z.string().regex(/\S/, "Must contain a non-whitespace character").min(1).max(512),
  idempotencyKey: idempotencyKeySchema.optional(),
});
export const sessionMergeTool: Tool = {
  name: "merge_session_back",
  description:
    "Bring a finished fork's work back into the Session it forked from; that Session's next message carries the work. Neither may be running, and a Session cannot merge itself. Send a message there only when continuing that Session is authorized.",
  inputSchema: toolInputSchema(sessionMergeSchema),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
};
