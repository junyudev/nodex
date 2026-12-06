import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { WorkbenchSceneReferenceSchema } from "./workbench";
import { FetchV3InputSchema } from "../nodex-agent-tools/v3-read-schemas";
import { PropertyIdSchema } from "../nodex-agent-tools/base-schemas";
import { toolInputSchema } from "./tool-input-schema";

const pageFields = {
  observationId: z.string().uuid(),
  cursor: z
    .string()

    .min(1)
    .max(4096)
    .optional(),
  limit: z.number().int().min(1).max(100).default(50),
  panelId: z.enum(["right", "bottom"]).optional(),
};

export const workbenchObservationSchemas = {
  get_session_context: z.strictObject({
    mode: z.enum(["anchored", "refresh"]).default("anchored"),
    target: WorkbenchSceneReferenceSchema.optional(),
  }),
  list_session_tabs: z.strictObject({
    ...pageFields,
    groupId: z
      .string()

      .min(1)
      .max(512)
      .optional(),
  }),
  list_tab_groups: z.strictObject(pageFields),
  read_tab_content: z
    .strictObject({
      observationId: z.string().uuid(),
      tabId: z.string().min(1).max(512),
      format: FetchV3InputSchema.shape.format,
      page: FetchV3InputSchema.shape.page,
      view: z
        .strictObject({
          range: z.enum(["viewport", "loaded", "selected"]).default("viewport"),
          offset: z.number().int().min(0).max(100_000).default(0),
          limit: z.number().int().min(1).max(200).default(50),
          propertyIds: z.array(PropertyIdSchema).max(128).optional(),
        })
        .optional(),
    })
    .refine((input) => input.page === undefined || input.format === "blocks", {
      message: "page requires format=blocks",
      path: ["page"],
    }),
  query_displayed_view: z.strictObject({
    observationId: z.string().uuid(),
    tabId: z.string().min(1).max(512),
    propertyIds: z.array(PropertyIdSchema).max(128).optional(),
    limit: z.number().int().min(1).max(10_000).optional(),
  }),
};

const descriptions: Record<keyof typeof workbenchObservationSchemas, string> = {
  get_session_context:
    "Read your execution identity and Workbench presentation as captured when your Turn was submitted. mode refresh inspects the submitting window's current Scene. Returns metadata, not Page bodies.",
  list_session_tabs:
    "List tabs from a get_session_context observation with their preview, persisted, selected and visible states; filter by panelId or groupId and page with nextCursor.",
  list_tab_groups:
    "List Workbench tab groups from a get_session_context observation; panelId narrows it. Handles expire with the observation.",
  read_tab_content:
    "Read a tab returned by a Workbench observation. Pages sync their live editor first and return content with write validators; Canvas returns metadata. Markdown over 64 KiB fails, so use blocks. For a known Page ID, use fetch.",
  query_displayed_view:
    "Query the effective rules of an observed Database View, including personal overrides and the captured search. Select Property IDs and optionally a limit; otherwise the result is complete or fails its budget. Calls are independent; there is no cursor.",
};

export const workbenchObservationToolCatalog: readonly Tool[] = Object.entries(
  workbenchObservationSchemas,
).map(([name, schema]) => ({
  name,
  description: descriptions[name as keyof typeof descriptions],
  inputSchema: toolInputSchema(schema),
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
}));
