import { ProjectSessionPlacementSchema } from "./session-order";
import type { ChatNaming } from "../session-title";
import { CHAT_REPLY_PREVIEW_BATCH_LIMIT } from "../chat-reply-preview";
import { PROMPT_TURN_READ_LIMIT } from "../prompt-turn";
import { MAX_IMAGE_DATA_URL_LENGTH } from "../managed-assets";
import { AGENT_RUNTIME_ATTACHMENT_VARIANTS } from "../agent-runtime-attachments";
import {
  AgentRuntimeInteractionModeSchema,
  AgentRuntimeModeSchema,
  WithoutModsSchema,
} from "./agent-runtime-mode";
import { AudioInputSchema } from "./audio-input";
import { PastedTextInfoSchema } from "./pasted-text";
import { SystemPromptIdSchema } from "../system-prompt-limits";
import { ChatSystemPromptSchema } from "../system-prompts";
import { z } from "zod";
import { RUNTIME_WORK_ID_PATTERN } from "../diagnostics/runtime-work";
import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@nodex/agent-runtime/contracts";
import type {
  AgentRuntimeHostLaunchField,
  AgentRuntimeLaunchRequest,
  AgentRuntimeLaunch,
  AgentRuntimeMessage,
} from "../agent-runtime-api";
import {
  AGENT_RUNTIME_CONTROL_EVENT_TYPES,
  AGENT_RUNTIME_READER_WAITING_LIMIT,
} from "../agent-runtime-api";
import { WorktreeStartingStateSchema } from "./worktree-starting-state";

const id = z
  .string()
  .min(1)
  .max(512)
  .refine((value) => value.trim() === value);
/** Main-issued receipt for one originating renderer submission, carried by the turn it starts. */
export const CodexTurnPresentationTicketSchema = z.strictObject({ ticketId: z.uuid() });
export type CodexTurnPresentationTicket = z.infer<typeof CodexTurnPresentationTicketSchema>;
export const AgentRuntimeTargetSchema = z
  .object({
    sessionId: id,
    threadId: id.optional(),
    workId: z.string().regex(RUNTIME_WORK_ID_PATTERN).optional(),
  })
  .strict();
export const AgentRuntimeNativeChildWorkSchema = AgentRuntimeTargetSchema.required({
  threadId: true,
});
export const AgentRuntimeWorkflowRunSchema = AgentRuntimeTargetSchema.required({ threadId: true });
export const AgentRuntimeThreadIdentitySchema = z.object({ threadId: id }).strict();
export const AgentRuntimePromptTurnsSchema = z
  .object({
    targets: z
      .array(z.object({ sessionId: id, messageId: id, reply: z.boolean().optional() }).strict())
      .min(1)
      .max(PROMPT_TURN_READ_LIMIT),
    start: z.boolean().optional(),
  })
  .strict();
export const AgentRuntimeControlSchema = AgentRuntimeTargetSchema.extend({
  requestId: id.optional(),
  requireActive: z.boolean().optional(),
  runId: id.optional(),
}).strict();
export const AgentRuntimeOverviewSchema = AgentRuntimeTargetSchema.extend({
  activeCursor: z.string().min(1).max(2048).optional(),
  terminalCursor: z.string().min(1).max(2048).optional(),
}).strict();
export const AgentRuntimeModelSelectionSchema = z
  .object({
    instanceId: id,
    model: z.string().trim().min(1).max(512),
    maxCreditMultiplier: z.number().nonnegative().optional(),
    options: z
      .array(z.object({ id, value: z.union([z.string().min(1), z.boolean()]) }).strict())
      .max(64)
      .optional(),
  })
  .strict();
const AgentConfigsSchema = z
  .array(
    z
      .object({
        mode: z.string().max(512).optional(),
        provider: z.string().max(512).optional(),
        model: z.string().max(512).optional(),
        reasoning: z.string().max(512).optional(),
        speed: z.string().max(512).optional(),
        unknownAttributes: z.array(z.string().max(512)).max(32).optional(),
      })
      .strict(),
  )
  .max(100);
