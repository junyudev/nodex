import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { APP_LOCALES } from "../i18n/locales";
import { MODS_MARKETPLACE } from "../mods/registry";
import { MOD_UI_SURFACES } from "../mods/ui/protocol";
import { toolInputSchema } from "./tool-input-schema";

const modId = z
  .string()
  .regex(new RegExp(`^[^@]+@${MODS_MARKETPLACE}$`), "Use the exact Mod ID from list.");

const previewStep = z.strictObject({
  target: z.string(),
  event: z.string().optional(),
  value: z.union([z.string(), z.boolean()]).optional(),
});

/** What the background module is tried with: exactly one of these. */
const TRIED = ["command", "message", "event"] as const;

export const modsSchema = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("guide") }),
  z.strictObject({ operation: z.literal("list") }),
  z.strictObject({
    operation: z.literal("develop"),
    folder: z.string().min(1).describe("Absolute path to the Mod folder on this computer."),
  }),
  z.strictObject({ operation: z.literal("diagnostics"), id: modId }),
  // Every Agent carries this listing, so the guide explains these fields to the one that needs them.
  z.strictObject({
    operation: z.literal("preview"),
    id: modId,
    view: z.string(),
    surface: z.enum(MOD_UI_SURFACES).optional(),
    theme: z.enum(["light", "dark"]).optional(),
    language: z.enum(APP_LOCALES).optional(),
    page: z.strictObject({ title: z.string(), markdown: z.string() }).optional(),
    file: z.strictObject({ name: z.string(), text: z.string() }).optional(),
    stored: z.record(z.string(), z.unknown()).optional(),
    steps: z.array(previewStep).max(30).optional(),
  }),
  z
    .strictObject({
      operation: z.literal("try"),
      id: modId,
      command: z.string().optional(),
      message: z.string().optional(),
      event: z
        .discriminatedUnion("watch", [
          z.strictObject({
            watch: z.literal("chats"),
            type: z.enum(["started", "waiting", "finished", "failed"]),
            title: z.string(),
          }),
          z.strictObject({
            watch: z.literal("pages"),
            type: z.enum(["created", "changed", "removed"]),
            title: z.string(),
          }),
        ])
        .optional(),
      context: z
        .strictObject({
          page: z.strictObject({ title: z.string(), markdown: z.string() }).optional(),
          chat: z.strictObject({ sessionId: z.string() }).optional(),
          project: z.strictObject({ projectId: z.string() }).optional(),
        })
        .optional(),
      language: z.enum(APP_LOCALES).optional(),
      stored: z.record(z.string(), z.unknown()).optional(),
    })
    .refine((input) => TRIED.filter((kind) => input[kind] !== undefined).length === 1, {
      message: `Give one of ${TRIED.join(", ")}.`,
    }),
  z.strictObject({ operation: z.literal("remove"), id: modId }),
]);

export const modsTool = {
  name: "mods",
  description:
    "Write and try a Nodex Mod. Use guide for the package format, list for installed Mods and what they add, develop with an absolute folder path to load or reload a Developing Mod, diagnostics with its ID to check the latest read, preview with its ID and a view to see the view it draws, try with its ID and a command, a message or an event to see what its background module does, and remove with its ID to unload a Developing Mod. A Mod's servers run as code on the user's computer, so outside Full access develop waits while the user reviews a folder they have not approved; later changes to it reload without asking. Check diagnostics after each change: Nodex leaves out a part it cannot read and names it there.",
  inputSchema: toolInputSchema(modsSchema),
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
} as const satisfies Tool;
