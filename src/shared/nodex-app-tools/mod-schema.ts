import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { MODS_MARKETPLACE } from "../mods/registry";
import { toolInputSchema } from "./tool-input-schema";

const modId = z
  .string()
  .regex(new RegExp(`^[^@]+@${MODS_MARKETPLACE}$`), "Use the exact Mod ID from list.");

export const modsSchema = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("guide") }),
  z.strictObject({ operation: z.literal("list") }),
  z.strictObject({
    operation: z.literal("develop"),
    folder: z.string().min(1).describe("Absolute path to the Mod folder on this computer."),
  }),
  z.strictObject({ operation: z.literal("diagnostics"), id: modId }),
  z.strictObject({ operation: z.literal("remove"), id: modId }),
]);

export const modsTool = {
  name: "mods",
  description:
    "Write and try a Nodex Mod. Use guide for the package format, list for installed Mods and what they add, develop with an absolute folder path to load or reload a Developing Mod, diagnostics with its ID to check the latest read, and remove with its ID to unload a Developing Mod. Tell the user before loading a Mod because its servers run as code on their computer. Check diagnostics after each change.",
  inputSchema: toolInputSchema(modsSchema),
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
} as const satisfies Tool;