const messageText = z.string().max(120_000);
const ChatNamingSchema = z.union([
  z.string().trim().min(1).max(2_000),
  z.strictObject({ words: messageText }),
]) satisfies z.ZodType<ChatNaming>;
// Native attachment/context codecs stay authoritative in the execution process.
export const AgentRuntimeMessageSchema = z
  .object({
    messageId: id,
    text: messageText,
    attachments: z.array(z.unknown()).max(100).optional(),
    images: z
      .array(
        z
          .object({
            // Inline images reach the Host's fitter at the size it takes, never refused earlier.
            source: z.string().min(1).max(MAX_IMAGE_DATA_URL_LENGTH),
            caption: z.string().max(2_000).optional(),
          })
          .strict(),
      )
      .max(20)
      .optional(),
    uploads: z
      .array(
        z.strictObject({
          name: z.string().min(1).max(512),
          path: z.string().min(1).max(8_192),
          audio: AudioInputSchema.optional(),
          pastedText: PastedTextInfoSchema.optional(),
        }),
      )
      .max(PROVIDER_SEND_TURN_MAX_ATTACHMENTS)
      .optional(),
    context: z.record(z.string(), z.unknown()).optional(),
    modelSelection: AgentRuntimeModelSelectionSchema.optional(),
    interactionMode: AgentRuntimeInteractionModeSchema.optional(),
    agentConfigs: AgentConfigsSchema.optional(),
    withoutMods: WithoutModsSchema.optional(),
    skillInvocations: z
      .array(
        z.strictObject({
          name: z.string().min(1).max(200),
          path: z.string().min(1),
          instanceId: id,
          cwd: z.string().min(1),
        }),
      )
      .max(3)
      .optional(),
  })
  .strict() as z.ZodType<AgentRuntimeMessage>;
/** A launch as Main keeps it until its chat has it, with the words of its system prompt. */
export const AgentRuntimeLaunchSchema = z
  .object({
    launchId: id,
    acceptedAt: z.number().int().nonnegative(),
    sessionId: id,
    projectId: id.nullable(),
    title: ChatNamingSchema,
    initialPageIds: z.array(id).max(16).optional(),
    workPage: z.object({ pageId: id, onlyIfAgentWork: z.boolean().optional() }).strict().optional(),
    presentationTicket: CodexTurnPresentationTicketSchema.optional(),
    modelSelection: AgentRuntimeModelSelectionSchema,
    runtimeMode: AgentRuntimeModeSchema.optional(),
    interactionMode: AgentRuntimeInteractionModeSchema,
    systemPrompt: ChatSystemPromptSchema.optional(),
    runInTarget: z.enum(["localProject", "newWorktree"]).optional(),
    sourceRoot: z.string().trim().min(1).max(32768).optional(),
    runInEnvironmentPath: id.nullable().optional(),
    worktreeStartingState: WorktreeStartingStateSchema.optional(),
    branch: id.nullable().optional(),
    worktreePath: id.nullable().optional(),
    message: AgentRuntimeMessageSchema,
  })
  .strict() satisfies z.ZodType<RendererAgentRuntimeLaunch>;

/** Every field of a launch that began in a window or a remote client. */
type RendererAgentRuntimeLaunch = Omit<AgentRuntimeLaunch, AgentRuntimeHostLaunchField>;
type LaunchFieldMismatch =
  | Exclude<keyof RendererAgentRuntimeLaunch, keyof z.infer<typeof AgentRuntimeLaunchSchema>>
  | Exclude<keyof z.infer<typeof AgentRuntimeLaunchSchema>, keyof RendererAgentRuntimeLaunch>;
// A launch field the schema omits would be rejected by `.strict()` at runtime, and an added one
// would go unvalidated. Either mismatch fails the build here instead.
const launchSchemaMatchesRendererFields: [LaunchFieldMismatch] extends [never] ? true : false =
  true;
void launchSchemaMatchesRendererFields;
export const AgentRuntimeLaunchRequestSchema = AgentRuntimeLaunchSchema.omit({ systemPrompt: true })
  .extend({ systemPromptId: SystemPromptIdSchema.optional() })
  .strict() satisfies z.ZodType<AgentRuntimeLaunchRequest>;
