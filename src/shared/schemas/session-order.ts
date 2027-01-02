import { z } from "zod";
import { isBoundedOperationId } from "../operation-identity";

const sessionId = z.string().trim().min(1).max(512);
const scopeProjectId = z
  .string()
  .refine(
    (id) => id.length > 0 && id.trim() === id && new TextEncoder().encode(id).length <= 512,
    "Project ID is invalid",
  );
const taskLibraryScopePlaces = z.strictObject({
  projectIds: z.array(scopeProjectId),
  projectless: z.boolean(),
});
const taskLibraryScope = z
  .discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("all") }),
    taskLibraryScopePlaces.extend({ kind: z.literal("chosen") }),
    taskLibraryScopePlaces.extend({ kind: z.literal("except") }),
  ])
  .refine(
    (scope) =>
      scope.kind === "all" ||
      ((scope.projectless || scope.projectIds.length > 0) &&
        new Set(scope.projectIds).size === scope.projectIds.length),
    "A filtered Library scope must name at least one place, each only once",
  )
  .transform((scope) =>
    scope.kind === "all" ? scope : { ...scope, projectIds: scope.projectIds.toSorted() },
  );
export const ProjectSessionPlacementSchema = z
  .object({
    kind: z.enum(["before", "after"]),
    sessionId,
  })
  .strict();
export const ProjectSessionPlaceCommandSchema = z
  .object({
    operationId: z.string().refine(isBoundedOperationId),
    payload: z.object({ sessionId, placement: ProjectSessionPlacementSchema }).strict(),
  })
  .strict();
export const ProjectSessionDeleteCommandSchema = z
  .object({
    operationId: z.string().refine(isBoundedOperationId),
    payload: z.object({ sessionId, keepFiles: z.boolean() }).strict(),
  })
  .strict();
export const ProjectSessionSummaryWindowInputSchema = z
  .object({
    order: z.enum(["activity", "manual", "attention", "settlement"]).optional(),
    placementScope: z.enum(["all", "builtin"]).optional(),
    lifecycle: z.enum(["all", "open", "settled"]).optional(),
    libraryScope: taskLibraryScope.optional(),
    query: z
      .string()
      .trim()
      .refine(
        (query) => Array.from(query).length <= 200,
        "Chat search is limited to 200 characters",
      )
      .transform((query) => query || undefined)
      .optional(),
    includeArchived: z.boolean().optional(),
    after: z.string().min(1).nullable().optional(),
    first: z.number().int().min(1).max(200).optional(),
  })
  .strict();

/** Lanes one scope's summary read may carry at once; the Core read accepts no more. */
export const MAX_PROJECT_SESSION_SUMMARY_LANES = 4;
export const ProjectSessionSummaryLanesInputSchema = z
  .array(ProjectSessionSummaryWindowInputSchema)
  .min(1)
  .max(MAX_PROJECT_SESSION_SUMMARY_LANES);
