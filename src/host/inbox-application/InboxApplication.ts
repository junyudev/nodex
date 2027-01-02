import { InboxSkillAvailabilityInputSchema } from "../../shared/schemas/inbox";
import { inboxSkillTokens, makeInboxSkills, type InboxSkillOffer } from "./inbox-skills";
import {
  inboxActionSkills,
  type InboxSkillAvailabilityInput,
  type InboxSkillAvailability,
} from "../../shared/inbox";
import { inboxAgentChoiceOf } from "../../shared/inbox-assignment";
import { inboxHasUsageToSpare } from "../../shared/inbox-suggestion-policy";
import type { ActivityWindowInput, ActivityWindow, RetryProblemInput } from "../../shared/inbox";
import type { AgentSelection } from "../../shared/work-graph";
import { ActivityWindowInputSchema, RetryProblemInputSchema } from "../../shared/schemas/inbox";
import { WorkApplication } from "../work-application/WorkApplication";
import { effectiveHolds, scopeHeld, spaceHeld } from "../work-application/execution-holds";
import { inboxRoutingDeadline, inboxRoutingIdentity } from "./inbox-suggestions";
import {
  decideInboxReply,
  inboxReplyDestination,
  nativeInboxReplyUnavailableReason,
  type ReplyDispatch,
} from "./inbox-replies";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import { HostInvocation } from "../HostInvocation";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { deriveSessionDispatchIdentity } from "../../main/app-tools/session-dispatch-identity";
import { createStableOperationId } from "../../main/core-runtime/operation-identity";
import { inboxPageBasisFromCore } from "../../main/core-client/inbox-adapter";
import type {
  InboxArrangeFollowUpsInput,
  InboxRenameBatchInput,
  InboxChatTargets,
  InboxChatTargetsInput,
  InboxConfirmInput,
  InboxDecideTurnInput,
  InboxDecideTurnResult,
  InboxTidyInput,
  InboxTidyResult,
  InboxConfirmationDraft,
  InboxPreparedConfirmation,
  InboxDecisionResult,
  InboxSuggestionRequestInput,
  InboxSuggestionStopInput,
  InboxUndoInput,
  InboxCounts,
  InboxDispatchInput,
  InboxEnsureNotesInput,
  InboxEnsureNotesResult,
  InboxEditInput,
  InboxPageIdsInput,
  InboxProposalInput,
  InboxSendInput,
  InboxAgentChoice,
  InboxSettings,
  InboxSendResult,
  InboxSetImportantInput,
  InboxSetKindInput,
  InboxSetSnoozeInput,
  InboxSummary,
  InboxSummaryInput,
  InboxWindow,
  InboxWindowInput,
  SessionFollowUps,
  SessionFollowUpsInput,
} from "../../shared/inbox";
import {
  InboxArrangeFollowUpsInputSchema,
  InboxRenameBatchInputSchema,
  InboxChatTargetsInputSchema,
  InboxConfirmInputSchema,
  InboxDecideTurnInputSchema,
  InboxTidyInputSchema,
  InboxConfirmationDraftSchema,
  InboxUndoInputSchema,
  InboxDispatchInputSchema,
  InboxEditInputSchema,
  InboxPageIdsInputSchema,
  InboxProposalInputSchema,
  InboxSendInputSchema,
  InboxSetImportantInputSchema,
  InboxSetKindInputSchema,
  InboxSetSnoozeInputSchema,
  InboxSuggestionRequestInputSchema,
  InboxSuggestionStopInputSchema,
  InboxSummaryInputSchema,
  InboxWindowInputSchema,
  SessionFollowUpsInputSchema,
} from "../../shared/schemas/inbox";
import { writeInlineMarkdown } from "../../shared/nodex-markdown";
import { createUuidV7 } from "../../shared/uuid-v7";
import {
  inboxArrangeFollowUpsToCore,
  inboxAssignedAgentFromCore,
  inboxChatFromCore,
  inboxCountsFromCore,
  inboxDecisionFromCore,
  inboxDispatchActionFromCore,
  inboxPageBasisToCore,
  inboxExecutionSelectionToCore,
  inboxDispatchActionToCore,
  activityWindowFromCore,
  inboxItemFromCore,
  sessionFollowUpsFromCore,
  inboxScopeToCore,
  inboxStopSuggestionToCore,
  inboxSummaryFromCore,
  inboxNotesFromCore,
  type CoreInboxDispatchContext,
  type CoreInboxDispatchWork,
  type CoreInboxPageBasis,
  type CoreInboxSuggestionInput,
  type CoreInboxSuggestionRequest,
} from "../../main/core-client/inbox-adapter";
import type {
  ProjectWorkspaceApplyInput,
  ProjectWorkspaceRead,
  ProjectWorkspaceReadSnapshot,
} from "../../main/core-client/types";
import { CoreModuleResponseError } from "../../main/core-client/core-client";
import { CoreModules } from "../../main/core-runtime/CoreModules";
import { CoreRuntimeError } from "../../main/core-runtime/CoreRuntimeError";
import { StoreAdministration } from "../../main/core-runtime/StoreAdministration";
import type { ProjectWorkspaceCommandResult } from "../../main/project-application/ProjectWorkspace";
import { AgentRuntimeApplication } from "../../main/agent-runtime/AgentRuntimeApplication";
import { ApplicationSettings } from "../../main/settings/ApplicationSettings";
import { resolveAssignedInboxModel, resolveInboxModel } from "./InboxRuntimeSelection";
import { InboxRuntimeError } from "./InboxRuntimeError";
import { createOperationId } from "../../main/core-runtime/operation-identity";
import { automationDecisionCapture, automationDecisionTitle } from "./automation-decision";
import type { AutomationClaim } from "../automation-application/AutomationApplication";
import type { AutomationHeldDecision } from "../../shared/types";

type DecisionClaim = Pick<
  AutomationClaim,
  "leaseId" | "dispatchId" | "scheduledFor" | "scriptRecords"
> & {
  readonly definition: Pick<AutomationClaim["definition"], "name">;
};

export class InboxApplicationError extends Schema.TaggedError<InboxApplicationError>()(
  "InboxApplicationError",
  {
    operation: Schema.String,
    message: Schema.String,
    cause: Schema.Defect(),
    mayHaveCommitted: Schema.optionalKey(Schema.Literal(true)),
  },
) {}

export { InboxRuntimeError } from "./InboxRuntimeError";

export interface InboxEntryName {
  readonly basis: CoreInboxPageBasis;
  readonly title: string;
}

/** One Inbox row to snooze as the reader saw it; without a time it waits to be woken. */
interface InboxRowSnooze {
  readonly pageId: string;
  readonly episode: string | null;
  readonly until: string | null;
}

type InboxEffect<A> = Effect.Effect<A, InboxApplicationError>;
type InboxMutation<A = void> = InboxEffect<ProjectWorkspaceCommandResult<A>>;
export type InboxSuggestionSettlement = Omit<
  Extract<ProjectWorkspaceApplyInput["intent"], { kind: "settle_inbox_suggestion" }>,
  "kind"
>;
export type InboxDispatchFence = Pick<
  CoreInboxDispatchWork,
  "proposal_id" | "revision" | "message_id"
>;

export interface InboxRoutingStatus {
  readonly deadline: number;
  readonly failureMessage: string | null;
  readonly needsFollowup: boolean;
}