export const AgentRuntimePrewarmInputSchema = AgentRuntimeTargetSchema.extend({
  modelSelection: AgentRuntimeModelSelectionSchema.optional(),
  interactionMode: AgentRuntimeInteractionModeSchema.optional(),
});
export const AgentRuntimeMessageInputSchema = AgentRuntimeTargetSchema.extend({
  message: AgentRuntimeMessageSchema,
  intent: z.enum(["auto", "steer", "restart"]).optional(),
  steerSubmittedAtMs: z.number().int().nonnegative().optional(),
  steerTarget: z
    .discriminatedUnion("type", [
      z.object({ type: z.literal("run"), runId: id }),
      z.object({ type: z.literal("opening_message"), messageId: id }),
    ])
    .optional(),
  presentationTicket: CodexTurnPresentationTicketSchema.optional(),
  submittedAt: z.number().int().nonnegative().optional(),
});
export const AgentRuntimeWithdrawSchema = AgentRuntimeTargetSchema.extend({ messageId: id });
export const AgentRuntimeResendSchema = z.strictObject({
  messageId: id,
  withoutMods: WithoutModsSchema,
});
export const HeldMessageSchema = z.object({
  message: z.string(),
  heldBy: z.array(z.object({ modId: z.string(), name: z.string() })),
});
export const AgentRuntimeDiscardSchema = z.object({ messageId: id }).strict();
export const AgentRuntimeGoalSchema = AgentRuntimeTargetSchema.extend({
  action: z.enum(["pause", "clear"]),
});
export const AgentRuntimeStopSchema = z.union([
  AgentRuntimeTargetSchema.extend({ runId: id }),
  AgentRuntimeTargetSchema.extend({ openingMessageId: id }),
]);
export const AgentRuntimeContinueNowSchema = AgentRuntimeTargetSchema.extend({ runId: id });
export const AgentRuntimeMergeBackSchema = AgentRuntimeTargetSchema.extend({ requestId: id });
export const AgentRuntimeResponseSchema = AgentRuntimeTargetSchema.extend({
  runId: id.nullable(),
  requestId: id,
  submissionId: id.optional(),
  decision: z.enum(["accept", "acceptForSession", "decline", "cancel"]).optional(),
  optionId: z.string().min(1).optional(),
  feedback: z.string().trim().min(1).max(10_000).optional(),
  answers: z.record(z.string(), z.unknown()).optional(),
  attachmentsByQuestionId: z.record(z.string(), z.unknown()).optional(),
  withoutMods: WithoutModsSchema.optional(),
});
export const AgentRuntimeModesSchema = AgentRuntimeTargetSchema.extend({
  requestId: id,
  runtimeMode: AgentRuntimeModeSchema.optional(),
  interactionMode: AgentRuntimeInteractionModeSchema.optional(),
});
export const AgentRuntimeSubagentDelegationSchema = AgentRuntimeTargetSchema.extend({
  requestId: id,
  subagentsMayDelegate: z.boolean().nullable(),
});
export const AgentRuntimeCompactSchema = AgentRuntimeTargetSchema.extend({
  requestId: id,
  /** Compacting continues this failed reply once the context fits again. */
  failedRunId: id.optional(),
});
export const AgentRuntimeClearContextSchema = AgentRuntimeTargetSchema.extend({ requestId: id });
export const AgentRuntimeRewriteMessageSchema = AgentRuntimeMessageInputSchema.extend({
  requestId: id,
  runId: id,
});
export const AgentRuntimeSessionMoveSchema = z
  .object({
    operationId: id,
    sessionId: id,
    projectId: id.nullable(),
    placement: ProjectSessionPlacementSchema.optional(),
  })
  .strict();
export const AgentRuntimeTaskStopSchema = AgentRuntimeTargetSchema.extend({
  requestId: id,
  runId: id,
  taskId: id,
});
export const AgentRuntimeBackgroundStopSchema = AgentRuntimeTargetSchema.extend({
  requestId: id,
  runId: id.nullable().optional(),
  taskIds: z
    .array(id)
    .min(1)
    .max(25)
    .refine((ids) => new Set(ids).size === ids.length),
});
export const AgentRuntimeBackgroundOutputSchema = AgentRuntimeTargetSchema.extend({
  taskId: id,
});
export const AgentRuntimeTaskCancelSchema = AgentRuntimeTargetSchema.extend({
  requestId: id,
  taskId: id,
  runId: id.nullable().optional(),
});
export const AgentRuntimePreparationRetrySchema = AgentRuntimeTargetSchema.extend({
  requestId: id,
  runId: id,
  workLocally: z.boolean(),
}).strict();
const queueControls = [
  AgentRuntimeTargetSchema.extend({
    requestId: id,
    action: z.literal("resume"),
    runId: id.optional(),
  }).strict(),
  AgentRuntimeTargetSchema.extend({
    requestId: id,
    action: z.literal("cancel"),
    runId: id,
  }).strict(),
  AgentRuntimeTargetSchema.extend({
    requestId: id,
    action: z.literal("reorder"),
    beforeRunId: id.nullable().optional(),
    orderedRunIds: z
      .array(id)
      .min(1)
      .max(128)
      .refine((ids) => new Set(ids).size === ids.length),
  }).strict(),
  AgentRuntimeTargetSchema.extend({
    requestId: id,
    action: z.literal("steer"),
    runId: id,
    targetRunId: id,
  }).strict(),
] as const;
export const AgentRuntimeQueueSchema = z.discriminatedUnion("action", [
  ...queueControls,
  AgentRuntimeTargetSchema.extend({
    requestId: id,
    action: z.literal("edit"),
    runId: id,
    message: AgentRuntimeMessageSchema,
    presentationTicket: CodexTurnPresentationTicketSchema.optional(),
  }).strict(),
]);

