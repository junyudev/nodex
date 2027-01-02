import { z } from "zod";
import { isBoundedOperationId } from "../operation-identity";
import type {
  ProjectSessionArchiveCommandInput,
  ProjectSessionClaimDraftCommandInput,
  ProjectSessionRenameCommandInput,
  ProjectSessionSettledCommandInput,
  ProjectSessionWaitResolveCommandInput,
} from "../workspace-catalog-commands";
import { WithoutModsSchema } from "./agent-runtime-mode";
import {
  ProjectSessionRenameInputSchema,
  ProjectSessionSettledInputSchema,
} from "./project-sessions";

const sessionId = z.string().trim().min(1).max(512);
const sessionCommand = <Payload extends z.ZodRawShape>(payload: Payload) =>
  z.strictObject({
    operationId: z.string().refine(isBoundedOperationId),
    payload: z.strictObject({ sessionId, ...payload }),
  });

export const ProjectSessionClaimDraftCommandSchema = sessionCommand({
  words: z.string(),
  withoutMods: WithoutModsSchema.optional(),
}) satisfies z.ZodType<ProjectSessionClaimDraftCommandInput>;

/** Chat commands a Member's Device sends to the Space host, validated where they arrive. */
export const ProjectSessionRenameCommandSchema = sessionCommand({
  input: ProjectSessionRenameInputSchema.strict(),
}) satisfies z.ZodType<ProjectSessionRenameCommandInput>;

export const ProjectSessionArchiveCommandSchema = sessionCommand(
  {},
) satisfies z.ZodType<ProjectSessionArchiveCommandInput>;

export const ProjectSessionSettledCommandSchema = z.strictObject({
  operationId: z.string().refine(isBoundedOperationId),
  payload: ProjectSessionSettledInputSchema,
}) satisfies z.ZodType<ProjectSessionSettledCommandInput>;

export const ProjectSessionWaitResolveCommandSchema = z.strictObject({
  operationId: z.string().refine(isBoundedOperationId),
  payload: z.strictObject({
    waitId: z.string().trim().min(1).max(512),
    action: z.enum(["stop", "wake_again"]),
  }),
}) satisfies z.ZodType<ProjectSessionWaitResolveCommandInput>;
