import { z } from "zod";
import {
  MAX_INBOX_ADDITION_CHARS,
  MAX_INBOX_ADDITIONS,
  MAX_INBOX_BATCH_NAME_CHARS,
  MAX_INBOX_TIDY_INSTRUCTION_CHARS,
} from "../inbox";
import type {
  InboxArrangeFollowUpsInput,
  InboxRenameBatchInput,
  ActivityWindowInput,
  InboxConfirmInput,
  InboxDecideTurnInput,
  InboxTidyInput,
  InboxConfirmationDraft,
  InboxPreparedConfirmation,
  InboxExecutionSelection,
  InboxSuggestionRequestInput,
  InboxSuggestionStopInput,
  InboxUndoInput,
  InboxPageBasis,
  InboxChatTargetsInput,
  InboxDispatchAction,
  InboxDispatchInput,
  InboxEditInput,
  InboxPageIdsInput,
  InboxProposalInput,
  InboxSendInput,
  InboxStartRequest,
  InboxSetImportantInput,
  InboxSetKindInput,
  InboxSummaryInput,
  InboxWindowInput,
  SessionFollowUpsInput,
} from "../inbox";
import { isBoundedOperationId } from "../operation-identity";
import { AgentRuntimeModelSelectionSchema } from "./agent-runtime-api";
import { InboxScopeSchema } from "./inbox-scope";
import { InboxAgentChoiceSchema } from "./inbox-settings";

export const MAX_INBOX_MESSAGE_BYTES = 64 * 1024;
/** A sender's title is a short label; Core enforces the same bound for every sender. */
export const MAX_INBOX_TITLE_LENGTH = 200;
export const MAX_INBOX_DISPATCH_PAGES = 16;
export const MAX_INBOX_BULK_PAGES = 200;
export const MAX_INBOX_PROMPT_BYTES = 32 * 1024;

const id = z.string().trim().min(1).max(512);
const operationId = id.refine(isBoundedOperationId, "Operation identity is invalid");
const utf8Bytes = (value: string) => new TextEncoder().encode(value).length;

const pageIds = (maximum: number) =>
  z
    .array(id)
    .min(1)
    .max(maximum)
    .refine((values) => new Set(values).size === values.length, "Inbox entries must be unique");

const messageBody = z
  .string()
  .refine((value) => value.trim().length > 0, "Message is empty")
  .refine((value) => utf8Bytes(value) <= MAX_INBOX_MESSAGE_BYTES, "Message is too long");

const prompt = z
  .string()
  .trim()
  .min(1)
  .refine((value) => utf8Bytes(value) <= MAX_INBOX_PROMPT_BYTES, "Prompt is too long");

export const InboxEntryKindSchema = z.enum(["note", "todo", "question"]);
export const InboxWindowFilterSchema = z.enum(["inbox", "follow_ups", "processed", "snoozed"]);
export const InboxSnoozedUntilSchema = z.iso.datetime({ offset: true }).max(64);

/** An exact Agent assignment: the Agent, its model and, when chosen, its effort. */
const AgentSelectionSchema = z.strictObject({
  instanceId: id,
  model: id,
  effort: z.string().trim().min(1).max(128).nullable(),
});

const additions = z
  .array(z.string().trim().min(1).max(MAX_INBOX_ADDITION_CHARS))
  .max(MAX_INBOX_ADDITIONS)
  .default([]);

export const InboxSkillNameSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9:_-]*$/);
export const InboxSuggestedSkillsSchema = z
  .array(
    z.strictObject({
      name: InboxSkillNameSchema,
      reason: z.string().max(160).regex(/\S/, "Reason is empty"),
    }),
  )
  .max(3);
export const InboxDroppedSkillNamesSchema = z.array(InboxSkillNameSchema).max(3);
const skillInvocations = z
  .array(
    z.strictObject({
      name: InboxSkillNameSchema,
      path: z.string().min(1),
      instanceId: id,
      cwd: z.string().min(1),
    }),
  )
  .max(3)
  .optional();

