import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { idempotencyKeySchema } from "./idempotency-key";
import { toolInputSchema } from "./tool-input-schema";

const commandFields = {
  sessionId: z
    .string()
    .regex(/\S/, "Must contain a non-whitespace character")
    .min(1)
    .max(512)
    .optional(),
  idempotencyKey: idempotencyKeySchema.optional(),
};
export const sessionSchemas = {
  set_session_title: z.strictObject({
    ...commandFields,
    title: z.string().regex(/\S/, "Must contain a non-whitespace character").min(1).max(512),
  }),
  set_session_archived: z.strictObject({ ...commandFields, archived: z.boolean() }),
  set_session_pinned: z.strictObject({ ...commandFields, pinned: z.boolean() }),
};

const descriptions: Record<keyof typeof sessionSchemas, string> = {
  set_session_title:
    "Rename a Session, including drafts and ACP Sessions; omit sessionId for your own.",
  set_session_archived:
    "Archive or restore a Session, including drafts and ACP Sessions; omit sessionId for your own.",
  set_session_pinned:
    "Pin or unpin a Session, including drafts and ACP Sessions; omit sessionId for your own. Pinning clears its custom Section.",
};

export const sessionToolCatalog: readonly Tool[] = Object.entries(sessionSchemas).map(
  ([name, schema]) => ({
    name,
    description: descriptions[name as keyof typeof descriptions],
    inputSchema: toolInputSchema(schema),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }),
);
