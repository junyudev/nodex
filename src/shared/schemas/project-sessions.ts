import {
  WorkbenchInstructionSurfaceConfigSchema,
  WorkbenchSystemPromptSurfaceConfigSchema,
  WorkbenchInstructionFileSurfaceConfigSchema,
  WorkbenchAgentInstructionsSurfaceConfigSchema,
  WorkbenchPluginSurfaceConfigSchema,
} from "./workbench-customize";
import { gitHubThreadSurfaceConfigSchema } from "../github-thread";
import { WorkbenchSkillSurfaceConfigSchema } from "./workbench-skill";
import { WorkbenchPageFileSurfaceConfigSchema } from "./workbench-page-file";
import { AgentBackendBindingSchema } from "./agent-backend";
import { BrowserDeviceToolbarSchema } from "../browser/browser-schemas";
import { z } from "zod";
import { uniqueScalarValues } from "../schema-constraints";
import { WorkbenchFileHostIdSchema } from "../workbench-resource-identity";
import type {
  WorkbenchProjectionBrowserTabConfig,
  WorkbenchProjectionCanvasStageTabConfig,
  WorkbenchProjectionPageStageTabConfig,
  ProjectSessionCreateInput,
  PageChatActivitySummaryInput,
  SessionLinkedPageSummaryInput,
  PageChatLinkInput,
  PageChatWindowInput,
  SessionSideChatWindowInput,
  WorkbenchProjectionDbViewTabConfig,
  WorkbenchProjectionFilesTabConfig,
  WorkbenchProjectionTabConfig,
  WorkbenchProjectionTabConfigByKind,
  WorkbenchTabKind,
  WorkbenchProjectionTerminalTabConfig,
  ProjectSessionThreadLinkInput,
  ProjectSessionUpdateInput,
  ProjectSessionRenameInput,
  ProjectSessionSnoozeInput,
  ProjectSessionSettledInput,
  ProjectSessionForkInput,
} from "../types";
import {
  WorkbenchDbViewSurfaceConfigSchema,
  WorkbenchPageStageSurfaceConfigSchema,
  WorkbenchCanvasStageSurfaceConfigSchema,
  WorkbenchPanelPluginAppBindingSchema,
} from "./workbench-scene";
import { WorkbenchReviewConfigSchema } from "./workbench-review";
import { WorkbenchImageEditorSurfaceConfigSchema } from "./workbench-image-editor";
import { WorkbenchSideChatSurfaceConfigSchema } from "./workbench-side-chat";
import { WorkbenchAgentsSurfaceConfigSchema } from "./workbench-agents";
import {
  CodexCollaborationModeKindSchema,
  CodexThreadActiveFlagSchema,
  CodexThreadStatusTypeSchema,
} from "./codex";

export const MAX_PROJECT_SESSION_TITLE_LENGTH = 2_000;
export const MAX_INITIAL_PAGE_CHAT_IDS = 16;
export const MAX_PAGE_CHAT_ACTIVITY_IDS = 200;
export const MAX_SESSION_LINKED_PAGE_IDS = 200;
export const MAX_PAGE_CHAT_WINDOW_SIZE = 200;

const titleSchema = z.string().trim().min(1).max(MAX_PROJECT_SESSION_TITLE_LENGTH);
const boundedUniqueIds = (maximum: number) =>
  z
    .array(z.string().trim().min(1))
    .max(maximum)
    .refine((ids) => new Set(ids).size === ids.length, "IDs must be unique");

export const WorkbenchProjectionDbViewTabConfigSchema =
  WorkbenchDbViewSurfaceConfigSchema satisfies z.ZodType<WorkbenchProjectionDbViewTabConfig>;
export const WorkbenchProjectionPageStageTabConfigSchema =
  WorkbenchPageStageSurfaceConfigSchema satisfies z.ZodType<WorkbenchProjectionPageStageTabConfig>;
export const WorkbenchProjectionCanvasStageTabConfigSchema =
  WorkbenchCanvasStageSurfaceConfigSchema satisfies z.ZodType<WorkbenchProjectionCanvasStageTabConfig>;

export const WorkbenchProjectionTerminalTabConfigSchema = z
  .object({
    terminalSessionId: z.string().min(1),
  })
  .strict() satisfies z.ZodType<WorkbenchProjectionTerminalTabConfig>;

export const WorkbenchProjectionBrowserTabConfigSchema = z
  .object({
    projectId: z.string().min(1).nullable(),
    url: z.string().optional(),
    title: z.string().optional(),
    faviconUrl: z.string().optional(),
    deviceToolbar: BrowserDeviceToolbarSchema.optional(),
  })
  .strict() satisfies z.ZodType<WorkbenchProjectionBrowserTabConfig>;