export const InboxDispatchActionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("snooze"), snoozedUntil: InboxSnoozedUntilSchema }),
  z.strictObject({
    type: z.literal("plan"),
    summary: z.string().trim().min(1).max(200),
    steps: z
      .array(
        z.strictObject({
          key: id,
          projectId: id,
          title: z.string().trim().min(1).max(120),
          body: z.string().max(4000),
          agent: AgentSelectionSchema.nullable(),
          blockedBy: z.array(id).max(7),
        }),
      )
      .min(2)
      .max(8),
  }),
  z
    .object({
      type: z.literal("execute_decision"),
      decisionId: id,
      agent: InboxAgentChoiceSchema.nullable(),
    })
    .strict(),
  z.object({ type: z.literal("keep") }).strict(),
  z.strictObject({ type: z.literal("mark_done") }),
  z
    .object({
      type: z.literal("save_to_notes"),
      parentPageId: z.string().min(1).max(512).nullable(),
    })
    .strict(),
  z
    .object({
      type: z.literal("new_chat"),
      projectId: id.nullable(),
      prompt,
      agent: InboxAgentChoiceSchema.nullable().default(null),
      worktree: z.boolean().nullable().optional(),
      additions,
      skills: InboxSuggestedSkillsSchema.default([]),
    })
    .strict(),
  z
    .object({
      type: z.literal("send_to_chat"),
      sessionId: id,
      prompt,
      additions,
      skills: InboxSuggestedSkillsSchema.default([]),
    })
    .strict(),
  z.strictObject({
    type: z.literal("fork_chat"),
    sessionId: id,
    newWorktree: z.boolean().nullable().optional(),
    prompt,
    additions,
    skills: InboxSuggestedSkillsSchema.default([]),
  }),
  z.object({ type: z.literal("move_to_project"), projectId: id }).strict(),
]) satisfies z.ZodType<InboxDispatchAction>;

export const InboxPageBasisSchema = z
  .object({
    pageId: id,
    contentHash: z.string().regex(/^[a-f0-9]{64}$/u),
  })
  .strict() satisfies z.ZodType<InboxPageBasis>;

const basis = z
  .array(InboxPageBasisSchema)
  .min(1)
  .max(MAX_INBOX_DISPATCH_PAGES)
  .refine(
    (values) => new Set(values.map((value) => value.pageId)).size === values.length,
    "Message revisions must be unique",
  );

export const InboxExecutionSelectionSchema = z
  .object({
    modelSelection: AgentRuntimeModelSelectionSchema,
    interactionMode: z.enum(["default", "plan"]),
    // A selection frozen before the choice existed ran in a worktree, as it still does.
    worktree: z.boolean().default(true),
  })
  .strict() satisfies z.ZodType<InboxExecutionSelection>;

export const InboxSummaryInputSchema = z
  .object({ scope: InboxScopeSchema })
  .strict() satisfies z.ZodType<InboxSummaryInput>;

export const SessionFollowUpsInputSchema = z
  .object({ sessionId: id })
  .strict() satisfies z.ZodType<SessionFollowUpsInput>;

export const InboxChatTargetsInputSchema = z
  .object({
    scope: InboxScopeSchema,
    query: z.string().trim().max(512),
    after: z.string().min(1).max(4096).nullable().optional(),
    first: z.number().int().min(1).max(100).optional(),
  })
  .strict() satisfies z.ZodType<InboxChatTargetsInput>;

export const InboxWindowInputSchema = z
  .object({
    scope: InboxScopeSchema,
    filter: InboxWindowFilterSchema,
    after: z.string().min(1).max(4096).nullable().optional(),
    first: z.number().int().min(1).max(200).optional(),
  })
  .strict() satisfies z.ZodType<InboxWindowInput>;

export const InboxStartRequestSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("new_chat") }).strict(),
  z.object({ kind: z.literal("routed") }).strict(),
]) satisfies z.ZodType<InboxStartRequest>;

