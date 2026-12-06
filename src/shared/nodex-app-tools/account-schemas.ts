import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { idempotencyKeySchema } from "./idempotency-key";
import { toolInputSchema } from "./tool-input-schema";

export const accountSchemas = {
  get_usage_limits: z.strictObject({}),
  consume_usage_reset: z.strictObject({ idempotencyKey: idempotencyKeySchema.optional() }),
};
const descriptions: Record<keyof typeof accountSchemas, string> = {
  get_usage_limits:
    "Read this host's Codex account usage windows and reset credits. ordinaryUsageAllowed decides whether ordinary usage is available; null means unknown, so never infer it from percentages. Prefer rateLimitsByLimitId. Read-only.",
  consume_usage_reset:
    "Redeem one existing Codex usage-reset credit only when the user explicitly asks or already authorized it. Only outcome reset applied a new reset. Never buys credits.",
};
export const accountToolCatalog: readonly Tool[] = Object.entries(accountSchemas).map(
  ([name, schema]) => ({
    name,
    description: descriptions[name as keyof typeof descriptions],
    inputSchema: toolInputSchema(schema),
    annotations: {
      readOnlyHint: name === "get_usage_limits",
      destructiveHint: name === "consume_usage_reset",
      openWorldHint: true,
    },
  }),
);