export const WorkbenchProjectionReviewTabConfigSchema = WorkbenchReviewConfigSchema;

export const WorkbenchProjectionFilesTabConfigSchema = z
  .object({
    projectId: z.string().min(1).nullable(),
    hostId: WorkbenchFileHostIdSchema.default("local"),
    workspaceRoot: z
      .preprocess(
        (value) => (typeof value === "string" && value.trim().length === 0 ? null : value),
        z.string().trim().min(1).nullable(),
      )
      .default(null),
    cwd: z
      .preprocess(
        (value) => (typeof value === "string" && value.trim().length === 0 ? null : value),
        z.string().trim().min(1).nullable(),
      )
      .default(null),
    path: z
      .string()
      .refine((value) => value.trim().length > 0, "File path must not be blank")
      .optional(),
  })
  .strict() satisfies z.ZodType<WorkbenchProjectionFilesTabConfig>;

export function parseWorkbenchProjectionTabConfig<Kind extends WorkbenchTabKind>(
  kind: Kind,
  config: unknown,
): WorkbenchProjectionTabConfigByKind[Kind] {
  let parsed: WorkbenchProjectionTabConfig;
  if (kind === "db_view") parsed = WorkbenchProjectionDbViewTabConfigSchema.parse(config);
  else if (kind === "page_stage")
    parsed = WorkbenchProjectionPageStageTabConfigSchema.parse(config);
  else if (kind === "instruction") parsed = WorkbenchInstructionSurfaceConfigSchema.parse(config);
  else if (kind === "system_prompt")
    parsed = WorkbenchSystemPromptSurfaceConfigSchema.parse(config);
  else if (kind === "instruction_file")
    parsed = WorkbenchInstructionFileSurfaceConfigSchema.parse(config);
  else if (kind === "agent_instructions")
    parsed = WorkbenchAgentInstructionsSurfaceConfigSchema.parse(config);
  else if (kind === "plugin") parsed = WorkbenchPluginSurfaceConfigSchema.parse(config);
  else if (kind === "skill") parsed = WorkbenchSkillSurfaceConfigSchema.parse(config);
  else if (kind === "page_file") parsed = WorkbenchPageFileSurfaceConfigSchema.parse(config);
  else if (kind === "canvas_stage") {
    parsed = WorkbenchProjectionCanvasStageTabConfigSchema.parse(config);
  } else if (kind === "terminal") parsed = WorkbenchProjectionTerminalTabConfigSchema.parse(config);
  else if (kind === "browser") parsed = WorkbenchProjectionBrowserTabConfigSchema.parse(config);
  else if (kind === "review") parsed = WorkbenchProjectionReviewTabConfigSchema.parse(config);
  else if (kind === "files") parsed = WorkbenchProjectionFilesTabConfigSchema.parse(config);
  else if (kind === "plugin_app") parsed = WorkbenchPanelPluginAppBindingSchema.parse(config);
  else if (kind === "image_editor") {
    parsed = WorkbenchImageEditorSurfaceConfigSchema.parse(config);
  } else if (kind === "github_thread") {
    parsed = gitHubThreadSurfaceConfigSchema.parse(config);
  } else if (kind === "agents") {
    parsed = WorkbenchAgentsSurfaceConfigSchema.parse(config);
  } else if (kind === "side_chat") {
    parsed = WorkbenchSideChatSurfaceConfigSchema.parse(config);
  } else {
    throw new Error(`Unknown project session tab kind: ${String(kind)}`);
  }
  return parsed as WorkbenchProjectionTabConfigByKind[Kind];
}

export const ProjectSessionCreateInputSchema = z
  .object({
    projectId: z.string().trim().min(1).nullable(),
    noThreadFallbackTitle: titleSchema,
    initialPageIds: boundedUniqueIds(MAX_INITIAL_PAGE_CHAT_IDS),
  })
  .strict()
  .superRefine((input, context) => {
    if (input.initialPageIds.length === 0 || input.projectId !== null) return;
    context.addIssue({
      code: "custom",
      path: ["initialPageIds"],
      message: "Initial Linked chat Pages require a Project-owned Chat",
    });
  }) satisfies z.ZodType<ProjectSessionCreateInput>;

export const SessionLinkedPageSummaryInputSchema = z
  .object({ sessionIds: boundedUniqueIds(MAX_SESSION_LINKED_PAGE_IDS) })
  .strict() satisfies z.ZodType<SessionLinkedPageSummaryInput>;