export const InboxSendInputSchema = z
  .object({
    replyToPageId: id.optional(),
    turnEpisode: id.optional(),
    operationId,
    pageId: id,
    documentId: id,
    issuedAt: z.number().int().nonnegative(),
    storeEpoch: id,
    scope: InboxScopeSchema,
    title: z
      .string()
      .trim()
      .min(1)
      .max(MAX_INBOX_TITLE_LENGTH)
      .refine(
        (value) => !/[\r\n\t\u2028\u2029]/u.test(value),
        "Title must be a single line without tabs",
      )
      .optional(),
    body: messageBody,
    start: InboxStartRequestSchema.optional(),
    requireConfirmation: z.boolean().optional(),
    suggestOnRequest: z.boolean().optional(),
    agent: AgentSelectionSchema.optional(),
  })
  .strict()
  .refine(
    (input) => !(input.start || input.agent) || (!input.replyToPageId && !input.turnEpisode),
    "Only a new message can request a start or choose what does its work",
  )
  .refine(
    (input) =>
      !input.requireConfirmation || !(input.start || input.replyToPageId || input.turnEpisode),
    "Only a new message without a start can be saved for later",
  )
  .refine(
    (input) =>
      !input.suggestOnRequest || !(input.start || input.replyToPageId || input.turnEpisode),
    "Only a new message without a start can wait to be asked about",
  ) satisfies z.ZodType<InboxSendInput>;

export const InboxEditInputSchema = z
  .object({ pageId: id, basis: InboxPageBasisSchema, originalBody: messageBody, body: messageBody })
  .strict()
  .refine(
    (input) => input.pageId === input.basis.pageId,
    "Message revision belongs to another Page",
  ) satisfies z.ZodType<InboxEditInput>;

export const InboxConfirmInputSchema = z
  .object({
    storeEpoch: id,
    operationId,
    sessionId: id,
    basis,
    executionSelection: InboxExecutionSelectionSchema.nullable().optional(),
    proposalId: id,
    expectedRevision: z.number().int().min(1),
    action: InboxDispatchActionSchema.optional(),
    droppedSkillNames: InboxDroppedSkillNamesSchema.optional(),
    skillInvocations,
  })
  .strict() satisfies z.ZodType<InboxConfirmInput>;

export const InboxDispatchInputSchema = z
  .object({
    storeEpoch: id,
    operationId,
    proposalId: id,
    sessionId: id,
    basis,
    executionSelection: InboxExecutionSelectionSchema.nullable().optional(),
    pageIds: pageIds(MAX_INBOX_DISPATCH_PAGES),
    action: InboxDispatchActionSchema,
  })
  .strict() satisfies z.ZodType<InboxDispatchInput>;

export const InboxSkillAvailabilityInputSchema = z.strictObject({
  proposalId: id,
  expectedRevision: z.number().int().min(1),
  pageId: id,
  target: z.discriminatedUnion("type", [
    z.strictObject({
      type: z.literal("new_chat"),
      projectId: id.nullable(),
      instanceId: id.nullable(),
    }),
    z.strictObject({ type: z.literal("send_to_chat"), sessionId: id }),
  ]),
});

export const InboxConfirmationDraftSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("proposal"),
      storeEpoch: id,
      proposalId: id,
      expectedRevision: z.number().int().min(1),
      basis,
      action: InboxDispatchActionSchema.optional(),
      droppedSkillNames: InboxDroppedSkillNamesSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("direct"),
      storeEpoch: id,
      pageIds: pageIds(MAX_INBOX_DISPATCH_PAGES),
      basis,
      action: InboxDispatchActionSchema,
    })
    .strict(),
]) satisfies z.ZodType<InboxConfirmationDraft>;

export const InboxPreparedConfirmationSchema = z.discriminatedUnion("kind", [
  InboxConfirmInputSchema.extend({ kind: z.literal("proposal") }),
  InboxDispatchInputSchema.extend({ kind: z.literal("direct") }),
]) satisfies z.ZodType<InboxPreparedConfirmation>;

export const InboxTidyInputSchema = z.strictObject({
  requestId: id,
  scope: InboxScopeSchema,
  instruction: z.string().trim().max(MAX_INBOX_TIDY_INSTRUCTION_CHARS).nullable(),
  pageIds: z.array(id).nullable(),
}) satisfies z.ZodType<InboxTidyInput>;

