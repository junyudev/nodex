import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { idempotencyKeySchema } from "./idempotency-key";
import { toolInputSchema } from "./tool-input-schema";

const id = z.string().regex(/\S/, "Must contain a non-whitespace character").min(1).max(512);
const windowFields = {
  after: z.string().max(4096).nullable().optional(),
  first: z.number().int().min(1).max(100).default(20),
};
const operationFields = {
  idempotencyKey: idempotencyKeySchema.optional(),
};
const revisionFields = { sectionId: id, expectedRevision: z.number().int().positive() };
export const sidebarSchemas = {
  list_sidebar_sections: z.strictObject(windowFields),
  list_sidebar_section_items: z.strictObject({ sectionId: id, ...windowFields }),
  list_sidebar_order: z.strictObject({
    sectionId: id,
    itemKind: z.enum(["project", "session"]),
    ...windowFields,
  }),
  reorder_sidebar_projects: z.strictObject({
    ...operationFields,
    sectionId: id,
    projectIds: z.array(id).max(10_000),
    expectedOrderRevision: id,
  }),
  reorder_section: z.union([
    z.strictObject({
      ...operationFields,
      sectionId: id,
      items: z
        .array(
          z.strictObject({
            placementId: id,
            expectedRevision: z.number().int().positive(),
            expectedRankKey: z.number().int().nonnegative(),
          }),
        )
        .max(10_000),
    }),
    z.strictObject({
      ...operationFields,
      sectionId: id,
      sessionIds: z.array(id).max(10_000),
      expectedOrderRevision: id,
    }),
  ]),
  create_sidebar_section: z.strictObject({
    ...operationFields,
    name: z.string().regex(/\S/, "Must contain a non-whitespace character").min(1).max(256),
  }),
  rename_sidebar_section: z.strictObject({
    ...operationFields,
    ...revisionFields,
    name: z.string().regex(/\S/, "Must contain a non-whitespace character").min(1).max(256),
  }),
  delete_sidebar_section: z.strictObject({ ...operationFields, ...revisionFields }),
  move_project_to_sidebar_section: z.strictObject({
    ...operationFields,
    projectId: id,
    sectionId: id.nullable(),
  }),
  move_session_to_sidebar_section: z.strictObject({
    ...operationFields,
    sessionId: id,
    sectionId: id.nullable(),
  }),
  reorder_sidebar_sections: z.strictObject({
    ...operationFields,
    sectionIds: z.array(id).max(100),
  }),
};

const descriptions: Record<keyof typeof sidebarSchemas, string> = {
  list_sidebar_order:
    "Read a built-in Sidebar order lane, Projects or Pinned, by Section ID. Read every page and keep orderRevision before reordering.",
  reorder_sidebar_projects:
    "Move the listed Projects to the front of the Projects or Pinned Section, in order, with the orderRevision from list_sidebar_order. Unlisted Projects keep their order; concurrent changes reject the command.",
  list_sidebar_section_items:
    "List a custom Sidebar Section's direct Project and Session placements, archived included, with placementId, revision and rankKey. Read every page before reordering.",
  reorder_section:
    "Reorder every direct placement in a custom Sidebar Section at once: after reading all list_sidebar_section_items pages, pass each placementId once in the new order with its revision and rankKey. For the Pinned Section, pass sessionIds with expectedOrderRevision from list_sidebar_order instead. Concurrent changes reject the command.",
  list_sidebar_sections:
    "List active Sidebar Sections with canonical IDs, kinds, revisions and a pagination cursor. Use these IDs for organization commands.",
  create_sidebar_section:
    "Create a custom Sidebar Section. Returns the section and operation receipt. Reuse a idempotencyKey with identical arguments to retry.",
  rename_sidebar_section:
    "Rename a custom Sidebar Section at its observed revision. Use list_sidebar_sections to obtain its current revision.",
  delete_sidebar_section:
    "Delete a custom Sidebar Section at its observed revision. Its Projects, Sessions and content remain available.",
  move_project_to_sidebar_section:
    "Move a Project to an exact Sidebar Section ID returned by list_sidebar_sections, or null for the default placement.",
  move_session_to_sidebar_section:
    "Move a Session, including a Session without a Thread or using ACP, to an exact Sidebar Section ID or null for the default placement. Does not change its Project.",
  reorder_sidebar_sections:
    "Reorder custom Sidebar Sections. Include every active custom section ID exactly once.",
};

export const sidebarToolCatalog: readonly Tool[] = Object.entries(sidebarSchemas).map(
  ([name, schema]) => ({
    name,
    description: descriptions[name as keyof typeof descriptions],
    inputSchema: toolInputSchema(schema),
    annotations: {
      readOnlyHint:
        name === "list_sidebar_sections" ||
        name === "list_sidebar_section_items" ||
        name === "list_sidebar_order",
      destructiveHint: false,
      openWorldHint: false,
    },
  }),
);
