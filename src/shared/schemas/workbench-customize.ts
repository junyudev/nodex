import { z } from "zod";
import { SystemPromptIdSchema } from "../system-prompt-limits";
import {
  WorkbenchAbsoluteFilePathSchema,
  WorkbenchFileHostIdSchema,
} from "../workbench-resource-identity";

/**
 * Customize's Scene surfaces. The Home shows the Customize page its location names; every item a
 * Customize page lists opens as a surface of its own, beside the Home or beside a chat.
 */

/** The Customize Scene's Home. Which page it shows lives in the Customize location's path. */
export const WorkbenchCustomizeSurfaceConfigSchema = z.strictObject({});
export type WorkbenchCustomizeSurfaceConfig = z.infer<typeof WorkbenchCustomizeSurfaceConfigSchema>;

/** Where Customize content is read: the host, and the Project whose folders add files and skills. */
const context = {
  hostId: WorkbenchFileHostIdSchema,
  projectId: z.string().min(1).max(512).nullable(),
};

/** One of the person's instructions. Instructions belong to the Profile, so no context. */
export const WorkbenchInstructionSurfaceConfigSchema = z.strictObject({
  instructionId: z.string().min(1).max(128),
});
export type WorkbenchInstructionSurfaceConfig = z.infer<
  typeof WorkbenchInstructionSurfaceConfigSchema
>;

/** One of the person's system prompts. They belong to the Profile too. */
export const WorkbenchSystemPromptSurfaceConfigSchema = z.strictObject({
  systemPromptId: SystemPromptIdSchema,
});
export type WorkbenchSystemPromptSurfaceConfig = z.infer<
  typeof WorkbenchSystemPromptSurfaceConfigSchema
>;

/** One instruction file an Agent reads, such as `~/.claude/CLAUDE.md`. */
export const WorkbenchInstructionFileSurfaceConfigSchema = z.strictObject({
  ...context,
  fileId: z.string().min(1).max(33_000),
  // Presentation metadata only. The inventory resolves the ID and grants file access.
  path: WorkbenchAbsoluteFilePathSchema.nullable(),
});
export type WorkbenchInstructionFileSurfaceConfig = z.infer<
  typeof WorkbenchInstructionFileSurfaceConfigSchema
>;

/** Everything one Agent receives in a chat it directs. */
export const WorkbenchAgentInstructionsSurfaceConfigSchema = z.strictObject({
  ...context,
  /** The provider instance shown; null shows the first Agent that can run. */
  agentId: z.string().min(1).max(256).nullable(),
  /** The system prompt the chat would start with; absent for a standard chat. */
  systemPromptId: SystemPromptIdSchema.optional(),
});
export type WorkbenchAgentInstructionsSurfaceConfig = z.infer<
  typeof WorkbenchAgentInstructionsSurfaceConfigSchema
>;

const marketplace = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("local"), marketplacePath: z.string().min(1).max(32_768) }),
  z.strictObject({ kind: z.literal("remote"), remoteMarketplaceName: z.string().min(1).max(512) }),
]);

/** A plugin's page, addressed by its native ID within its marketplace. */
export const WorkbenchPluginSurfaceConfigSchema = z.strictObject({
  ...context,
  target: z.strictObject({
    pluginId: z.string().min(1).max(512),
    pluginName: z.string().min(1).max(512),
    marketplace,
  }),
});
export type WorkbenchPluginSurfaceConfig = z.infer<typeof WorkbenchPluginSurfaceConfigSchema>;