export const InboxDecideTurnInputSchema = z.strictObject({
  operationId,
  pageId: id,
  episode: id,
  adviceId: id.nullable(),
  decision: z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("reply"), body: messageBody }),
    z.strictObject({ type: z.literal("accept") }),
    z.strictObject({ type: z.literal("start") }),
    z.strictObject({ type: z.literal("snooze"), until: InboxSnoozedUntilSchema.nullable() }),
    z.strictObject({ type: z.literal("settle") }),
  ]),
}) satisfies z.ZodType<InboxDecideTurnInput>;

export const InboxUndoInputSchema = z
  .object({ operationId, undoToken: id })
  .strict() satisfies z.ZodType<InboxUndoInput>;

export const InboxPageIdsInputSchema = z
  .object({ pageIds: pageIds(MAX_INBOX_BULK_PAGES) })
  .strict() satisfies z.ZodType<InboxPageIdsInput>;

export const InboxBatchNameSchema = z.string().trim().min(1).max(MAX_INBOX_BATCH_NAME_CHARS);

export const InboxArrangeFollowUpsInputSchema = InboxPageIdsInputSchema.extend({
  destination: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("inbox") }),
    z.strictObject({ kind: z.literal("follow_ups") }),
    z.strictObject({ kind: z.literal("batch"), batchId: id }),
    z.strictObject({ kind: z.literal("new_batch"), batchId: id, name: InboxBatchNameSchema }),
    z.strictObject({ kind: z.literal("ungrouped") }),
  ]),
}) satisfies z.ZodType<InboxArrangeFollowUpsInput>;

export const InboxRenameBatchInputSchema = z.strictObject({
  batchId: id,
  name: InboxBatchNameSchema,
}) satisfies z.ZodType<InboxRenameBatchInput>;

export const InboxSetSnoozeInputSchema = InboxPageIdsInputSchema.extend({
  until: InboxSnoozedUntilSchema,
});

export const InboxSuggestionRequestInputSchema = z
  .object({
    requestId: id,
    mode: z.enum(["auto", "grouped", "refine", "batch"]),
    pageIds: pageIds(MAX_INBOX_DISPATCH_PAGES),
    basis,
    proposalId: id.nullable().optional(),
    expectedRevision: z.number().int().positive().nullable().optional(),
    correction: z.string().trim().min(1).max(4_000).nullable().optional(),
  })
  .strict()
  .superRefine((input, context) => {
    const members = new Set(input.pageIds);
    if (
      input.basis.length !== members.size ||
      input.basis.some((entry) => !members.has(entry.pageId))
    )
      context.addIssue({
        code: "custom",
        message: "Every selected message needs its exact revision",
      });
    if (input.mode === "refine") {
      if (!input.proposalId || !input.expectedRevision || !input.correction)
        context.addIssue({
          code: "custom",
          message: "Refining needs the current suggestion and a correction",
        });
      return;
    }
    if (input.proposalId || input.expectedRevision || input.correction)
      context.addIssue({
        code: "custom",
        message: "Only a refinement can name a suggestion or correction",
      });
  }) satisfies z.ZodType<InboxSuggestionRequestInput>;

export const InboxSuggestionStopInputSchema = z
  .object({ pageId: id })
  .strict() satisfies z.ZodType<InboxSuggestionStopInput>;

export const InboxSetKindInputSchema = z
  .object({ pageId: id, kind: InboxEntryKindSchema.nullable() })
  .strict() satisfies z.ZodType<InboxSetKindInput>;

export const InboxSetImportantInputSchema = z
  .object({ pageId: id, important: z.boolean() })
  .strict() satisfies z.ZodType<InboxSetImportantInput>;

export const InboxProposalInputSchema = z
  .object({ proposalId: id })
  .strict() satisfies z.ZodType<InboxProposalInput>;

export const ActivityWindowInputSchema = InboxWindowInputSchema.extend({
  filter: z.enum(["all", "messages", "decisions", "problems"]),
}) satisfies z.ZodType<ActivityWindowInput>;
export const RetryProblemInputSchema = z.strictObject({ operationId, problemId: id });
