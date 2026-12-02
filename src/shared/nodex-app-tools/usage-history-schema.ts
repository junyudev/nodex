import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { toolInputSchema } from "./tool-input-schema";

const isTimeZone = (timeZone: string) => {
  if (timeZone.startsWith("+") || timeZone.startsWith("-")) return false;
  try {
    return Boolean(new Intl.DateTimeFormat("en-US", { timeZone }).resolvedOptions().timeZone);
  } catch {
    return false;
  }
};

export const usageHistorySchema = z
  .strictObject({
    timeZone: z
      .string()
      .min(1)
      .max(128)
      .optional()
      .describe("IANA time zone. Defaults to the device zone."),
    origin: z
      .enum(["all", "nodex"])
      .default("all")
      .describe("Include all recorded history or only work run by Nodex."),
    since: z.iso.date().optional().describe("First calendar day to include (YYYY-MM-DD)."),
    until: z.iso.date().optional().describe("Last calendar day to include (YYYY-MM-DD)."),
  })
  .superRefine(({ timeZone, since, until }, context) => {
    if (timeZone !== undefined && !isTimeZone(timeZone))
      context.addIssue({
        code: "custom",
        path: ["timeZone"],
        message: "Expected an IANA time zone.",
      });
    if (since !== undefined && until !== undefined && since > until)
      context.addIssue({ code: "custom", path: ["until"], message: "Must be on or after since." });
  });

export const usageHistoryTool = {
  name: "get_usage_history" as const,
  description:
    'Read aggregate Agent usage and Library activity for this device, for questions like "How much did I use this week?" Supply inclusive calendar days for a period. Agent history requires the person’s grant. Costs are estimates at API list price.',
  inputSchema: toolInputSchema(usageHistorySchema),
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
} satisfies Tool;
