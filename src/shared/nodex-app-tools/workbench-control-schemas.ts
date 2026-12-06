import { uniqueScalarValues } from "../schema-constraints";
import { idempotencyKeySchema } from "./idempotency-key";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { toolInputSchema } from "./tool-input-schema";

const identity = z.string().min(1).max(512);
const panelId = z.enum(["right", "bottom"]);
const base = { observationId: z.string().uuid(), idempotencyKey: idempotencyKeySchema.optional() };
const group = { panelId, groupId: identity };
const side = z.enum(["left", "right", "up", "down"]);
const openTarget = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("page"), pageId: identity }),
  z.strictObject({ kind: z.literal("page_file"), pageId: identity, fileId: identity }),
  z.strictObject({ kind: z.literal("view"), viewId: identity }),
  z.strictObject({ kind: z.literal("canvas"), canvasId: identity }),
  z.strictObject({
    kind: z.literal("browser"),
    url: z
      .string()
      .max(16_384)
      .url()
      .regex(/^https?:\/\//i, "Use an HTTP or HTTPS URL"),
  }),
  z.strictObject({
    kind: z.literal("files"),
    path: z
      .string()

      .min(1)
      .max(4_096)
      .optional(),
  }),
  z.strictObject({ kind: z.literal("review") }),
  z.strictObject({ kind: z.literal("terminal") }),
]);
export const workbenchControlSchemas = {
  open_tab: z.strictObject({ ...base, ...group, target: openTarget }),
  activate_tab: z.strictObject({ ...base, tabId: identity }),
  close_tab: z.strictObject({ ...base, tabId: identity }),
  move_tab: z.strictObject({
    ...base,
    ...group,
    tabId: identity,
    index: z.number().int().min(0).max(2_048),
    splitSide: side.optional(),
  }),
  reorder_tabs: z.strictObject({
    ...base,
    ...group,
    tabIds: z
      .array(identity)
      .max(2_048)
      .refine(uniqueScalarValues, "Tab handles must be unique")
      .meta({ uniqueItems: true }),
  }),
  split_tab_group: z.strictObject({ ...base, ...group, side, tabId: identity.optional() }),
  merge_tab_group: z.strictObject({ ...base, ...group }),
  set_panel_state: z
    .strictObject({
      ...base,
      panelId,
      side: z.enum(["left", "right"]).optional(),
      collapsed: z.boolean().optional(),
      maximizedGroupId: identity.nullable().optional(),
      size: z
        .strictObject({
          widthPx: z.number().finite().min(180).max(8_192).optional(),
          heightPx: z.number().finite().min(120).max(8_192).optional(),
          fullWidth: z.boolean().optional(),
        })
        .optional(),
    })
    .refine(
      (input) =>
        input.side !== undefined ||
        input.collapsed !== undefined ||
        input.maximizedGroupId !== undefined ||
        input.size !== undefined,
      "Specify a panel change",
    ),
};

const descriptions: Record<keyof typeof workbenchControlSchemas, string> = {
  open_tab:
    "Open a Page, Page File, View, Canvas, Browser URL, Files, Review or Terminal in a group from list_tab_groups.",
  activate_tab: "Select an observed tab.",
  close_tab: "Close an observed tab, saving its content; primary tabs cannot close.",
  move_tab: "Move an observed tab to a group and index, optionally splitting at that edge.",
  reorder_tabs: "Set the complete order of one tab group, listing every tab handle once.",
  split_tab_group:
    "Split a group at an edge, optionally moving an observed tab into the new group.",
  merge_tab_group: "Merge a group with its sibling.",
  set_panel_state:
    "Collapse, resize or maximize a panel. For a Session's right panel, side places it left or right and fullWidth chooses split view or content only.",
};
export const workbenchControlToolCatalog: readonly Tool[] = Object.entries(
  workbenchControlSchemas,
).map(([name, schema]) => ({
  name,
  description: `${descriptions[name as keyof typeof descriptions]} Works from observed handles and revision; refresh context after a change.`,
  inputSchema: toolInputSchema(schema),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
}));