/** The context records a message carries beside its words; the Runtime checks each record. */
const HostedChatContextSchema = z
  .object({
    version: z.literal(1),
    records: z.array(
      z
        .object({ kind: z.string().max(64), label: z.string().max(200), payload: z.unknown() })
        .strict(),
    ),
  })
  .strict() satisfies z.ZodType<AgentRuntimeMessage["context"]>;
/** The most files one message to a chat on a Space's host carries, from any Device. */
export const HOSTED_CHAT_MAX_FILES = 12;
/**
 * What a Member's Device sends to a chat that runs on its Space host: words, the context they
 * reference and the choices that shape the Run, as a local Composer sends them. Images and files
 * travel as Library Files the Member uploaded, which the host reads with the Member's authority;
 * no Device path, byte or window that presents the turn crosses to the host.
 */
export const HostedChatMessageSchema = z
  .object({
    messageId: id,
    text: messageText,
    fileRefs: z.array(z.string().min(1).max(512)).max(HOSTED_CHAT_MAX_FILES).optional(),
    /** Which of those files hold text the Member pasted. */
    pastedTexts: z
      .array(PastedTextInfoSchema.extend({ fileRef: z.string().min(1).max(512) }))
      .max(HOSTED_CHAT_MAX_FILES)
      .optional(),
    context: HostedChatContextSchema.optional(),
    agentConfigs: AgentConfigsSchema.optional(),
    modelSelection: AgentRuntimeModelSelectionSchema.optional(),
    interactionMode: AgentRuntimeInteractionModeSchema.optional(),
  })
  .strict();
/**
 * A new chat a Member starts on the Space host, with or without a Project, from a desktop or a
 * phone. It runs in the host's tasks directory, or where the host runs the Project, in its
 * checkout or a new worktree the host prepares; the starter owns it.
 */
export const HostedChatStartSchema = z
  .object({
    sessionId: id,
    launchId: id,
    acceptedAt: z.number().int().nonnegative(),
    projectId: id.nullable(),
    title: ChatNamingSchema,
    initialPageIds: z.array(id).max(16).optional(),
    modelSelection: AgentRuntimeModelSelectionSchema,
    interactionMode: AgentRuntimeInteractionModeSchema,
    systemPrompt: ChatSystemPromptSchema.optional(),
    runInTarget: z.enum(["localProject", "newWorktree"]).optional(),
    message: HostedChatMessageSchema,
  })
  .strict();
/** While a Run is active a message waits behind it or redirects it; otherwise it starts one. */
export const HostedChatDeliverySchema = z.enum(["send", "queue", "steer"]);
export const HostedChatMessageInputSchema = AgentRuntimeTargetSchema.extend({
  message: HostedChatMessageSchema,
  delivery: HostedChatDeliverySchema,
}).strict();
/** A Member's rewrite of their own message, which Core admits only while no one has replied. */
export const HostedChatRewriteSchema = AgentRuntimeTargetSchema.extend({
  requestId: id,
  runId: id,
  message: HostedChatMessageSchema,
}).strict();
export const HostedChatQueueSchema = z.discriminatedUnion("action", [
  ...queueControls,
  AgentRuntimeTargetSchema.extend({
    requestId: id,
    action: z.literal("edit"),
    runId: id,
    message: HostedChatMessageSchema,
  }).strict(),
]);
export const AgentRuntimeSideChatCreateSchema = z
  .object({
    source: AgentRuntimeTargetSchema,
    sessionId: id,
    requestId: id,
    acceptedAt: z.number().int().nonnegative(),
  })
  .strict();
export const AgentRuntimeSideChatDeleteSchema = z.object({ sessionId: id, requestId: id }).strict();
export const AgentRuntimeSideChatPromoteSchema = z
  .object({ sessionId: id, requestId: id })
  .strict();
export const AgentRuntimeForkSchema = z
  .object({
    source: AgentRuntimeTargetSchema,
    sessionId: id,
    requestId: id,
    acceptedAt: z.number().int().nonnegative(),
    environment: z.enum(["same-directory", "worktree"]),
    sourceRunId: id.optional(),
    runInEnvironmentPath: id.nullable().optional(),
  })
  .strict();
