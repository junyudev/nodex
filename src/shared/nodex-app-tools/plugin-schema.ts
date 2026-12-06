import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { toolInputSchema } from "./tool-input-schema";

export const uninstallPluginSchema = z.strictObject({
  plugin: z.string().regex(/\S/, "Must contain a non-whitespace character").min(1).max(512),
});
export const uninstallPluginTool: Tool = {
  name: "uninstall_plugin",
  description:
    "Uninstall a Codex plugin only when the user explicitly asks, by its exact installed ID or name; ambiguous names return candidates. Nodex-managed desktop plugins cannot be removed.",
  inputSchema: toolInputSchema(uninstallPluginSchema),
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
};