export const PageChatActivitySummaryInputSchema = z
  .object({
    pageIds: boundedUniqueIds(MAX_PAGE_CHAT_ACTIVITY_IDS),
  })
  .strict() satisfies z.ZodType<PageChatActivitySummaryInput>;

export const SessionSideChatWindowInputSchema = z
  .object({
    after: z.string().min(1).nullable().optional(),
    first: z.number().int().min(1).max(200).optional(),
  })
  .strict() satisfies z.ZodType<SessionSideChatWindowInput>;

export const PageChatWindowInputSchema = z
  .object({
    pageId: z.string().trim().min(1),
    includeArchived: z.boolean().optional(),
    after: z.string().trim().min(1).nullable().optional(),
    first: z.number().int().min(1).max(MAX_PAGE_CHAT_WINDOW_SIZE).optional(),
  })
  .strict() satisfies z.ZodType<PageChatWindowInput>;

export const PageChatLinkInputSchema = z
  .object({
    pageId: z.string().trim().min(1),
  })
  .strict() satisfies z.ZodType<PageChatLinkInput>;

export const ProjectSessionUpdateInputSchema = z
  .object({
    noThreadFallbackTitle: titleSchema.optional(),
  })
  .strict() satisfies z.ZodType<ProjectSessionUpdateInput>;

export const ProjectSessionRenameInputSchema = z.object({
  title: z.string(),
}) satisfies z.ZodType<ProjectSessionRenameInput>;

export const ProjectSessionSnoozeInputSchema = z.strictObject({
  snooze: z.strictObject({ until: z.iso.datetime({ offset: true }).nullable() }).nullable(),
}) satisfies z.ZodType<ProjectSessionSnoozeInput>;

export const SessionSettlementIdsSchema = z
  .array(
    z
      .string()
      .regex(/^\S(?:.*\S)?$/, "Use the exact Session id")
      .max(512),
  )
  .min(1)
  .max(200)
  .refine(uniqueScalarValues, "Choose distinct Session ids")
  .meta({ uniqueItems: true });

export const ProjectSessionSettledInputSchema = z.strictObject({
  sessionIds: SessionSettlementIdsSchema,
  settled: z.boolean(),
}) satisfies z.ZodType<ProjectSessionSettledInput>;

export const ProjectSessionForkInputSchema = z.object({
  target: z.enum(["local", "newWorktree"]),
  localEnvironmentConfigPath: z.string().trim().min(1).nullable().optional(),
  turnId: z.string().trim().min(1).optional(),
  message: z.string().optional(),
  collaborationMode: CodexCollaborationModeKindSchema.optional(),
}) satisfies z.ZodType<ProjectSessionForkInput>;

export const ProjectSessionThreadLinkInputSchema = z.object({
  sessionId: z.string().min(1),
  projectId: z.string().min(1).nullable(),
  threadId: z.string().min(1),
  forkedFromId: z.string().nullable().optional(),
  parentThreadId: z.string().nullable().optional(),
  threadSource: z.string().nullable().optional(),
  serviceName: z.string().nullable().optional(),
  agentNickname: z.string().nullable().optional(),
  agentRole: z.string().nullable().optional(),
  agentPath: z.string().nullable().optional(),
  threadName: z.string().nullable().optional(),
  threadPreview: z.string().optional(),
  executionProfile: z
    .object({
      modelId: z.string().trim().min(1).max(512),
      reasoningEffort: z.string().trim().min(1).max(64).nullable(),
      serviceTier: z.string().trim().min(1).max(64).nullable(),
    })
    .nullable()
    .optional(),
  backendBinding: AgentBackendBindingSchema.optional(),
  executionHostId: z.string().trim().min(1).max(512).optional(),
  runtimeWorkspaceRoots: z.array(z.string()).max(128).optional(),
  cwd: z.string().nullable().optional(),
  managedWorktreePath: z.string().nullable().optional(),
  projectlessOutputDirectory: z.string().nullable().optional(),
  projectlessWorkspaceBrowserRoot: z.string().nullable().optional(),
  statusType: CodexThreadStatusTypeSchema.optional(),
  statusActiveFlags: z.array(CodexThreadActiveFlagSchema).optional(),
  archived: z.boolean().optional(),
  createdAt: z.number().finite().optional(),
  updatedAt: z.number().finite().optional(),
  recencyAt: z.number().finite().optional(),
}) satisfies z.ZodType<ProjectSessionThreadLinkInput>;