/** The Inbox's Core-backed application Interface for renderers, Agents, and host workers. */
export class InboxApplication extends Context.Service<
  InboxApplication,
  {
    readonly executionHeld: (input?: {
      readonly pageIds?: readonly string[];
      readonly sessionId?: string;
    }) => InboxEffect<boolean>;
    readonly holdAutomationDecision: (claim: DecisionClaim) => InboxEffect<void>;
    readonly confirmAutomationDecision: (
      automationDecision: AutomationHeldDecision,
    ) => InboxEffect<void>;
    readonly chatTargets: (input: InboxChatTargetsInput) => InboxEffect<InboxChatTargets>;
    readonly entry: (pageId: string) => InboxEffect<import("../../shared/inbox").InboxItem | null>;
    readonly summary: (input: InboxSummaryInput) => InboxEffect<InboxSummary>;
    readonly ensureNotes: (input: InboxEnsureNotesInput) => InboxMutation<InboxEnsureNotesResult>;
    /** Messages waiting in the Library Inbox and in each Project's Inbox. */
    readonly counts: InboxEffect<InboxCounts>;
    readonly window: (input: InboxWindowInput) => InboxEffect<InboxWindow>;
    readonly sessionFollowUps: (input: SessionFollowUpsInput) => InboxEffect<SessionFollowUps>;
    readonly message: (
      pageId: string,
    ) => InboxEffect<{ readonly item: InboxWindow["items"][number]; readonly storeEpoch: string }>;
    readonly activity: (input: ActivityWindowInput) => InboxEffect<ActivityWindow>;
    readonly retryProblem: (input: RetryProblemInput) => InboxMutation;
    readonly replyDestination: (
      pageId: string,
      body: string,
    ) => InboxEffect<import("../../shared/inbox").InboxReplyDestination>;
    readonly send: (input: InboxSendInput) => InboxMutation<InboxSendResult>;
    readonly skillAvailability: (
      input: InboxSkillAvailabilityInput,
    ) => InboxEffect<readonly InboxSkillAvailability[]>;
    readonly prepareConfirmation: (
      input: InboxConfirmationDraft,
      identity?: { readonly operationId: string; readonly sessionId: string },
    ) => InboxEffect<InboxPreparedConfirmation>;
    readonly undo: (input: InboxUndoInput) => InboxMutation;
    /**
     * Saves a stream rewrite and queues automatic advice, keeping the previous proposal visible.
     */
    readonly edit: (input: InboxEditInput, operationId?: string) => InboxMutation;
    readonly confirm: (
      input: InboxConfirmInput,
      confirmedBy?: "user" | "nodex",
    ) => InboxMutation<InboxDecisionResult>;
    readonly dispatch: (input: InboxDispatchInput) => InboxMutation<InboxDecisionResult>;
    readonly keep: (
      input: InboxPageIdsInput,
      operationId?: string,
    ) => InboxMutation<InboxDecisionResult>;
    readonly wake: (input: InboxPageIdsInput, operationId?: string) => InboxMutation;
    readonly setSnooze: (input: InboxSetSnoozeInput, operationId?: string) => InboxMutation;
    /** Snoozes one row as the reader saw it: a message, or a Turn at its episode. */
    readonly snoozeRow: (input: InboxRowSnooze, operationId?: string) => InboxMutation;
    readonly markDone: (
      input: InboxPageIdsInput,
      operationId?: string,
    ) => InboxMutation<InboxDecisionResult>;
    readonly returnMessages: (input: InboxPageIdsInput, operationId?: string) => InboxMutation;
    readonly setKind: (input: InboxSetKindInput) => InboxMutation;
    readonly setImportant: (input: InboxSetImportantInput, operationId?: string) => InboxMutation;
    /** Moves follow-ups between the Inbox, their batches and no batch. */
    readonly arrangeFollowUps: (
      input: InboxArrangeFollowUpsInput,
      operationId?: string,
    ) => InboxMutation;
    readonly renameBatch: (input: InboxRenameBatchInput) => InboxMutation;
    readonly requestTidy: (input: InboxTidyInput) => InboxMutation<InboxTidyResult>;
    /** Agent callers carry their verified identity via CoreApplicationAgent, as with Work. */
    readonly decideTurn: (input: InboxDecideTurnInput) => InboxMutation<InboxDecideTurnResult>;
    readonly requestSuggestion: (input: InboxSuggestionRequestInput) => InboxMutation;
    readonly stopSuggestion: (input: InboxSuggestionStopInput) => InboxMutation;
    readonly pendingSuggestionRequestIds: (
      requestIds: readonly string[],
    ) => InboxEffect<readonly string[]>;
    readonly prepareSuggestions: (limit: number, automatic: boolean) => InboxEffect<void>;
    readonly suggestionRequests: (
      limit: number,
    ) => InboxEffect<readonly CoreInboxSuggestionRequest[]>;
    readonly suggestionRequest: (
      requestId: string,
    ) => InboxEffect<CoreInboxSuggestionRequest | null>;
    readonly beginRouting: (
      request: CoreInboxSuggestionRequest,
      decisionSessionId: string,
      skillOffers?: readonly InboxSkillOffer[],
    ) => InboxEffect<void>;
    readonly recordRoutingRefusal: (
      request: CoreInboxSuggestionRequest,
      reason: string,
    ) => InboxEffect<void>;
    /** Observes both carrying Runs without extending Core's first retained deadline. */
    readonly routingStatus: (
      request: CoreInboxSuggestionRequest,
    ) => InboxEffect<InboxRoutingStatus>;
    readonly autoConfirm: InboxEffect<void>;
    readonly settleSuggestion: (
      input: InboxSuggestionSettlement,
      operationId?: string,
    ) => InboxEffect<void>;
    readonly retryDispatch: (input: InboxProposalInput, operationId?: string) => InboxMutation;
    /** Erases messages: the Inbox forgets them now and Store maintenance collects their Pages. */
    readonly delete: (input: InboxPageIdsInput, operationId?: string) => InboxMutation;
    readonly pendingSuggestions: (
      limit: number,
    ) => InboxEffect<readonly CoreInboxSuggestionInput[]>;
    readonly dispatchContext: (pageIds: readonly string[]) => InboxEffect<CoreInboxDispatchContext>;
    /**
     * Names a still-provisional message whose content matches what the Agent read.
     * Returns its unchanged content basis, or null when the content or provisional title changed.
     */
    readonly nameEntry: (input: InboxEntryName) => InboxEffect<CoreInboxPageBasis | null>;
    readonly recordSuggestionFailure: (
      pageIds: readonly string[],
      message: string,
    ) => InboxEffect<void>;
    readonly outbox: (limit: number) => InboxEffect<readonly CoreInboxDispatchWork[]>;
    readonly beginDispatch: (work: InboxDispatchFence) => InboxEffect<void>;
    readonly completeDispatch: (
      work: InboxDispatchFence,
      threadId: string | null,
      unavailableSkillNames?: readonly string[],
    ) => InboxEffect<void>;
    readonly failDispatch: (
      work: InboxDispatchFence,
      message: string,
      kind: "rejected" | "unavailable" | "unknown",
    ) => InboxEffect<void>;
  }
>()("nodex/main/inbox-application/InboxApplication") {}

// Core refusals may contain diagnostics; each workflow chooses its public failure reason.
const coreRefusal = (cause: unknown) => {
  const refusal = Schema.is(CoreRuntimeError)(cause) ? cause.cause : cause;
  return refusal instanceof CoreModuleResponseError ? refusal.coreError : null;
};

const isNotFound = (cause: unknown): boolean => coreRefusal(cause)?.code === "not_found";

const errorMessage = (cause: unknown): string => {
  const refusal = coreRefusal(cause);
  if (refusal) return refusal.message;
  return cause instanceof Error && cause.message.trim()
    ? cause.message
    : "The Inbox operation failed";
};

type ApplyIntent = ProjectWorkspaceApplyInput["intent"];

const expectVariant = <Kind extends ProjectWorkspaceReadSnapshot["value"]["kind"]>(
  snapshot: ProjectWorkspaceReadSnapshot,
  kind: Kind,
): Extract<ProjectWorkspaceReadSnapshot["value"], { kind: Kind }> => {
  if (snapshot.value.kind === kind) {
    return snapshot.value as Extract<ProjectWorkspaceReadSnapshot["value"], { kind: Kind }>;
  }
  throw new Error(`Core returned ${snapshot.value.kind} for Inbox ${kind}`);
};