/** A fork a Member asks a chat's Space host for; the host's own workspace setup applies. */
export const HostedChatForkSchema = AgentRuntimeForkSchema.omit({ runInEnvironmentPath: true });
export const AgentRuntimeHistorySchema = AgentRuntimeTargetSchema.extend({
  cursor: z.union([
    id,
    z
      .object({
        type: z.literal("item"),
        sourceThreadId: id,
        sourceItemId: id,
        ordinal: z.number().int().nonnegative().optional(),
      })
      .strict(),
  ]),
  throughEntryId: id.optional(),
  conversationOnly: z.boolean().optional(),
});
export const AgentRuntimeQueueReadSchema = AgentRuntimeTargetSchema.extend({
  cursor: id.optional(),
});
export const AgentRuntimeRunSchema = AgentRuntimeTargetSchema.extend({ runId: id });
export const AgentRuntimeUsageSchema = AgentRuntimeTargetSchema.extend({ runId: id.optional() });
export const AgentRuntimeReplyPreviewsSchema = z
  .object({ sessionIds: z.array(id).min(1).max(CHAT_REPLY_PREVIEW_BATCH_LIMIT) })
  .strict();
export const AgentRuntimeItemSchema = AgentRuntimeTargetSchema.extend({
  itemId: id,
  sourceThreadId: id.optional(),
  full: z.literal(true).optional(),
});
export const AgentRuntimeAttachmentSchema = AgentRuntimeTargetSchema.extend({
  itemId: id,
  attachmentId: id,
  sourceThreadId: id.optional(),
  variant: z.enum(AGENT_RUNTIME_ATTACHMENT_VARIANTS).optional(),
}).strict();
/** The most bytes of a hosted chat's attachment that one read returns, before base64. */
export const HOSTED_CHAT_ATTACHMENT_CHUNK_BYTES = 1024 * 1024;
/**
 * One range of a hosted chat's attachment, named by the identities its transcript carries. Every
 * range after the first names the first one's version, so a read never splices two versions.
 */
export const HostedChatAttachmentReadSchema = AgentRuntimeAttachmentSchema.extend({
  offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  length: z.number().int().min(1).max(HOSTED_CHAT_ATTACHMENT_CHUNK_BYTES),
  version: z.string().min(1).max(128).optional(),
}).strict();
export type HostedChatAttachmentChunk = {
  readonly base64: string;
  readonly totalBytes: number;
  /** A picture's type comes from its own bytes; nothing else is ever an `image/` type here. */
  readonly mimeType: string | null;
  readonly name: string | null;
  readonly version: string;
};
export const AgentRuntimeObserveSchema = AgentRuntimeTargetSchema.extend({
  subscriptionId: id,
  afterSequence: z.number().int().nonnegative().optional(),
  subagentTree: z.boolean().optional(),
  eventTypes: z
    .array(z.enum(AGENT_RUNTIME_CONTROL_EVENT_TYPES))
    .min(1)
    .max(AGENT_RUNTIME_CONTROL_EVENT_TYPES.length)
    .optional(),
  delivery: z.literal("transcript").optional(),
});
export const AgentRuntimeUnobserveSchema = z.object({ subscriptionId: id }).strict();
export const AgentRuntimeRestartSchema = z.object({ generation: id }).strict();
export const AgentRuntimeReaderWaitingSchema = z
  .object({ reads: z.array(id).max(AGENT_RUNTIME_READER_WAITING_LIMIT) })
  .strict();
export const AgentRuntimeComposerSkillsSchema = z
  .object({ instanceId: z.string().min(1), cwd: z.string().min(1).nullable() })
  .strict();

export const AgentRuntimeCatalogSchema = z
  .object({
    refresh: z.boolean().optional(),
    waitForChecks: z.boolean().optional(),
    instanceIds: z.array(z.string().trim().min(1).max(128)).max(32).optional(),
  })
  .strict();
export const AgentWindowsSandboxReadSchema = z
  .object({
    instanceId: id,
    refresh: z.boolean().optional(),
  })
  .strict();
export const AgentWindowsSandboxSetupSchema = z
  .object({
    instanceId: id,
    mode: z.enum(["elevated", "unelevated"]),
  })
  .strict();
export const AgentWindowsSandboxCancelSchema = z
  .object({
    instanceId: id,
    generation: z.string().min(1).max(128),
  })
  .strict();
export const AgentRuntimeProviderUpdateSchema = z.object({ instanceId: id }).strict();
export const SubscriptionUsageLogoutClaudeSchema = z
  .object({ instanceIds: z.array(z.string().trim().min(1).max(128)).min(1).max(32) })
  .strict();