export const make = Effect.gen(function* () {
  const core = yield* CoreModules;
  const administration = yield* StoreAdministration;
  const runtime = yield* AgentRuntimeApplication;
  const settings = yield* ApplicationSettings;
  const work = yield* WorkApplication;

  const fail = (operation: string) => (cause: unknown) =>
    new InboxApplicationError({ operation, message: errorMessage(cause), cause });

  const executionHeld: InboxApplication["Service"]["executionHeld"] = Effect.fn(
    "InboxApplication.executionHeld",
  )(
    function* (input?: { readonly pageIds?: readonly string[]; readonly sessionId?: string }) {
      if (yield* spaceHeld(core)) return true;
      if (
        input?.sessionId &&
        (yield* effectiveHolds(core, { kind: "session", session_id: input.sessionId })).length
      )
        return true;
      for (const page of input?.pageIds ?? [])
        if ((yield* effectiveHolds(core, { kind: "page", page_id: page })).length) return true;
      return false;
    },
    Effect.mapError(fail("execution-hold")),
  );
  const parse = <A>(operation: string, run: () => A): InboxEffect<A> =>
    Effect.try({ try: run, catch: fail(operation) });

  // Inbox is Space-wide. A relayed person action retains Core's verified Member audience.
  const read = (operation: string, request: ProjectWorkspaceRead) =>
    Effect.flatMap(HostInvocation, (invocation) =>
      core.workspace.read(request, { hostInvocation: invocation ?? undefined }, null),
    ).pipe(Effect.mapError(fail(operation)));

  const apply = (
    operation: string,
    intent: ApplyIntent,
    operationId = createOperationId(`inbox.${operation}`),
  ) =>
    Effect.flatMap(HostInvocation, (invocation) =>
      core.workspace.apply(
        { operationId, intent },
        { hostInvocation: invocation ?? undefined },
        null,
      ),
    ).pipe(Effect.mapError(fail(operation)));
  const mutate = (operation: string, intent: ApplyIntent, operationId?: string): InboxMutation =>
    apply(operation, intent, operationId).pipe(
      Effect.map((apply) => ({ value: undefined, apply })),
    );
  const decision = (
    operation: string,
    intent: ApplyIntent,
    operationId?: string,
  ): InboxMutation<InboxDecisionResult> =>
    apply(operation, intent, operationId).pipe(
      Effect.map((apply) => ({
        value: inboxDecisionFromCore(apply.outcome),
        apply,
      })),
    );

  const summary = Effect.fn("InboxApplication.summary")(function* (input: InboxSummaryInput) {
    const parsed = yield* parse("summary", () => InboxSummaryInputSchema.parse(input));
    const snapshot = yield* read("summary", {
      kind: "inbox_summary",
      scope: inboxScopeToCore(parsed.scope),
    });
    return yield* parse("summary", () =>
      inboxSummaryFromCore(expectVariant(snapshot, "inbox_summary").summary, snapshot.store_epoch),
    );
  });

  const ensureNotes = Effect.fn("InboxApplication.ensureNotes")(function* (
    input: InboxEnsureNotesInput,
  ) {
    const parsed = yield* parse("ensure-notes", () => InboxSummaryInputSchema.parse(input));
    const applied = yield* apply("ensure-notes", {
      kind: "ensure_inbox_notes",
      scope: inboxScopeToCore(parsed.scope),
    });
    const value = yield* parse("ensure-notes", () =>
      inboxNotesFromCore(applied.outcome.inbox_notes),
    );
    return { value, apply: applied };
  });

  const counts = read("counts", { kind: "inbox_counts" }).pipe(
    Effect.flatMap((snapshot) =>
      parse("counts", () => inboxCountsFromCore(expectVariant(snapshot, "inbox_counts").counts)),
    ),
  );

  const activity = Effect.fn("InboxApplication.activity")(function* (input: ActivityWindowInput) {
    const parsed = yield* parse("activity", () => ActivityWindowInputSchema.parse(input));
    const snapshot = yield* read("activity", {
      kind: "activity_window",
      scope: inboxScopeToCore(parsed.scope),
      filter: parsed.filter,
      window: { after: parsed.after ?? null, first: parsed.first ?? 50 },
    });
    return yield* parse("activity", () =>
      activityWindowFromCore(expectVariant(snapshot, "activity_window").rows, snapshot.store_epoch),
    );
  });
  const retryProblem = Effect.fn("InboxApplication.retryProblem")(function* (
    input: RetryProblemInput,
  ) {
    const parsed = yield* parse("retry-problem", () => RetryProblemInputSchema.parse(input));
    return yield* mutate(
      "retry-problem",
      { kind: "source", command: { kind: "retry_problem", problem_id: parsed.problemId } },
      parsed.operationId,
    );
  });
  const window = Effect.fn("InboxApplication.window")(function* (input: InboxWindowInput) {
    const parsed = yield* parse("window", () => InboxWindowInputSchema.parse(input));
    const snapshot = yield* read("window", {
      kind: "inbox_window",
      scope: inboxScopeToCore(parsed.scope),
      filter: parsed.filter,
      window: { after: parsed.after ?? null, first: parsed.first ?? 50 },
    });
    return yield* parse("window", () => {
      const items = expectVariant(snapshot, "inbox_window").items;
      return {
        items: items.items.map(inboxItemFromCore),
        nextCursor: items.next_cursor ?? null,
        projectionRevision: items.authority.projection_revision,
        storeEpoch: snapshot.store_epoch,
      } satisfies InboxWindow;
    });
  });

  const sessionFollowUps = Effect.fn("InboxApplication.sessionFollowUps")(function* (
    input: SessionFollowUpsInput,
  ) {
    const parsed = yield* parse("session-follow-ups", () =>
      SessionFollowUpsInputSchema.parse(input),
    );
    const snapshot = yield* read("session-follow-ups", {
      kind: "session_follow_ups",
      session_id: parsed.sessionId,
    });
    return yield* parse("session-follow-ups", () =>
      sessionFollowUpsFromCore(
        expectVariant(snapshot, "session_follow_ups").items,
        snapshot.store_epoch,
      ),
    );
  });

  const message = Effect.fn("InboxApplication.message")(function* (pageId: string) {
    const snapshot = yield* read("message", { kind: "inbox_message", page_id: pageId });
    return yield* parse("message", () => ({
      item: inboxItemFromCore(expectVariant(snapshot, "inbox_message").item),
      storeEpoch: snapshot.store_epoch,
    }));
  });

  const chatTargets = Effect.fn("InboxApplication.chatTargets")(function* (
    input: InboxChatTargetsInput,
  ) {
    const parsed = yield* parse("chat-targets", () => InboxChatTargetsInputSchema.parse(input));
    const snapshot = yield* read("chat-targets", {
      kind: "inbox_chat_targets",
      scope: inboxScopeToCore(parsed.scope),
      query: parsed.query,
      window: { after: parsed.after ?? null, first: parsed.first ?? 50 },
    });
    return yield* parse("chat-targets", () => {
      const window = expectVariant(snapshot, "inbox_chat_targets").window;
      return { items: window.items.map(inboxChatFromCore), nextCursor: window.next_cursor ?? null };
    });
  });

  const entry = (pageId: string) =>
    read("entry", { kind: "inbox_entry", page_id: pageId }).pipe(
      Effect.map((snapshot) => {
        const item = expectVariant(snapshot, "inbox_entry").item;
        return item ? inboxItemFromCore(item) : null;
      }),
    );

  const resolveReply = Effect.fn("InboxApplication.resolveReply")(function* (
    pageId: string,
    body: string,
    automatic = false,
  ) {
    // A due reply may be for a Member other than the Host's local reader.
    const row = yield* entry(pageId).pipe(
      Effect.catchIf(
        (error) => automatic && coreRefusal(error.cause)?.code === "unauthorized",
        () => Effect.succeed(null),
      ),
    );
    const view = row?.rowKind === "turn" ? row.turn : null;
    const pageTurn =
      automatic && !view
        ? expectVariant(
            yield* read("reply-turn", { kind: "page_turn", page_id: pageId }),
            "page_turn",
          )
        : null;
    const sessionId = view?.active_chat?.session_id ?? pageTurn?.active_chat?.session_id;
    if (!sessionId) return { chat: null, dispatch: null };
    const session = yield* read("reply-session", { kind: "session", session_id: sessionId }).pipe(
      Effect.map((snapshot) => expectVariant(snapshot, "session").session),
      Effect.catchIf(isNotFound, () => Effect.succeed(null)),
    );
    if (!session || session.archived) return { chat: null, dispatch: null };
    const chat = { sessionId, title: session.display_title || "chat" };
    if (yield* HostInvocation) {
      const reason = nativeInboxReplyUnavailableReason(session);
      if (reason) return { chat, dispatch: null, reason };
    }
    if (!session.execution_ref && session.thread_id) {
      const thread = yield* read("reply-thread", {
        kind: "thread",
        thread_id: session.thread_id,
      }).pipe(
        Effect.map((snapshot) => expectVariant(snapshot, "thread").thread),
        Effect.catchIf(isNotFound, () => Effect.succeed(null)),
      );
      const waiting = thread?.status.active_flags.some(
        (flag) => flag === "waitingOnApproval" || flag === "waitingOnUserInput",
      );
      return {
        chat,
        dispatch: thread && !thread.archived && !waiting ? { type: "send" as const } : null,
      };
    }
    const scopeRunId = view?.scoped_run_id ?? undefined;
    const control = yield* runtime
      .control({ sessionId, requireActive: true, runId: scopeRunId })
      .pipe(Effect.result);
    if (control._tag === "Failure") return { chat, dispatch: null };
    const metadata = yield* runtime
      .observeSessionMetadata({ sessionId, scopeRunId })
      .pipe(Effect.orElseSucceed(() => null));
    const dispatch: ReplyDispatch | null = metadata
      ? decideInboxReply(
          (view?.turn.reason ?? pageTurn?.turn?.reason) === "question" ? "attention" : "result",
          body,
          control.success,
          metadata.details,
        )
      : null;
    return { chat, dispatch };
  });
  const replyDestination = (pageId: string, body: string) =>
    Effect.gen(function* () {
      const row = yield* entry(pageId);
      const { chat, dispatch, reason } = yield* resolveReply(pageId, body);
      if (reason) return { kind: "unavailable" as const, chat, reason };
      if (row?.rowKind === "turn" && !dispatch) return { kind: "unavailable" as const, chat };
      return inboxReplyDestination(chat, dispatch);
    });

  const resolveNewChatSelection = (
    inbox: InboxSettings,
    operation: string,
    choices: {
      readonly agent?: InboxAgentChoice | null;
      readonly assigned?: AgentSelection | null;
      readonly worktree?: boolean | null;
    },
  ) => {
    const model =
      !choices.agent && choices.assigned
        ? resolveAssignedInboxModel(runtime, choices.assigned)
        : resolveInboxModel(runtime, choices.agent ?? inbox.chatAgent);
    return model.pipe(
      Effect.map((modelSelection) => ({
        modelSelection,
        interactionMode: "default" as const,
        worktree: choices.worktree ?? inbox.newChatsUseWorktrees,
      })),
      Effect.mapError(fail(operation)),
    );
  };

  const captureStart = Effect.fn("InboxApplication.captureStart")(function* (
    request: InboxSendInput["start"],
    agent: AgentSelection | undefined,
  ) {
    if (!request) return undefined;
    const current = yield* settings.snapshot().pipe(Effect.result);
    const inbox = current._tag === "Success" ? current.success.inbox : null;
    const suggestionsOff = inbox?.suggestions === "off";
    const selection =
      inbox && (request.kind === "new_chat" || suggestionsOff)
        ? yield* resolveNewChatSelection(inbox, "send", { assigned: agent ?? null }).pipe(
            Effect.result,
          )
        : null;
    // Core saves a failed start with the message and replays the original outcome on retry.
    const executionSelection = inboxExecutionSelectionToCore(
      selection?._tag === "Success" ? selection.success : null,
    );
    const preparationError = inbox
      ? selection?._tag === "Failure"
        ? selection.failure.message.slice(0, 2000)
        : undefined
      : "The Inbox settings could not be read. Review them before starting a chat.";
    const prepared = {
      execution_selection: executionSelection,
      ...(preparationError ? { preparation_error: preparationError } : {}),
    };
    return request.kind === "new_chat"
      ? { kind: "new_chat" as const, ...prepared }
      : { kind: "routed" as const, suggestions_off: suggestionsOff, ...prepared };
  });

  const send = Effect.fn("InboxApplication.send")(function* (input: InboxSendInput) {
    const parsed = yield* parse("send", () => InboxSendInputSchema.parse(input));
    if (parsed.turnEpisode) {
      if (!parsed.replyToPageId)
        return yield* new InboxApplicationError({
          operation: "send",
          cause: null,
          message: "This reply cannot be delivered. Open the active chat to continue.",
        });
      const decided = yield* decideTurn({
        operationId: parsed.operationId,
        pageId: parsed.replyToPageId,
        episode: parsed.turnEpisode,
        adviceId: null,
        decision: { type: "reply", body: parsed.body },
      });
      return { value: { pageId: parsed.pageId, state: "saved" as const }, apply: decided.apply };
    }
    if (parsed.replyToPageId) {
      const target = yield* entry(parsed.replyToPageId);
      if (target?.rowKind === "turn")
        return yield* new InboxApplicationError({
          operation: "send",
          cause: null,
          message: "The Turn changed; refresh the Inbox before replying.",
        });
    }
    const replyTarget = parsed.replyToPageId ? yield* entry(parsed.replyToPageId) : null;
    const start = yield* captureStart(parsed.start, parsed.agent);
    const applied = yield* apply(
      "send",
      {
        kind: "send_inbox_message",
        ...(parsed.requireConfirmation ? { require_confirmation: true } : {}),
        ...(parsed.suggestOnRequest ? { suggest_on_request: true } : {}),
        ...(start ? { start } : {}),
        ...(parsed.agent ? { agent: parsed.agent } : {}),
        page_id: parsed.pageId,
        document_id: parsed.documentId,
        body: parsed.body,
        reply_to_page_id: parsed.replyToPageId ?? null,
        ...(parsed.title === undefined ? {} : { title: parsed.title }),
        project_id:
          replyTarget?.scope.kind === "project"
            ? replyTarget.scope.projectId
            : parsed.scope.kind === "project"
              ? parsed.scope.projectId
              : null,
        expected_store_epoch: parsed.storeEpoch,
      },
      parsed.operationId,
    );
    // The operation receipt survives deletion. Only a current Page read can confirm visibility.
    const visibilityFailure = (cause: unknown) =>
      new InboxApplicationError({
        operation: "send",
        message: "The capture may already be saved. Retry to check it.",
        cause,
        mayHaveCommitted: true,
      });
    const visible = yield* core.library
      .read({ kind: "page_detail", page_id: parsed.pageId }, undefined, null)
      .pipe(
        Effect.flatMap((snapshot) =>
          snapshot.value.kind === "page_detail"
            ? Effect.succeed(snapshot)
            : Effect.fail(new Error("Core did not confirm the captured Page")),
        ),
        Effect.catchIf(isNotFound, () => Effect.succeed(null)),
        Effect.mapError(visibilityFailure),
      );
    if (visible && visible.store_epoch !== parsed.storeEpoch)
      return yield* visibilityFailure(
        new Error("The Store changed; check this capture before trying again"),
      );
    return {
      value: { pageId: parsed.pageId, state: visible ? ("saved" as const) : ("deleted" as const) },
      apply: applied,
    };
  });

  const edit = Effect.fn("InboxApplication.edit")(function* (
    input: InboxEditInput,
    operationId?: string,
  ) {
    const parsed = yield* parse("edit", () => InboxEditInputSchema.parse(input));
    return yield* mutate(
      "edit",
      {
        kind: "edit_inbox_message",
        page_id: parsed.pageId,
        basis: inboxPageBasisToCore(parsed.basis),
        original_body: parsed.originalBody,
        body: parsed.body,
      },
      operationId,
    );
  });

  const skillInventory = yield* makeInboxSkills;
  const skillAvailability = Effect.fn("InboxApplication.skillAvailability")(function* (
    supplied: InboxSkillAvailabilityInput,
  ) {
    const input = yield* parse("skill-availability", () =>
      InboxSkillAvailabilityInputSchema.parse(supplied),
    );
    const { item } = yield* message(input.pageId);
    const proposal = item.proposal;
    const skills =
      proposal?.proposalId === input.proposalId && proposal.revision === input.expectedRevision
        ? inboxActionSkills(proposal.action)
        : [];
    if (!skills.length) return [];
    let instanceId = input.target.type === "new_chat" ? input.target.instanceId : null;
    if (input.target.type === "new_chat" && instanceId === null) {
      const current = (yield* settings.snapshot().pipe(Effect.mapError(fail("skill-availability"))))
        .inbox;
      const selection = yield* resolveNewChatSelection(current, "skill-availability", {
        assigned: proposal?.assignedAgent ?? null,
      }).pipe(Effect.catch(() => Effect.succeed(null)));
      instanceId = selection?.modelSelection.instanceId ?? null;
    }
    const resolved = yield* skillInventory.resolve(
      input.target,
      instanceId ?? undefined,
      skills.map(({ name }) => name),
    );
    return skills.map(({ name }) => ({
      name,
      available: resolved.some((skill) => skill.name === name),
    }));
  });

  const prepareConfirmation = Effect.fn("InboxApplication.prepareConfirmation")(function* (
    input: InboxConfirmationDraft,
    identity?: { readonly operationId: string; readonly sessionId: string },
  ): Effect.fn.Return<InboxPreparedConfirmation, InboxApplicationError> {
    const draft = yield* parse("prepare-confirmation", () =>
      InboxConfirmationDraftSchema.parse(input),
    );
    const context = yield* dispatchContext(draft.basis.map((basis) => basis.pageId));
    const proposal =
      draft.kind === "proposal"
        ? context.open_proposals.find((proposal) => proposal.proposal_id === draft.proposalId)
        : undefined;
    const storedAction = proposal ? inboxDispatchActionFromCore(proposal.action) : null;
    let action = draft.action ?? storedAction;
    if (!action)
      return yield* fail("prepare-confirmation")(
        new Error("Review this suggestion before deciding"),
      );
    if (action.type === "execute_decision" && action.agent)
      yield* resolveInboxModel(runtime, action.agent).pipe(
        Effect.mapError(fail("prepare-confirmation")),
      );
    if (action.type === "plan") {
      for (const step of action.steps) {
        if (!step.agent) continue;
        yield* resolveInboxModel(runtime, inboxAgentChoiceOf(step.agent)).pipe(
          Effect.mapError(fail("prepare-confirmation")),
        );
      }
    }
    const needsDefault = action.type === "plan" && action.steps.some((step) => step.agent === null);
    // The same selection fills any unassigned steps in the plan and a new chat.
    const inbox = (yield* settings.snapshot().pipe(Effect.mapError(fail("prepare-confirmation"))))
      .inbox;
    const executionSelection =
      action.type === "new_chat" || needsDefault
        ? yield* resolveNewChatSelection(inbox, "prepare-confirmation", {
            agent: action.type === "new_chat" ? action.agent : null,
            assigned: inboxAssignedAgentFromCore(context.entries),
            worktree: action.type === "new_chat" ? (action.worktree ?? null) : null,
          })
        : null;
    const proposedSkills = inboxActionSkills(storedAction);
    const droppedNames = new Set(draft.kind === "proposal" ? (draft.droppedSkillNames ?? []) : []);
    const proposedNames = new Set(proposedSkills.map(({ name }) => name));
    if (
      [...droppedNames].some((name) => !proposedNames.has(name)) ||
      inboxActionSkills(action).some(({ name }) => !proposedNames.has(name))
    )
      return yield* fail("prepare-confirmation")(
        new Error("A skill was not part of this suggestion"),
      );
    if (
      action.type === "new_chat" ||
      action.type === "send_to_chat" ||
      action.type === "fork_chat"
    ) {
      const required = new Set(inboxSkillTokens(action.prompt, "$"));
      action = {
        ...action,
        skills: proposedSkills.filter(({ name }) => !droppedNames.has(name) && !required.has(name)),
      };
    }
    const skillInvocations = yield* skillInventory.resolve(
      action,
      executionSelection?.modelSelection.instanceId,
      inboxActionSkills(action).map(({ name }) => name),
    );
    const prepared = {
      ...draft,
      ...(draft.kind === "proposal" && skillInvocations.length ? { skillInvocations } : {}),
      action,
      executionSelection,
      operationId: identity?.operationId ?? createOperationId("inbox.confirm"),
      sessionId: identity?.sessionId ?? createUuidV7(),
    };
    return draft.kind === "proposal"
      ? {
          ...prepared,
          kind: "proposal",
          proposalId: draft.proposalId,
          expectedRevision: draft.expectedRevision,
        }
      : { ...prepared, kind: "direct", pageIds: draft.pageIds, proposalId: createUuidV7() };
  });

  const confirm = Effect.fn("InboxApplication.confirm")(function* (
    input: InboxConfirmInput,
    confirmedBy: "user" | "nodex" = "user",
  ) {
    const parsed = yield* parse("confirm", () => InboxConfirmInputSchema.parse(input));
    // Core replays committed confirmations before checking whether the Page still waits.
    const action = parsed.action;
    if (action?.type === "execute_decision" && action.agent)
      yield* resolveInboxModel(runtime, action.agent).pipe(Effect.mapError(fail("confirm")));
    return yield* decision(
      "confirm",
      {
        kind: "confirm_inbox_dispatch",
        skill_invocations: [...(parsed.skillInvocations ?? [])],
        confirmed_by: confirmedBy,
        expected_store_epoch: parsed.storeEpoch,
        proposal_id: parsed.proposalId,
        expected_revision: parsed.expectedRevision,
        basis: parsed.basis.map(inboxPageBasisToCore),
        execution_selection: inboxExecutionSelectionToCore(parsed.executionSelection),
        action: parsed.action ? inboxDispatchActionToCore(parsed.action) : null,
        session_id: parsed.sessionId,
      },
      parsed.operationId,
    );
  });

  const dispatch = Effect.fn("InboxApplication.dispatch")(function* (input: InboxDispatchInput) {
    const parsed = yield* parse("dispatch", () => InboxDispatchInputSchema.parse(input));
    if (parsed.action.type === "execute_decision" && parsed.action.agent)
      yield* resolveInboxModel(runtime, parsed.action.agent).pipe(
        Effect.mapError(fail("dispatch")),
      );
    return yield* decision(
      "dispatch",
      {
        kind: "dispatch_inbox_entries",
        expected_store_epoch: parsed.storeEpoch,
        proposal_id: parsed.proposalId,
        page_ids: [...parsed.pageIds],
        basis: parsed.basis.map(inboxPageBasisToCore),
        execution_selection: inboxExecutionSelectionToCore(parsed.executionSelection),
        action: inboxDispatchActionToCore(parsed.action),
        session_id: parsed.sessionId,
      },
      parsed.operationId,
    );
  });
  const undo = Effect.fn("InboxApplication.undo")(function* (input: InboxUndoInput) {
    const parsed = yield* parse("undo", () => InboxUndoInputSchema.parse(input));
    return yield* mutate(
      "undo",
      { kind: "undo_inbox_decision", undo_token: parsed.undoToken },
      parsed.operationId,
    );
  });

  const keep = Effect.fn("InboxApplication.keep")(function* (
    input: InboxPageIdsInput,
    operationId?: string,
  ) {
    const parsed = yield* parse("keep", () => InboxPageIdsInputSchema.parse(input));
    return yield* decision(
      "keep",
      { kind: "keep_inbox_entries", page_ids: [...parsed.pageIds] },
      operationId,
    );
  });

  const wake = Effect.fn("InboxApplication.wake")(function* (
    input: InboxPageIdsInput,
    operationId?: string,
  ) {
    const parsed = yield* parse("wake", () => InboxPageIdsInputSchema.parse(input));
    return yield* mutate(
      "wake",
      { kind: "wake_inbox_entries", page_ids: [...parsed.pageIds] },
      operationId,
    );
  });

  const setSnooze = Effect.fn("InboxApplication.setSnooze")(function* (
    input: InboxSetSnoozeInput,
    operationId?: string,
  ) {
    const parsed = yield* parse("snooze", () => InboxSetSnoozeInputSchema.parse(input));
    return yield* mutate(
      "snooze",
      { kind: "set_inbox_snooze", page_ids: [...parsed.pageIds], until: parsed.until },
      operationId,
    );
  });

  const snoozeRow = Effect.fn("InboxApplication.snoozeRow")(
    ({ pageId, episode, until }: InboxRowSnooze, operationId?: string) =>
      mutate("snooze", { kind: "snooze_inbox_row", page_id: pageId, episode, until }, operationId),
  );

  const markDone = Effect.fn("InboxApplication.markDone")(function* (
    input: InboxPageIdsInput,
    operationId?: string,
  ) {
    const { pageIds } = yield* parse("mark-done", () => InboxPageIdsInputSchema.parse(input));
    return yield* decision(
      "mark-done",
      { kind: "mark_inbox_messages_done", page_ids: pageIds },
      operationId,
    );
  });

  const returnMessages = Effect.fn("InboxApplication.returnMessages")(function* (
    input: InboxPageIdsInput,
    operationId?: string,
  ) {
    const { pageIds } = yield* parse("return", () => InboxPageIdsInputSchema.parse(input));
    return yield* mutate(
      "return",
      { kind: "return_inbox_messages", page_ids: pageIds },
      operationId,
    );
  });

  const setKind = Effect.fn("InboxApplication.setKind")(function* (input: InboxSetKindInput) {
    const parsed = yield* parse("set-kind", () => InboxSetKindInputSchema.parse(input));
    return yield* mutate("set-kind", {
      kind: "set_inbox_entry_kind",
      page_id: parsed.pageId,
      entry_kind: parsed.kind,
    });
  });

  const setImportant = Effect.fn("InboxApplication.setImportant")(function* (
    input: InboxSetImportantInput,
    operationId?: string,
  ) {
    const parsed = yield* parse("set-important", () => InboxSetImportantInputSchema.parse(input));
    return yield* mutate(
      "set-important",
      {
        kind: "set_inbox_entry_important",
        page_id: parsed.pageId,
        important: parsed.important,
      },
      operationId,
    );
  });

  const arrangeFollowUps = Effect.fn("InboxApplication.arrangeFollowUps")(function* (
    input: InboxArrangeFollowUpsInput,
    operationId?: string,
  ) {
    const parsed = yield* parse("arrange-follow-ups", () =>
      InboxArrangeFollowUpsInputSchema.parse(input),
    );
    return yield* mutate("arrange-follow-ups", inboxArrangeFollowUpsToCore(parsed), operationId);
  });

  const renameBatch = Effect.fn("InboxApplication.renameBatch")(function* (
    input: InboxRenameBatchInput,
  ) {
    const parsed = yield* parse("rename-batch", () => InboxRenameBatchInputSchema.parse(input));
    return yield* mutate("rename-batch", {
      kind: "rename_inbox_batch",
      batch_id: parsed.batchId,
      name: parsed.name,
    });
  });

  const requireSuggestions = Effect.fn("InboxApplication.requireSuggestions")(function* (
    operation: string,
  ) {
    const snapshot = yield* settings.snapshot().pipe(Effect.mapError(fail(operation)));
    if (snapshot.inbox.suggestions === "off")
      return yield* fail(operation)(new Error("Inbox suggestions are off"));
  });

  const requestTidy = Effect.fn("InboxApplication.requestTidy")(function* (input: InboxTidyInput) {
    yield* requireSuggestions("request-tidy");
    const { requestId, scope, pageIds, instruction } = yield* parse("request-tidy", () =>
      InboxTidyInputSchema.parse(input),
    );
    // Core publishes the Inbox invalidation that wakes the dispatcher after the commit.
    const applied = yield* apply(
      "request-tidy",
      {
        kind: "request_inbox_tidy",
        request_id: requestId,
        scope: inboxScopeToCore(scope),
        page_ids: pageIds,
        instruction: instruction || null,
      },
      `inbox.tidy:${requestId}`,
    );
    const tidy = applied.outcome.inbox_tidy;
    if (!tidy) return yield* fail("request-tidy")(new Error("Core did not return the tidy result"));
    return { value: { requestIds: tidy.request_ids, pageIds: tidy.page_ids }, apply: applied };
  });

  const decideTurn = Effect.fn("InboxApplication.decideTurn")(function* (
    input: InboxDecideTurnInput,
    confirmedBy: "user" | "nodex" = "user",
  ) {
    const { pageId, episode, operationId, adviceId, decision } = yield* parse("decide-turn", () =>
      InboxDecideTurnInputSchema.parse(input),
    );
    if (decision.type === "reply") {
      const reply = yield* resolveReply(pageId, decision.body, confirmedBy === "nodex");
      if (reply.reason) return yield* fail("decide-turn")(new Error(reply.reason));
      const applied = yield* apply(
        "turn-reply",
        {
          kind: "reply_to_page_turn",
          page_id: pageId,
          episode,
          advice_id: adviceId,
          ...(confirmedBy === "nodex" ? { confirmed_by: confirmedBy } : {}),
          body: decision.body,
          dispatch: reply.dispatch,
        },
        operationId,
      );
      return {
        value: { sessionId: applied.outcome.affected_session_ids[0] ?? null },
        apply: applied,
      };
    }
    if (decision.type === "accept") {
      const accepted = yield* work
        .acceptWork({ pageId, operationId, turnEpisode: episode, adviceId })
        .pipe(Effect.mapError(fail("decide-turn")));
      return { value: { sessionId: null }, apply: accepted.apply };
    }
    if (decision.type === "settle") {
      const settled = yield* apply(
        "turn-settle",
        { kind: "settle_inbox_turn", page_id: pageId, episode, advice_id: adviceId },
        operationId,
      );
      return { value: { sessionId: null }, apply: settled };
    }

    // Start and Snooze record no advice of their own, so the advice they confirm is checked
    // here; each command still fences the episode itself.
    if (adviceId) {
      const row = yield* entry(pageId);
      if (
        row?.rowKind !== "turn" ||
        row.turn?.turn.episode !== episode ||
        row.turn.advice?.advice_id !== adviceId ||
        row.turn.advice.action?.type !== decision.type
      )
        return yield* fail("decide-turn")(new Error("This Turn changed. Refresh the Inbox."));
    }
    if (decision.type === "start") {
      const started = yield* work
        .startWork({ pageId, operationId, turnEpisode: episode })
        .pipe(Effect.mapError(fail("decide-turn")));
      return { value: { sessionId: started.value.sessionId }, apply: started.apply };
    }
    const snoozed = yield* snoozeRow({ pageId, episode, until: decision.until }, operationId);
    return { value: { sessionId: null }, apply: snoozed.apply };
  });

  const requestSuggestion = Effect.fn("InboxApplication.requestSuggestion")(function* (
    input: InboxSuggestionRequestInput,
  ) {
    yield* requireSuggestions("request-suggestion");
    const parsed = yield* parse("request-suggestion", () =>
      InboxSuggestionRequestInputSchema.parse(input),
    );
    return yield* mutate(
      "request-suggestion",
      {
        kind: "request_inbox_suggestion",
        request_id: parsed.requestId,
        mode: parsed.mode,
        page_ids: [...parsed.pageIds],
        basis: parsed.basis.map(inboxPageBasisToCore),
        proposal_id: parsed.proposalId ?? null,
        expected_revision: parsed.expectedRevision ?? null,
        correction: parsed.correction ?? null,
      },
      `inbox.request:${parsed.requestId}`,
    );
  });
  const stopSuggestion = Effect.fn("InboxApplication.stopSuggestion")(function* (
    input: InboxSuggestionStopInput,
  ) {
    const parsed = yield* parse("stop-suggestion", () =>
      InboxSuggestionStopInputSchema.parse(input),
    );
    return yield* mutate("stop-suggestion", inboxStopSuggestionToCore(parsed));
  });
  const suggestionLifetimes = (requestIds: readonly string[]) =>
    read("pending-suggestion-request-ids", {
      kind: "inbox_pending_suggestion_request_ids",
      request_ids: requestIds,
    }).pipe(
      Effect.flatMap((snapshot) =>
        parse("pending-suggestion-request-ids", () =>
          expectVariant(snapshot, "inbox_pending_suggestion_request_ids"),
        ),
      ),
    );
  const pendingSuggestionRequestIds = (requestIds: readonly string[]) =>
    suggestionLifetimes(requestIds).pipe(Effect.map((result) => result.request_ids));
  const prepareSuggestions = (limit: number, automatic: boolean) =>
    apply("prepare-suggestions", {
      kind: "prepare_inbox_suggestions",
      automatic,
      request_id: createUuidV7(),
      limit,
    }).pipe(Effect.asVoid);
  const suggestionRequests = (limit: number) =>
    read("suggestion-requests", { kind: "inbox_suggestion_requests", limit }).pipe(
      Effect.flatMap((snapshot) =>
        parse(
          "suggestion-requests",
          () => expectVariant(snapshot, "inbox_suggestion_requests").requests,
        ),
      ),
    );
  const suggestionRequest = (requestId: string) =>
    read("suggestion-request", { kind: "inbox_suggestion_request", request_id: requestId }).pipe(
      Effect.map((snapshot) => expectVariant(snapshot, "inbox_suggestion_request").request ?? null),
    );
  const beginRouting = (
    request: CoreInboxSuggestionRequest,
    decisionSessionId: string,
    skillOffers: readonly InboxSkillOffer[] = [],
  ) =>
    apply(
      "begin-routing",
      {
        kind: "begin_inbox_routing",
        skill_offers: [...skillOffers],
        request_id: request.request_id,
        generation: request.generation,
        decision_session_id: decisionSessionId,
      },
      `inbox.routing:${request.request_id}:${request.generation}`,
    ).pipe(Effect.asVoid);
  const startRoutingRun = Effect.fn("InboxApplication.startRoutingRun")(function* (
    request: CoreInboxSuggestionRequest,
    startedAt: number,
  ) {
    yield* apply("start-routing-run", {
      kind: "start_inbox_routing_run",
      request_id: request.request_id,
      generation: request.generation,
      decision_session_id: request.delivery!.decision_session_id,
      run_started_at_ms: startedAt,
    });
    const current = yield* suggestionRequest(request.request_id);
    return current?.delivery?.run_started_at_ms ?? startedAt;
  });
  // Routing workers and tool submissions share this observation boundary. A callback can
  // arrive before the worker's next poll; both must fence it against the same retained start.
  const routingStatus = Effect.fn("InboxApplication.routingStatus")(function* (
    request: CoreInboxSuggestionRequest,
  ): Effect.fn.Return<InboxRoutingStatus, InboxApplicationError> {
    let delivery = request.delivery;
    if (!delivery)
      return yield* fail("routing-status")(
        new Error("This routing request has not been delivered"),
      );
    const outcome = yield* runtime
      .runOutcome({
        sessionId: delivery.decision_session_id,
        messageId: inboxRoutingIdentity(request).messageId,
        carryingRun: true,
      })
      .pipe(Effect.timeout("5 seconds"), Effect.result);
    const run = outcome._tag === "Success" ? outcome.success : null;
    if (delivery.run_started_at_ms == null && run?.startedAt) {
      const startedAt = Date.parse(run.startedAt);
      if (Number.isFinite(startedAt)) {
        const persisted = yield* startRoutingRun(request, startedAt);
        delivery = { ...delivery, run_started_at_ms: persisted };
      }
    }
    const status = {
      deadline: inboxRoutingDeadline(delivery),
      failureMessage: null as string | null,
      needsFollowup: false,
    };
    if (run?.status === "failed")
      return { ...status, failureMessage: run.failureMessage ?? "The suggestion failed" };
    if (run?.status === "cancelled")
      return { ...status, failureMessage: "Nodex stopped before answering this routing request" };
    if (run?.status !== "completed") return status;
    const followup = yield* runtime
      .runOutcome({
        sessionId: delivery.decision_session_id,
        messageId: inboxRoutingIdentity(request, true).messageId,
        carryingRun: true,
      })
      .pipe(Effect.timeout("5 seconds"), Effect.result);
    const next = followup._tag === "Success" ? followup.success : null;
    if (next?.status === "failed")
      return { ...status, failureMessage: next.failureMessage ?? "The suggestion failed" };
    if (next?.status === "completed" || next?.status === "cancelled")
      return {
        ...status,
        failureMessage:
          "Nodex ended its follow-up without answering this routing request. Retry to ask again.",
      };
    return { ...status, needsFollowup: true };
  });
  const recordRoutingRefusal = (request: CoreInboxSuggestionRequest, reason: string) =>
    mutate("routing-refusal", {
      kind: "record_inbox_routing_refusal",
      request_id: request.request_id,
      generation: request.generation,
      decision_session_id: request.delivery!.decision_session_id,
      reason: reason.slice(0, 2048),
    }).pipe(Effect.asVoid);

  const writeSettlement = (input: InboxSuggestionSettlement, operationId?: string) =>
    apply("settle-suggestion", { kind: "settle_inbox_suggestion", ...input }, operationId).pipe(
      Effect.asVoid,
    );
  const settlementRefusalReason = (failure: InboxApplicationError) => {
    const refusal = coreRefusal(failure.cause);
    switch (refusal?.code) {
      case "invalid_input":
        return "The Agent returned a suggestion Nodex couldn’t save. Try again.";
      case "not_found":
        return "The message or suggestion destination is no longer available.";
      case "conflict":
      case "revision_conflict":
        return "The message or suggestion destination changed. Suggest again.";
      default:
        return null;
    }
  };
  const settleSuggestion = Effect.fn("InboxApplication.settleSuggestion")(function* (
    input: InboxSuggestionSettlement,
    operationId?: string,
  ) {
    // A tool submission can correct invalid advice within the same routing deadline.
    if (operationId !== undefined) return yield* writeSettlement(input, operationId);
    const result = yield* writeSettlement(input).pipe(Effect.result);
    if (result._tag === "Success") return;
    const reason = settlementRefusalReason(result.failure);
    if (!reason) return yield* result.failure;

    // A lost target can reject advice even when its request is still current.
    const ids = [input.request_id];
    if (!(yield* pendingSuggestionRequestIds(ids)).length) return;
    if (input.error !== null) return yield* result.failure;
    yield* writeSettlement({
      request_id: input.request_id,
      generation: input.generation,
      titles: [],
      suggestions: [],
      produced_by: null,
      error: reason,
      automatic_dispatch: false,
    }).pipe(
      Effect.catch((failure) => {
        if (!settlementRefusalReason(failure)) return Effect.fail(failure);
        // Stop or replacement can win between the pending check and this write.
        return pendingSuggestionRequestIds(ids).pipe(
          Effect.flatMap((pending) => (pending.length ? Effect.fail(failure) : Effect.void)),
        );
      }),
    );
  });

  const hasUsageToSpare = Effect.fn("InboxApplication.hasUsageToSpare")(function* (
    prepared: InboxPreparedConfirmation,
  ) {
    const { action } = prepared;
    const instanceId =
      action?.type === "send_to_chat"
        ? yield* runtime.inboxOriginChat(action.sessionId).pipe(
            Effect.timeout("3 seconds"),
            Effect.map((chat) => chat?.instance_id ?? null),
            Effect.orElseSucceed(() => null),
          )
        : (prepared.executionSelection?.modelSelection.instanceId ?? null);
    const providers = yield* runtime.catalog().pipe(
      Effect.timeout("5 seconds"),
      Effect.orElseSucceed(() => []),
    );
    return inboxHasUsageToSpare(
      providers.find((provider) => provider.instanceId === instanceId),
      yield* Clock.currentTimeMillis,
    );
  });

  const autoLane = yield* Semaphore.make(1);
  const autoConfirm = autoLane.withPermits(1)(
    Effect.gen(function* () {
      if (yield* spaceHeld(core).pipe(Effect.mapError(fail("automatic-dispatch")))) return;
      const snapshot = yield* read("automatic-dispatches", {
        kind: "inbox_automatic_dispatches",
        limit: 100,
      });
      const { proposals, turn_advice: turnAdvice } = expectVariant(
        snapshot,
        "inbox_automatic_dispatches",
      );
      for (const proposal of proposals) {
        const action = inboxDispatchActionFromCore(proposal.action);
        if (proposal.outdated) continue;
        const toChat = action.type === "send_to_chat" || action.type === "fork_chat";
        const held = yield* executionHeld({
          pageIds: proposal.basis.map((basis) => basis.page_id),
          sessionId: toChat ? action.sessionId : undefined,
        });
        if (held) continue;
        if (
          action.type === "new_chat" &&
          action.projectId &&
          (yield* scopeHeld(core, { kind: "project", project_id: action.projectId }).pipe(
            Effect.mapError(fail("automatic-dispatch")),
          ))
        )
          continue;
        const at = Date.parse(proposal.created_at);
        const operationId = createStableOperationId("inbox.auto-confirm", at, [
          proposal.proposal_id,
          proposal.revision,
        ]);
        const prepared = yield* prepareConfirmation(
          {
            kind: "proposal",
            storeEpoch: snapshot.store_epoch,
            proposalId: proposal.proposal_id,
            expectedRevision: proposal.revision,
            basis: proposal.basis.map(inboxPageBasisFromCore),
            action:
              toChat || action.type === "new_chat"
                ? { ...action, additions: [], skills: [] }
                : action,
            droppedSkillNames: inboxActionSkills(action).map(({ name }) => name),
          },
          {
            operationId,
            sessionId: deriveSessionDispatchIdentity(operationId, "inbox-auto-session", at),
          },
        ).pipe(Effect.result);
        if (prepared._tag === "Failure") {
          const cause = prepared.failure.cause;
          if (Schema.is(InboxRuntimeError)(cause) && !cause.retryable) {
            const message = cause.message.slice(0, 2000);
            yield* apply("start-preparation-failed", {
              kind: "record_inbox_start_preparation_failure",
              expected_store_epoch: snapshot.store_epoch,
              proposal_id: proposal.proposal_id,
              expected_revision: proposal.revision,
              message,
            }).pipe(
              Effect.catchIf(
                (failure) => {
                  const code = coreRefusal(failure.cause)?.code;
                  return (
                    code === "conflict" ||
                    code === "revision_conflict" ||
                    code === "not_found" ||
                    code === "stale_store_epoch"
                  );
                },
                () => Effect.void,
              ),
            );
          }
          continue;
        }
        if (prepared.success.kind !== "proposal") continue;
        // Nobody waits for a batch Nodex starts by itself, so it only spends usage to spare.
        if (proposal.batch_id && !(yield* hasUsageToSpare(prepared.success))) continue;
        // Core rechecks the current suggestion, Member consent and the exact action atomically.
        const { kind: _kind, ...confirmation } = prepared.success;
        yield* confirm(confirmation, "nodex").pipe(Effect.catch(() => Effect.void));
      }
      for (const { member_id, page_id, advice } of turnAdvice ?? []) {
        if (advice.action?.type !== "reply") continue;
        yield* decideTurn(
          {
            operationId: createStableOperationId(
              "inbox.auto-turn-reply",
              Date.parse(advice.created_at),
              [member_id, page_id, advice.advice_id],
            ),
            pageId: page_id,
            episode: advice.episode,
            adviceId: advice.advice_id,
            decision: advice.action,
          },
          "nodex",
        ).pipe(Effect.catch(() => Effect.void));
      }
    }),
  );

  const retryDispatch = Effect.fn("InboxApplication.retryDispatch")(function* (
    input: InboxProposalInput,
    operationId?: string,
  ) {
    const parsed = yield* parse("retry-dispatch", () => InboxProposalInputSchema.parse(input));
    return yield* mutate(
      "retry-dispatch",
      {
        kind: "retry_inbox_dispatch",
        proposal_id: parsed.proposalId,
      },
      operationId,
    );
  });

  const deleteMessages = Effect.fn("InboxApplication.delete")(function* (
    input: InboxPageIdsInput,
    operationId?: string,
  ) {
    const parsed = yield* parse("delete", () => InboxPageIdsInputSchema.parse(input));
    const result = yield* mutate(
      "delete",
      {
        kind: "delete_inbox_messages",
        page_ids: parsed.pageIds,
      },
      operationId,
    );
    yield* administration.requestErasure;
    return result;
  });

  const pendingSuggestions = (limit: number) =>
    read("pending-suggestions", { kind: "inbox_pending_suggestions", limit }).pipe(
      Effect.flatMap((snapshot) =>
        parse(
          "pending-suggestions",
          () => expectVariant(snapshot, "inbox_pending_suggestions").entries,
        ),
      ),
      Effect.map((entries) => entries.filter((entry) => entry.source.kind !== "automation")),
    );

  const dispatchContext = (pageIds: readonly string[]) =>
    read("dispatch-context", { kind: "inbox_dispatch_context", page_ids: [...pageIds] }).pipe(
      Effect.flatMap((snapshot) =>
        parse("dispatch-context", () => expectVariant(snapshot, "inbox_dispatch_context").context),
      ),
    );

  const nameEntry = Effect.fn("InboxApplication.nameEntry")(function* (input: InboxEntryName) {
    const { basis } = input;
    const snapshot = yield* core.library
      .read(
        { kind: "page_projection_file", page_id: basis.page_id, file_kind: "meta_yaml" },
        undefined,
        null,
      )
      .pipe(Effect.mapError(fail("name")));
    if (snapshot.value.kind !== "page_projection_file") return null;
    const page = snapshot.value.value;
    const titleEtag = page.validators.title_etag;
    if (!titleEtag) return null;
    const current = (yield* dispatchContext([basis.page_id])).entries[0];
    if (!current?.title_provisional || current.basis.content_hash !== basis.content_hash)
      return null;
    // The earlier Document head fences any change before or after the content check.
    yield* core.document
      .apply(
        {
          operationId: createOperationId("inbox.name"),
          clientSessionId: "inbox-naming",
          intent: {
            kind: "apply_semantic_mutation",
            document_id: page.document_id,
            generation: page.document_generation,
            expected_head_seq: page.document_head_seq,
            commands: [
              {
                kind: "set_title",
                inline_markdown: writeInlineMarkdown([
                  { type: "text", text: input.title, styles: {} },
                ]),
                expected_etag: titleEtag,
              },
            ],
          },
        },
        undefined,
        null,
      )
      .pipe(Effect.mapError(fail("name")));
    return basis;
  });

  const recordSuggestionFailure = (pageIds: readonly string[], message: string) =>
    apply("suggestion-failure", {
      kind: "record_inbox_suggestion_failure",
      page_ids: [...pageIds],
      message,
    }).pipe(Effect.asVoid);

  const holdAutomationDecision = Effect.fn("InboxApplication.holdAutomationDecision")(function* (
    claim: DecisionClaim,
  ) {
    const capture = automationDecisionCapture(claim.dispatchId);
    yield* apply("hold-automation-decision", {
      kind: "hold_automation_decision",
      lease_id: claim.leaseId,
      page_id: capture.pageId,
      document_id: capture.documentId,
      title: automationDecisionTitle(
        claim.definition.name,
        claim.scheduledFor,
        undefined,
        claim.scriptRecords[0]?.title,
      ),
    });
  });

  const confirmAutomationDecision = Effect.fn("InboxApplication.confirmAutomationDecision")(
    function* (automationDecision: AutomationHeldDecision) {
      const scope = automationDecision.inboxProjectId
        ? { kind: "project" as const, projectId: automationDecision.inboxProjectId }
        : { kind: "library" as const };
      let after: string | null = null;
      do {
        const snapshot: InboxWindow = yield* window({ scope, filter: "inbox", first: 200, after });
        const item = snapshot.items.find((item) => item.pageId === automationDecision.pageId);
        const proposal = item?.proposal;
        if (
          item &&
          proposal?.origin === "automation" &&
          proposal.action.type === "execute_decision" &&
          proposal.action.decisionId === automationDecision.dispatchId
        ) {
          if (proposal.state === "failed" && item.automationDecision?.status === "failed") {
            return yield* retryDispatch({ proposalId: proposal.proposalId }).pipe(Effect.asVoid);
          }
          if (proposal.state !== "open") break;
          const prepared = yield* prepareConfirmation({
            kind: "proposal",
            storeEpoch: snapshot.storeEpoch,
            proposalId: proposal.proposalId,
            expectedRevision: proposal.revision,
            basis: [item.basis],
          });
          if (prepared.kind === "proposal") {
            const { kind: _kind, ...input } = prepared;
            return yield* confirm(input).pipe(Effect.asVoid);
          }
        }
        after = snapshot.nextCursor;
      } while (after !== null);
      return yield* fail("confirm-automation-decision")(
        new Error("This Automation's waiting run changed. Review it in the Inbox."),
      );
    },
  );

  const outbox = (limit: number) =>
    read("outbox", { kind: "inbox_dispatch_outbox", limit }).pipe(
      Effect.flatMap((snapshot) =>
        parse("outbox", () => expectVariant(snapshot, "inbox_dispatch_outbox").dispatches),
      ),
    );

  const dispatchFence = (work: InboxDispatchFence) => ({
    proposal_id: work.proposal_id,
    expected_revision: work.revision,
    message_id: work.message_id,
  });
  const beginDispatch = (work: InboxDispatchFence) =>
    apply("begin-dispatch", { kind: "begin_inbox_dispatch", ...dispatchFence(work) }).pipe(
      Effect.asVoid,
    );
  const completeDispatch = (
    work: InboxDispatchFence,
    threadId: string | null,
    unavailableSkillNames: readonly string[] = [],
  ) =>
    apply("complete-dispatch", {
      kind: "complete_inbox_dispatch",
      ...dispatchFence(work),
      dispatched_thread_id: threadId,
      unavailable_skill_names: [...unavailableSkillNames],
    }).pipe(Effect.asVoid);
  const failDispatch = (
    work: InboxDispatchFence,
    message: string,
    kind: "rejected" | "unavailable" | "unknown",
  ) =>
    apply("fail-dispatch", {
      kind: "fail_inbox_dispatch",
      ...dispatchFence(work),
      message,
      failure_kind: kind,
    }).pipe(Effect.asVoid);

  return InboxApplication.of({
    activity,
    retryProblem,
    holdAutomationDecision,
    confirmAutomationDecision,
    summary,
    ensureNotes,
    chatTargets,
    counts,
    window,
    sessionFollowUps,
    message,
    send,
    replyDestination,
    edit,
    prepareConfirmation,
    skillAvailability,
    confirm,
    undo,
    dispatch,
    keep,
    setSnooze,
    snoozeRow,
    wake,
    markDone,
    returnMessages,
    setKind,
    setImportant,
    arrangeFollowUps,
    renameBatch,
    requestSuggestion,
    requestTidy,
    decideTurn,
    stopSuggestion,
    pendingSuggestionRequestIds,
    prepareSuggestions,
    suggestionRequests,
    entry,
    settleSuggestion,
    suggestionRequest,
    beginRouting,
    routingStatus,
    recordRoutingRefusal,
    executionHeld,
    autoConfirm,
    retryDispatch,
    delete: deleteMessages,
    pendingSuggestions,
    dispatchContext,
    nameEntry,
    recordSuggestionFailure,
    outbox,
    beginDispatch,
    completeDispatch,
    failDispatch,
  });
});

export const live: Layer.Layer<
  InboxApplication,
  never,
  | CoreModules
  | StoreAdministration
  | AgentRuntimeApplication
  | ApplicationSettings
  | WorkApplication
> = Layer.effect(InboxApplication, make);
