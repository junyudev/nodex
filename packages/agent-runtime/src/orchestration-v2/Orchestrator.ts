import { canStopSubagent } from "../nodex/SubagentTurns.ts";
import { MessageDeliveryTiming } from "./MessageDeliveryTiming.ts";
import { isUsageLimitWaitOverdue } from "./RunRecoveryPolicy.ts";
import { stopUnfinishedWorkflowSummary } from "@nodex/provider-core/server/workflowRunState";
import { NODEX_FAILURE_CODES, providerFailureCause } from "@nodex/provider-core/failureCause";
import { questionNoticeId, pendingTaskQuestions } from "./DelegatedTaskQuestions.ts";
import * as ExecutionHost from "@nodex/provider-core/server/ExecutionHost";
import { RetainedModelPolicyOrigin, RuntimeModelPolicy } from "../nodex/ModelPolicy.ts";
import { RuntimeUsageLimitContinuation } from "../nodex/UsageLimitContinuation.ts";
import {
  CONTINUE_PROMPT,
  eligibleRunRecovery,
  hasPendingRunRecovery,
  recoveryEffectId,
  withoutRunRecovery,
  runRecoverySummary,
} from "./RunRecovery.ts";
import {
  isForegroundRunStatus,
  ProviderRequestKind,
  OrchestrationV2ModRef,
  requiresRuntimeMessageAdmission,
  type OrchestrationV2UserInputQuestion,
} from "@nodex/runtime-contracts";
import {
  conversationRewindContext,
  isExactConversationRewindTarget,
  MESSAGE_EDIT_UNAVAILABLE,
  resolveConversationRewindTargets,
} from "@nodex/runtime-shared/orchestrationV2Rewind";
import { delegatedResultReceipts } from "./DelegatedResultReceipt.ts";
import { summarizeDelegatedTaskBackgroundWork } from "./DelegatedTaskState.ts";
import { capturedSideChatForHandoff, SIDE_CHAT_BOUNDARY_TEXT } from "../nodex/SideChat.ts";
import { awaitsRewrite, makeMessageGuard, rewrittenMessage } from "../nodex/MessageMods.ts";
import { mapStrings, withoutModNotes, withoutPendingRewrite } from "../nodex/MessageWords.ts";
import {
  questionRepliesText,
  selectAsyncQuestionReplyBatch,
  type AsyncQuestionReply,
} from "./AsyncQuestionReplyBatch.ts";
import { readExecutionHandoff } from "./ExecutionHandoff.ts";
import { DispatchModeLimit, exceededDispatchModeLimit } from "./DispatchModeLimit.ts";
import { NATIVE_THREAD_IMPORT_OPERATION_PREFIX } from "../nodex/NativeImportLimits.ts";
import type {
  OrchestrationV2SearchThreadInput,
  OrchestrationV2SearchThreadResult,
  OrchestrationV2ThreadHistoryPage,
} from "@nodex/runtime-contracts";
import {
  latestExecutedRun,
  latestRootProviderFailure,
  runRanAfter,
  usageLimitBlockedRun,
} from "@nodex/runtime-shared/orchestrationV2ThreadError";
import { threadPullRequestsOf } from "@nodex/runtime-shared/threadPullRequests";
import {
  normalizeThreadPullRequestKey,
  visibleThreadPullRequests,
  threadPullRequestKeysEqual,
  legacyThreadPullRequestKey,
} from "@nodex/runtime-shared/threadPullRequests";
import {
  type ChatAttachment,
  hasImportedThreadHistory,
  CommandId,
  isProviderNativeSubagentThread,
  MessageId,
  type NodeId,
  type ModelSelection,
  OrchestrationV2Command,
  type OrchestrationV2InternalCommand,
  type OrchestrationV2ServerCommand,
  type ThreadPullRequestLink,
  type ThreadPullRequestWatch,
  type OrchestrationV2AppThread,
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2ContextSourcePoint,
  type OrchestrationV2ContextTransfer,
  type OrchestrationV2ContextTransferResolution,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DelegatedCompletionCohort,
  type OrchestrationV2DelegatedCompletionDelivery,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2Notification,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadShellSnapshot,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  isOrchestrationV2WorkActive,
  latestProviderTurnForAttempt,
  orchestrationV2RunWorkStartedAt,
  ProviderInstanceId,
  resolveProviderInstanceEnabled,
  type ProviderSessionId,
  type ProviderDriverKind,
  RunId,
  type RuntimeRequestId,
  ThreadLinkedPullRequest,
  ThreadId,
  TurnItemId,
} from "@nodex/runtime-contracts";
import { modelSelectionsEqual } from "@nodex/runtime-shared/model";
import {
  derivePendingBackgroundWork,
  liveBackgroundWork,
  pendingBackgroundTurnItems,
} from "@nodex/runtime-shared/orchestrationV2PendingBackgroundWork";
import { forkParked } from "../serverActivation.ts";
import { isTransientObservationFailure } from "./ProviderObservation.ts";
import * as Context from "effect/Context";
import * as Cause from "effect/Cause";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ProjectStore from "./ProjectStore.ts";
import {
  isCheckpointRestoreIsolated,
  isEditableUserRun,
  SHARED_WORKSPACE_RESTORE_MESSAGE,
} from "./CheckpointRestoreSafety.ts";
import { CheckpointServiceV2 } from "./CheckpointService.ts";
import {
  CommandPolicyV2,
  canSteerWithCapabilities,
  inspectRunSteering,
  resolveMessageDispatchIntent,
  findSteerTarget,
  findLiveSteerReply,
} from "./CommandPolicy.ts";
import { CommandReceiptStoreV2, type CommandReceiptStoreV2Shape } from "./CommandReceiptStore.ts";
import { ContextHandoffServiceV2 } from "./ContextHandoffService.ts";
import { notificationTurnItem } from "@nodex/provider-core/server/notification";
import { isRestartNoteSource } from "./RestartBackgroundNote.ts";
import { isUndeliveredMailboxSteer } from "./NotificationMailbox.ts";
import { EventSinkV2 } from "./EventSink.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import type { OrchestrationEffectRequestV2, PendingOrchestrationEffectV2 } from "./EffectOutbox.ts";
import * as IdAllocator from "@nodex/provider-core/server/IdAllocator";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import {
  applyToProjection,
  emptyProjection,
  ProjectionStoreV2,
  type ProjectionRecordField,
  type ProjectionTimelinePage,
  type ProjectionTimelineMetadataPage,
  type ProjectionTimelinePageOptions,
  type ProjectionRecordFilter,
  type ProjectionRecords,
  type ProjectionStoreV2Error,
  type ProjectionCheckpointContext,
  type ShellSnapshotOptions,
} from "./ProjectionStore.ts";
import { ProviderAdapterRegistryV2 } from "./ProviderAdapterRegistry.ts";
import * as ProviderContinuationRequests from "@nodex/provider-core/server/ProviderContinuationRequests";
import { makeProviderFailure } from "@nodex/provider-core/server/failure";
import * as RunExecutionService from "./RunExecutionService.ts";
import {
  applyStepsChange,
  followTask,
  listToContinue,
  reopenSteps,
  startNextStep,
  stepListEvents,
  stepsFinished,
  stepStatusOfTask,
  type TodoListItem,
  type TodoListPlan,
  withStepDurations,
} from "./runSteps.ts";
import { ProviderSessionManagerV2 } from "./ProviderSessionManager.ts";
import { ProviderSwitchServiceV2 } from "./ProviderSwitchService.ts";
import { requireSystemPromptSupport } from "./SystemPromptSupport.ts";
import { isRuntimeDeliveryRun, queuedRunsInDeliveryOrder } from "./QueuedRunOrder.ts";
import { isRuntimeDeliveryMessage, queuedMessageKind } from "./QueuedRunKind.ts";
import { joinsRunningReply, runtimeNoticeSource } from "./RuntimeNotice.ts";
import { addRuntimeChatGrant } from "./RuntimeApprovals.ts";
import { RuntimePolicyV2 } from "./RuntimePolicy.ts";
import {
  endOrphanedNativeSubagent,
  endRunlessRootTurns,
  makeSubagentChildThread,
  subagentResultForRun,
  subagentThreadTitle,
} from "@nodex/provider-core/server/subagentProjection";
import {
  forkThread,
  forkableSourceRunStatuses,
  forkableSourceRunStatusError,
  isForkableSourceRunStatus,
  ThreadForkServiceV2,
} from "./ThreadForkService.ts";
import { planThreadDeletion } from "./ThreadDeletion.ts";
import { isNativeCompactCommand, isNativeMaintenanceCommand } from "./nativeMaintenanceCommand.ts";
import { historicalMessage } from "@nodex/provider-core/server/handoffBudget";
import type * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";

export class OrchestratorDispatchError extends Schema.TaggedError<OrchestratorDispatchError>()(
  "OrchestratorDispatchError",
  {
    reason: Schema.optional(
      Schema.Literals([
        "not_found",
        "not_pending",
        "unsupported",
        "operation_conflict",
        // Nodex could not decide yet whether the message may enter; the same submission can ask
        // again.
        "member_admission_unavailable",
        // Nodex decided against the message, or the person took it back before it was admitted.
        "member_admission_refused",
        // A Mod's guard held the message; `heldBy` says which.
        "message_held",
      ]),
    ),
    heldBy: Schema.optional(Schema.Array(OrchestrationV2ModRef)),
    commandId: CommandId,
    commandType: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    // A string cause is the reason written for the person; anything else stays internal.
    if (typeof this.cause === "string" && this.cause.trim() !== "") return this.cause;
    return `Failed to dispatch orchestration command ${this.commandType} (${this.commandId}).`;
  }
}

/** Commit the product Session while this Thread's dispatch lane is held. */
export const CommitSideChatPromotion = Context.Reference<Effect.Effect<void, Error> | undefined>(
  "@nodex/agent-runtime/CommitSideChatPromotion",
  { defaultValue: () => undefined },
);

export class OrchestratorCommandRejectedError extends Schema.TaggedError<OrchestratorCommandRejectedError>()(
  "OrchestratorCommandRejectedError",
  { commandId: CommandId, commandType: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `Orchestration command ${this.commandType} (${this.commandId}) was rejected before commit.`;
  }
}

export class OrchestratorThreadAboveModeLimitError extends Schema.TaggedError<OrchestratorThreadAboveModeLimitError>()(
  "OrchestratorThreadAboveModeLimitError",
  {
    commandId: CommandId,
    threadId: ThreadId,
    reason: Schema.Literals([
      "runtime_mode_escalation_denied",
      "interaction_mode_escalation_denied",
    ]),
  },
) {
  override get message(): string {
    return this.reason;
  }
}

export class OrchestratorProjectionError extends Schema.TaggedError<OrchestratorProjectionError>()(
  "OrchestratorProjectionError",
  {
    threadId: ThreadId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to load orchestration projection for thread ${this.threadId}.`;
  }
}

export class OrchestratorDomainEventStreamError extends Schema.TaggedError<OrchestratorDomainEventStreamError>()(
  "OrchestratorDomainEventStreamError",
  {
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return "Failed while streaming orchestration domain events.";
  }
}

export class OrchestratorProviderAdapterError extends Schema.TaggedError<OrchestratorProviderAdapterError>()(
  "OrchestratorProviderAdapterError",
  {
    commandId: CommandId,
    providerInstanceId: ProviderInstanceId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Provider adapter failed while dispatching orchestration command ${this.commandId}.`;
  }
}

export class OrchestratorSubagentThreadReadOnlyError extends Schema.TaggedError<OrchestratorSubagentThreadReadOnlyError>()(
  "OrchestratorSubagentThreadReadOnlyError",
  { commandId: CommandId, threadId: ThreadId },
) {
  override get message(): string {
    return "This subagent is run by its provider and cannot take messages. Message the parent thread instead.";
  }
}

export class OrchestratorCommandPreviouslyRejectedError extends Schema.TaggedError<OrchestratorCommandPreviouslyRejectedError>()(
  "OrchestratorCommandPreviouslyRejectedError",
  {
    commandId: CommandId,
    commandType: Schema.String,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `Command ${this.commandId} was previously rejected: ${this.detail}`;
  }
}

export class OrchestratorCommandIdConflictError extends Schema.TaggedError<OrchestratorCommandIdConflictError>()(
  "OrchestratorCommandIdConflictError",
  {
    commandId: CommandId,
    commandType: Schema.String,
    receiptThreadId: ThreadId,
    commandThreadId: ThreadId,
  },
) {
  override get message(): string {
    return `Command ${this.commandId} was already handled for thread ${this.receiptThreadId} and cannot be replayed for ${this.commandThreadId}.`;
  }
}

export function canReplayCommandReceipt(
  receiptThreadId: ThreadId,
  commandThreadId: ThreadId,
): boolean {
  return receiptThreadId === commandThreadId;
}

export const OrchestratorV2Error = Schema.Union([
  OrchestratorDispatchError,
  OrchestratorCommandRejectedError,
  OrchestratorThreadAboveModeLimitError,
  OrchestratorProjectionError,
  OrchestratorDomainEventStreamError,
  OrchestratorProviderAdapterError,
  OrchestratorCommandPreviouslyRejectedError,
  OrchestratorCommandIdConflictError,
  OrchestratorSubagentThreadReadOnlyError,
]);
export type OrchestratorV2Error = typeof OrchestratorV2Error.Type;

export interface OrchestratorV2DispatchResult {
  readonly sequence: number;
  readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
}

export interface OrchestratorV2Shape {
  readonly resumeThreadQueue: (threadId: ThreadId) => Effect.Effect<void, OrchestratorV2Error>;
  readonly resumeQueuedRuns: Effect.Effect<number, OrchestratorV2Error>;
  /** Startup pass that settles delegated-task results and deliveries runs left behind. */
  readonly recoverDelegatedTasks: Effect.Effect<void>;
  /** Resume successful maintenance boundaries whose retained retry was not admitted before shutdown. */
  readonly recoverContextRequests: Effect.Effect<void>;
  /** Settles a delegated child whose restart continuation of `sourceRunId` declined or failed. */
  readonly recoverDelegatedTask: (threadId: ThreadId, sourceRunId: RunId) => Effect.Effect<void>;
  /**
   * Records a settled child's result on its parent now. The reaction to the child's last Run does
   * the same a moment later, but whoever already reads the result needs its delivery receipt.
   */
  readonly settleDelegatedTask: (
    childThreadId: ThreadId,
  ) => Effect.Effect<void, OrchestratorV2Error>;
  /** The result of a delegated turn after all of its work and completion wakes settle. */
  readonly getDelegatedTaskResultRun: (
    childThreadId: ThreadId,
    taskId: NodeId,
  ) => Effect.Effect<OrchestrationV2Run | undefined, OrchestratorProjectionError>;
  readonly dispatch: (
    command: OrchestrationV2ServerCommand,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
  readonly searchThreadStream: (
    input: OrchestrationV2SearchThreadInput,
  ) => Stream.Stream<OrchestrationV2SearchThreadResult, OrchestratorV2Error>;
  readonly searchThread: (
    input: OrchestrationV2SearchThreadInput,
  ) => Effect.Effect<OrchestrationV2SearchThreadResult, OrchestratorV2Error>;
  readonly getThreadHistoryPage: (
    threadId: ThreadId,
    cursor: string,
    throughEntryId?: string,
    conversationOnly?: boolean,
  ) => Effect.Effect<OrchestrationV2ThreadHistoryPage, OrchestratorV2Error>;
  readonly getTimelinePage: (
    threadId: ThreadId,
    options: ProjectionTimelinePageOptions,
  ) => Effect.Effect<ProjectionTimelinePage, OrchestratorProjectionError>;
  readonly getTimelineMetadataPage: (
    ...input: Parameters<ProjectionStoreV2["Service"]["getTimelineMetadataPage"]>
  ) => Effect.Effect<ProjectionTimelineMetadataPage, OrchestratorProjectionError>;
  readonly getVisibleTurnItem: (
    input: Parameters<ProjectionStoreV2["Service"]["getVisibleTurnItem"]>[0],
  ) => Effect.Effect<OrchestrationV2TurnItem | null, OrchestratorProjectionError>;
  readonly getVisibleTurnItemRecord: (
    input: Parameters<ProjectionStoreV2["Service"]["getVisibleTurnItemRecord"]>[0],
  ) => Effect.Effect<
    import("./ProjectionStore.ts").ProjectionVisibleTurnItemRecord | null,
    OrchestratorProjectionError
  >;
  readonly getMessageCount: (threadId: ThreadId) => Effect.Effect<number, OrchestratorV2Error>;
  readonly getTurnItem: (input: {
    readonly threadId: ThreadId;
    readonly itemId: TurnItemId;
  }) => Effect.Effect<OrchestrationV2TurnItem | null, OrchestratorV2Error>;
  readonly getRuntimeResponseContext: (
    threadId: ThreadId,
    requestId: import("@nodex/runtime-contracts").RuntimeRequestId,
  ) => Effect.Effect<
    import("./ProjectionStore.ts").ProjectionRuntimeResponseContext,
    OrchestratorV2Error
  >;
  readonly getRunningTurnContext: (
    threadId: ThreadId,
  ) => Effect.Effect<
    Effect.Success<ReturnType<ProjectionStoreV2["Service"]["getRunningTurnContext"]>>,
    OrchestratorV2Error
  >;
  readonly getThreadRecords: <K extends ProjectionRecordField>(
    threadId: ThreadId,
    fields: ReadonlyArray<K>,
    filter?: ProjectionRecordFilter,
  ) => Effect.Effect<ProjectionRecords<K>, OrchestratorV2Error>;
  readonly getThreadProjection: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2ThreadProjection, OrchestratorV2Error>;
  readonly getThreadForkSource: (
    threadId: ThreadId,
    runId?: RunId,
  ) => Effect.Effect<RunId | null, OrchestratorV2Error>;
  readonly getCheckpointContext: (
    threadId: ThreadId,
  ) => Effect.Effect<ProjectionCheckpointContext, OrchestratorV2Error>;
  readonly getThreadSnapshot: (threadId: ThreadId) => Effect.Effect<
    {
      readonly schemaVersion: number;
      readonly snapshotSequence: number;
      readonly projection: OrchestrationV2ThreadProjection;
    },
    OrchestratorV2Error
  >;
  readonly getThreadSnapshotWindow: (
    threadId: ThreadId,
    options: Parameters<ProjectionStoreV2["Service"]["getThreadSnapshotWindow"]>[1],
  ) => Effect.Effect<
    {
      readonly schemaVersion: number;
      readonly snapshotSequence: number;
      readonly projection: OrchestrationV2ThreadProjection;
      readonly hasEarlierHistory?: boolean | undefined;
      readonly latestLocalTurnOrdinal?: number | null | undefined;
    },
    OrchestratorV2Error
  >;
  readonly getShellSnapshot: (
    options?: ShellSnapshotOptions,
  ) => Effect.Effect<OrchestrationV2ThreadShellSnapshot, OrchestratorV2Error>;
  /** See `ProjectionStoreV2Shape.readShellSnapshot`. */
  readonly readShellSnapshot: (
    options?: ShellSnapshotOptions,
  ) => Effect.Effect<
    Effect.Effect<OrchestrationV2ThreadShellSnapshot, OrchestratorV2Error>,
    OrchestratorV2Error
  >;
  readonly getReceipt: CommandReceiptStoreV2Shape["getByCommandId"];
  readonly getTaskOwner: (taskId: NodeId) => Effect.Effect<ThreadId | null, OrchestratorV2Error>;
  readonly getThreadCounts: (
    threadId: ThreadId,
  ) => Effect.Effect<
    { readonly runCount: number; readonly pendingRequestCount: number },
    OrchestratorV2Error
  >;
  readonly getThreadShell: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2ThreadShell | null, OrchestratorV2Error>;
  readonly getThreadEventSequence: (
    threadId: ThreadId,
  ) => Effect.Effect<number, OrchestratorV2Error>;
  readonly streamStoredEvents: Stream.Stream<OrchestrationV2StoredEvent, OrchestratorV2Error>;
  readonly streamStoredEventsFrom: (input?: {
    readonly threadId?: ThreadId;
    readonly afterSequence?: number;
    /** Keep only this type, before the bounded buffer retains anything. */
    readonly eventType?: OrchestrationV2DomainEvent["type"];
    /** The cursor was read from the store just now, so no pruned gap can lie behind it. */
    readonly capturedCursor?: boolean;
  }) => Stream.Stream<OrchestrationV2StoredEvent, OrchestratorV2Error>;
  readonly streamDomainEvents: Stream.Stream<OrchestrationV2DomainEvent, OrchestratorV2Error>;
}

export class OrchestratorV2 extends Context.Service<OrchestratorV2, OrchestratorV2Shape>()(
  "nodex/runtime/orchestration-v2/Orchestrator/OrchestratorV2",
) {}

function nextRunOrdinal(projection: Pick<OrchestrationV2ThreadProjection, "runs">): number {
  return projection.runs.reduce((ordinal, run) => Math.max(ordinal, run.ordinal), 0) + 1;
}

/**
 * A wake (background notification, delegated task result, restart
 * continuation) carries on the work of the run that started last, so it keeps
 * that work's start. Stamp it when the wake run starts, not when it queues:
 * a queued prompt ahead of it has no start yet, and delegated results jump
 * the queue. Other runs start new work.
 */
function wakeWorkStartedAt(
  runs: ReadonlyArray<OrchestrationV2Run>,
  trigger: {
    readonly notification?: unknown;
    readonly delegatedCompletion?: unknown;
    readonly restartContinuationOfRunId?: RunId | undefined;
  },
): Pick<OrchestrationV2Run, "workStartedAt"> {
  if (
    trigger.notification === undefined &&
    trigger.delegatedCompletion === undefined &&
    trigger.restartContinuationOfRunId === undefined
  ) {
    return {};
  }
  const previous = runs
    .flatMap((run) => (run.startedAt === null ? [] : [{ run, startedAt: run.startedAt }]))
    .toSorted(
      (left, right) =>
        DateTime.Order(right.startedAt, left.startedAt) || right.run.ordinal - left.run.ordinal,
    )[0]?.run;
  return previous === undefined ? {} : { workStartedAt: orchestrationV2RunWorkStartedAt(previous) };
}

/** A native `/goal` command. It changes the provider's goal, so it never steers a running turn. */
function isGoalCommand(message: Parameters<typeof isNativeMaintenanceCommand>[0]): boolean {
  return (
    message.attachments.length === 0 &&
    (message.context?.records.length ?? 0) === 0 &&
    /^\/goal(?:\s|$)/u.test(message.text.trim().toLowerCase())
  );
}

function steeringContentRefusal(message: Parameters<typeof isNativeMaintenanceCommand>[0]) {
  if (isNativeMaintenanceCommand(message))
    return isNativeCompactCommand(message)
      ? "Context compaction must run as a separate turn. Queue it or wait for the active turn to finish."
      : "Signing out must run as a separate turn. Queue it or wait for the active turn to finish.";
  if (isGoalCommand(message))
    return "Goal commands must run as a separate turn. Queue it or wait for the active turn to finish.";
  return undefined;
}

const threadPullRequestLinksEqual = Schema.toEquivalence(Schema.NullOr(ThreadLinkedPullRequest));

function commandThreadId(command: OrchestrationV2ServerCommand): ThreadId {
  switch (command.type) {
    case "thread.create":
    case "thread.archive":
    case "thread.unarchive":
    case "thread.delete":
    case "thread.settle":
    case "thread.auto-settle":
    case "thread.unsettle":
    case "thread.snooze":
    case "thread.unsnooze":
    case "thread.auto-settle.set":
    case "thread.pin":
    case "thread.unpin":
    case "thread.pin.reorder":
    case "thread.active.reorder":
    case "thread.visit":
    case "thread.mark-unread":
    case "thread.metadata.update":
    case "thread.pull-request.link":
    case "thread.pull-request.unlink":
    case "thread.pull-request-link.sync":
    case "thread.pull-request.watch":
    case "thread.pull-request-watch.sync":
    case "thread.pull-request.sync":
    case "thread.runtime-mode.set":
    case "thread.interaction-mode.set":
    case "thread.model-selection.set":
    case "provider-session.detach":
    case "message.dispatch":
    case "message.steer-dispatch.begin":
    case "message.delivery.update":
    case "message.rewrite.record":
    case "run.recover":
    case "run.recover-now":
    case "run.context-recover":
    case "run.workspace-missing.retry":
    case "notification.delivery.accept":
    case "prepared-run.release":
    case "prepared-run.progress":
    case "prepared-run.fail":
    case "prepared-run.retry":
    case "background.stop":
    case "background-task.settle":
    case "subagent.settle":
    case "subagent.stop":
    case "run.interrupt":
    case "queued-message.promote-to-steer":
    case "pending-steer.expire":
    case "queue.wake":
    case "queue.resume":
    case "queued-run.reorder":
    case "queued-run.cancel":
    case "queued-run.cancel-internal":
    case "queued-run.edit":
    case "runtime-request.respond":
    case "thread.user-input.dismiss":
    case "checkpoint.rollback":
    case "checkpoint.rollback.fail":
    case "thread.background-work.settle":
    case "thread.execution-pause":
    case "delegated_task.question-handoff":
    case "thread.stop":
    case "thread.clear_context":
    case "thread.promote_side_chat":
    case "provider.switch":
      return command.threadId;
    case "delegated_task.request":
    case "delegated_task.attention-changed":
    case "delegated_task.question-delivery":
    case "delegated_task.question.receive":
    case "delegated_task.question-wait":
    case "delegated_task.wake-policy":
    case "delegated_task.completion-delivery.acknowledge":
    case "delegated_task.completion-delivery.dispose":
    case "thread.created.record":
      return command.parentThreadId;
    case "secret_request.record":
    case "run.steps.update":
      return command.threadId;
    case "thread.fork":
    case "thread.merge_back":
      return command.targetThreadId;
  }
}

const WORKSPACE_PREPARATION_INPUT = "Preparing workspace";

/** Looks after 30 seconds whether a steer still waits for a reply that never got going. */
const steerExpiry = (
  { commandId, threadId }: Pick<OrchestrationV2Command, "commandId"> & { threadId: ThreadId },
  runId: RunId,
  waitsSinceMs: number,
): PendingOrchestrationEffectV2 => {
  const expiresAtMs = waitsSinceMs + 30_000;
  return {
    id: `effect:pending-steer.expire:${runId}:${expiresAtMs}`,
    commandId,
    threadId,
    request: { type: "pending-steer.expire", runId },
    availableAt: DateTime.makeUnsafe(expiresAtMs),
  };
};

/** A reopened preparation item drops the output and exit code of the attempt it replaces. */
function withoutPreparationResult(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "command_execution" }>,
) {
  const { output: _output, exitCode: _exitCode, outputIndicatesFailure: _failure, ...rest } = item;
  return rest;
}

function withoutPreparationFailure(run: OrchestrationV2Run): OrchestrationV2Run {
  const { workspacePreparationFailure: _failure, ...rest } = run;
  return rest;
}

function isBlockingRun(run: OrchestrationV2Run): boolean {
  return isForegroundRunStatus(run.status) || run.status === "waiting";
}

/**
 * A parent thread is "live" for wake purposes while a run is still producing
 * agent output. A run parked at "waiting" is post-terminal drain, so its agent
 * turn is over and a wake is still needed.
 */
function hasLiveRun(projection: Pick<OrchestrationV2ThreadProjection, "runs">): boolean {
  return projection.runs.some((run) => isForegroundRunStatus(run.status));
}

/** The link with its watch replaced, or removed when `watch` is undefined. */
function withPullRequestWatch(
  link: ThreadPullRequestLink,
  watch: ThreadPullRequestWatch | undefined,
): ThreadPullRequestLink {
  const { watch: _previous, ...rest } = link;
  return watch === undefined ? rest : { ...rest, watch };
}

/** A legacy single-PR link as a link entry. Re-linking a pull request keeps its watch. */
function legacyPullRequestLink(
  thread: OrchestrationV2AppThread,
  linked: ThreadLinkedPullRequest,
  now: DateTime.Utc,
): ThreadPullRequestLink {
  const key = legacyThreadPullRequestKey(linked);
  return withPullRequestWatch(
    {
      ...key,
      url: linked.url,
      source: "manual",
      linkedAt: DateTime.formatIso(now),
      snapshot: null,
      stack: null,
    },
    threadPullRequestsOf(thread).find((link) => threadPullRequestKeysEqual(link, key))?.watch,
  );
}

/** Notices may enter a live turn only when steering preserves its tools. */
function canDeliverNoticeMidTurn(turns: {
  readonly supportsActiveSteering: boolean;
  readonly supportsBoundarySteering: boolean;
}) {
  return turns.supportsActiveSteering && turns.supportsBoundarySteering;
}

/**
 * A queued notice can join a Turn while it still reports something undelivered: a delegated
 * result whose delivery is still current, or a question no waiting tool or native receipt
 * owns. Answering, dismissing or Stop cancels a queued notice outright.
 */
function queuedNoticeDeliverable(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "subagents">,
  message: OrchestrationV2ConversationMessage,
) {
  const completion = message.delegatedCompletion;
  if (completion !== undefined) {
    const cohort = projection.runs.find(
      (run) => run.id === completion.parentRunId,
    )?.delegatedCompletion;
    return (
      cohort?.disposition === "open" &&
      cohort.delivery?.messageId === message.id &&
      cohort.delivery.generation === completion.generation
    );
  }
  const question = message.delegatedQuestion;
  if (question === undefined) return true;
  const task = projection.subagents.find((candidate) => candidate.id === question.taskId);
  return (
    task !== undefined &&
    task.completionDelivery?.state !== "disposed" &&
    !task.receivedQuestionIds?.includes(question.requestId) &&
    !task.unconfirmedQuestionIds?.includes(question.requestId) &&
    !projection.runs.some(
      (run) => run.id === task.runId && (run.taskQuestionWaits?.length ?? 0) > 0,
    )
  );
}

/**
 * A person resumes a held queue. Until then nothing queued runs, and a new notice cannot start a
 * reply; a reply the person starts meanwhile still takes the notices that arrive while it runs.
 */
function hasHeldQueue(runs: ReadonlyArray<OrchestrationV2Run>) {
  return runs.some((run) => run.status === "queued" && run.queueHeld === true);
}

/** The Host reports Chat Wait endings and followed-thread updates; Agents never author them. */
function isHostNotification(notification: OrchestrationV2Notification) {
  return notification.source.kind === "wait" || notification.source.kind === "followed_thread";
}

/** Host notices are Nodex's own system messages; every other notification is a server or provider wake. */
function isNoticeAuthor(
  message: Pick<OrchestrationV2ConversationMessage, "createdBy" | "creationSource">,
  notification: OrchestrationV2Notification,
) {
  return isHostNotification(notification)
    ? message.createdBy === "system" && message.creationSource === "server"
    : message.createdBy === "agent" &&
        (message.creationSource === "server" || message.creationSource === "provider");
}

const DELEGATED_RESULT_INLINE_BYTES = 16_000;

function delegatedCompletionWakeDetail(
  taskIds: ReadonlyArray<NodeId>,
  tasks: ReadonlyArray<OrchestrationV2Subagent>,
) {
  let remainingBytes = DELEGATED_RESULT_INLINE_BYTES;
  const inlinedResults: Array<{ taskId: NodeId; result: string }> = [];
  const text = taskIds
    .map((taskId) => {
      const task = tasks.find((candidate) => candidate.id === taskId);
      const label = `Delegated task ${taskId}${task?.title == null ? "" : ` (${task.title})`}${task === undefined ? " reached a terminal state" : ` [${task.status}]`}`;
      const background = (task?.backgroundWork ?? [])
        .map(
          ({ name, startedAt }) =>
            `\nStill running: ${name} (${startedAt === null ? "start time unavailable" : `started ${startedAt}`})`,
        )
        .join("");
      if (task?.result != null && task.result.length > 0) {
        const detail = `${label}:\n${task.result}${background}`;
        const bytes = Buffer.byteLength(detail);
        if (bytes <= remainingBytes) {
          remainingBytes -= bytes;
          inlinedResults.push({ taskId, result: task.result });
          return detail;
        }
      }
      return `${label}. Use task_status with taskId ${taskId} to read the result.${background}`;
    })
    .join("\n\n");
  return { text, inlinedResults };
}

function isTerminalDelegatedTaskStatus(status: OrchestrationV2Subagent["status"]): boolean {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted"
  );
}

function delegatedTaskTerminalStatus(
  status: OrchestrationV2Run["status"],
): OrchestrationV2Subagent["status"] | null {
  switch (status) {
    case "completed":
    case "failed":
    case "cancelled":
    case "interrupted":
      return status;
    case "rolled_back":
      return "cancelled";
    case "preparing":
    case "queued":
    case "starting":
    case "running":
    case "waiting":
      return null;
  }
}

function nextQueuedRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
): OrchestrationV2Run | undefined {
  return queuedRunsInDeliveryOrder(projection)[0];
}

function providerThreadForRun(
  projection: Pick<OrchestrationV2ThreadProjection, "providerThreads">,
  run: OrchestrationV2Run,
): OrchestrationV2ProviderThread | undefined {
  return run.providerThreadId === null
    ? undefined
    : projection.providerThreads.find((candidate) => candidate.id === run.providerThreadId);
}

function providerTurnForRun(
  projection: Pick<OrchestrationV2ThreadProjection, "providerTurns" | "attempts">,
  run: OrchestrationV2Run,
): OrchestrationV2ProviderTurn | undefined {
  if (run.activeAttemptId === null) {
    return undefined;
  }

  return (
    latestProviderTurnForAttempt(projection.providerTurns, run.activeAttemptId) ??
    projection.providerTurns.find((turn) => {
      const attempt = projection.attempts.find((candidate) => candidate.id === run.activeAttemptId);
      return attempt?.providerTurnId === turn.id;
    })
  );
}

function contextSourcePointForRun(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "providerThreads" | "providerTurns" | "attempts"
  >,
  run: OrchestrationV2Run,
): OrchestrationV2ContextSourcePoint {
  const providerThread = providerThreadForRun(projection, run);
  const providerTurn = providerTurnForRun(projection, run);
  const recordedNativeId = projection.attempts.find(
    (attempt) => attempt.id === run.activeAttemptId,
  )?.nativeThreadId;
  const nativeThreadRef =
    providerThread?.nativeThreadRef == null
      ? undefined
      : recordedNativeId === undefined
        ? providerThread.nativeThreadRef
        : { ...providerThread.nativeThreadRef, nativeId: recordedNativeId };
  return {
    threadId: projection.thread.id,
    runId: run.id,
    ...(run.checkpointId === null ? {} : { checkpointId: run.checkpointId }),
    ...(nativeThreadRef === undefined ? {} : { providerThreadRef: nativeThreadRef }),
    ...(providerTurn?.nativeTurnRef === null || providerTurn?.nativeTurnRef === undefined
      ? {}
      : { providerTurnRef: providerTurn.nativeTurnRef }),
  };
}

function pendingForkTransferForThread(
  projection: Pick<OrchestrationV2ThreadProjection, "contextTransfers" | "thread">,
): OrchestrationV2ContextTransfer | undefined {
  return projection.contextTransfers.find(
    (transfer) =>
      transfer.type === "fork" &&
      transfer.targetThreadId === projection.thread.id &&
      transfer.status === "pending",
  );
}

function pendingMergeBackTransfersForThread(
  projection: Pick<OrchestrationV2ThreadProjection, "contextTransfers" | "thread">,
): ReadonlyArray<OrchestrationV2ContextTransfer> {
  return projection.contextTransfers.filter(
    (transfer) =>
      transfer.type === "merge_back" &&
      transfer.targetThreadId === projection.thread.id &&
      transfer.status === "pending",
  );
}

function latestContextTransfer(
  transfers: ReadonlyArray<OrchestrationV2ContextTransfer>,
): OrchestrationV2ContextTransfer | undefined {
  return transfers.reduce<OrchestrationV2ContextTransfer | undefined>((latest, transfer) => {
    if (latest === undefined) {
      return transfer;
    }
    return DateTime.toEpochMillis(transfer.updatedAt) >= DateTime.toEpochMillis(latest.updatedAt)
      ? transfer
      : latest;
  }, undefined);
}

export function shouldPrepareLegacyImportHandoff(input: {
  readonly hasCompletedRun: boolean;
  readonly historyOrigin: OrchestrationV2AppThread["historyOrigin"];
  readonly legacyImportItemCount: number;
}): boolean {
  return (
    hasImportedThreadHistory(input.historyOrigin) &&
    !input.hasCompletedRun &&
    input.legacyImportItemCount > 0
  );
}

export function appendContextHandoffId(
  handoffIds: OrchestrationV2ProviderThread["handoffIds"],
  handoffId: OrchestrationV2ContextHandoff["id"] | null,
): OrchestrationV2ProviderThread["handoffIds"] {
  return handoffId === null ? handoffIds : Array.from(new Set([...handoffIds, handoffId]));
}

function rootProviderThreadsForProvider(
  projection: Pick<OrchestrationV2ThreadProjection, "providerThreads" | "thread">,
  providerInstanceId: ModelSelection["instanceId"],
): ReadonlyArray<OrchestrationV2ProviderThread> {
  return projection.providerThreads
    .filter(
      (providerThread) =>
        providerThread.providerInstanceId === providerInstanceId &&
        providerThread.appThreadId === projection.thread.id &&
        providerThread.ownerNodeId === null &&
        providerThread.status !== "closed",
    )
    .toSorted(
      (left, right) =>
        (right.lastRunOrdinal ?? 0) - (left.lastRunOrdinal ?? 0) ||
        DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt),
    );
}

// Failed and interrupted turns still contain conversation the next provider needs.
// Queued, cancelled, and rolled-back runs must not be replayed as conversation.
function isHandoffSourceRun(run: OrchestrationV2Run): boolean {
  return run.status === "completed" || run.status === "failed" || run.status === "interrupted";
}

/** A queued placeholder has not entered the conversation yet. A steer promotion
 * (including one at expiry) admits the original input. Delivery retries do neither. */
function admittedChatMessage(
  command: OrchestrationV2ServerCommand,
  events: readonly OrchestrationV2DomainEvent[],
): OrchestrationV2ConversationMessage | undefined {
  if (command.type === "message.dispatch") {
    if (command.continuationOfRunId || command.restartContinuationOfRunId || command.steerMiss)
      return;
    if (events.some((event) => event.type === "run.created" && event.payload.status === "queued"))
      return;
  } else if (
    command.type !== "queued-message.promote-to-steer" &&
    command.type !== "pending-steer.expire"
  )
    return;
  const input = events.find((event) => event.type === "message.updated");
  return input?.payload;
}

const makeOrchestrator = Effect.fn("orchestrationV2.Orchestrator.layer")(function* () {
  const checkpointService = yield* CheckpointServiceV2;
  const commandPolicy = yield* CommandPolicyV2;
  const contextHandoffService = yield* ContextHandoffServiceV2;
  const eventSink = yield* EventSinkV2;
  const commandReceipts = yield* CommandReceiptStoreV2;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const modelPolicy = yield* RuntimeModelPolicy;
  const { continueAfterUsageLimits } = yield* RuntimeUsageLimitContinuation;
  const projectionStore = yield* ProjectionStoreV2;
  const effectOutbox = yield* EffectOutbox.EffectOutboxV2;
  const nextTurnItemOrdinal = (
    projection: {
      readonly thread: Pick<OrchestrationV2ThreadProjection["thread"], "id">;
    } & Partial<Pick<OrchestrationV2ThreadProjection, "turnItems">>,
  ) =>
    projectionStore.getNextTurnItemOrdinal(projection.thread.id).pipe(
      Effect.mapError(
        (cause) => new OrchestratorProjectionError({ threadId: projection.thread.id, cause }),
      ),
      Effect.map((next) =>
        (projection.turnItems ?? []).reduce(
          (ordinal, item) => Math.max(ordinal, item.ordinal + 1),
          next,
        ),
      ),
    );

  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const providerAdapters = yield* ProviderAdapterRegistryV2;
  const continuationRequests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
  const providerSessions = yield* ProviderSessionManagerV2;
  const executionHost = yield* ExecutionHost.ExecutionHost;
  const guardMessage = yield* makeMessageGuard;
  const providerSwitchService = yield* ProviderSwitchServiceV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const runtimePolicy = yield* RuntimePolicyV2;
  const threadForkService = yield* ThreadForkServiceV2;
  const threadDispatch = yield* ThreadCommandExecutor.ThreadCommandExecutor;

  const mapDispatchError =
    (command: OrchestrationV2ServerCommand) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, OrchestratorDispatchError, R> =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause,
            }),
        ),
      );

  const mapDelegatedCompletionError = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.mapError(
        (cause) =>
          new OrchestratorDispatchError({
            commandId: CommandId.make("command:system:delegated-completion-delivery"),
            commandType: "delegated_task.completion-delivery",
            cause,
          }),
      ),
    );

  const sessionHasBackgroundWork = Effect.fnUntraced(
    function* (
      session: OrchestrationV2ThreadProjection["providerSessions"][number],
      providerThreads: OrchestrationV2ThreadProjection["providerThreads"],
    ) {
      const runtime = yield* providerSessions.get(session.id);
      if (Option.isNone(runtime)) return false;
      const { hasPendingBackgroundWork, hasPendingBackgroundWorkForThread } = runtime.value;
      // A dedicated process can have native background work outside the projected task list.
      // A shared process must only keep the chat attached for work in its own native threads.
      if (
        !session.capabilities.sessions.supportsMultipleProviderThreadsPerSession &&
        hasPendingBackgroundWork !== undefined
      ) {
        return yield* hasPendingBackgroundWork;
      }
      if (hasPendingBackgroundWorkForThread === undefined) return false;
      const attachedThreads = providerThreads.filter(
        (thread) => thread.providerSessionId === session.id,
      );
      return Option.isSome(
        yield* Effect.findFirst(attachedThreads, hasPendingBackgroundWorkForThread),
      );
    },
    // A failed probe cannot confirm that the work ended.
    Effect.catchCause(() => Effect.succeed(true)),
  );

  const providerSessionIdFor = (input: {
    readonly adapter: ProviderAdapter.ProviderAdapterV2["Service"];
    readonly providerInstanceId: ProviderInstanceId;
    readonly threadId: ThreadId;
  }) =>
    input.adapter.getCapabilities().pipe(
      Effect.flatMap((capabilities) =>
        capabilities.sessions.supportsMultipleProviderThreadsPerSession
          ? Effect.succeed(
              idAllocator.derive.providerSession({
                providerInstanceId: input.providerInstanceId,
              }),
            )
          : idAllocator.allocate.providerSession({
              providerInstanceId: input.providerInstanceId,
              threadId: input.threadId,
            }),
      ),
    );

  const enforceCommandPolicy =
    (command: OrchestrationV2Command) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, OrchestratorDispatchError, R> =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause,
            }),
        ),
      );

  const makeEvent = <Event extends OrchestrationV2DomainEvent>(
    command: OrchestrationV2ServerCommand,
    event: Omit<Event, "id">,
  ) =>
    Effect.gen(function* () {
      const eventId = yield* mapDispatchError(command)(
        idAllocator.allocate.event({
          threadId: event.threadId,
          commandId: command.commandId,
        }),
      );
      return {
        ...event,
        id: eventId,
      } as Event;
    });

  const emit =
    (events: Ref.Ref<Array<OrchestrationV2DomainEvent>>, command: OrchestrationV2ServerCommand) =>
    <Event extends OrchestrationV2DomainEvent>(event: Omit<Event, "id">) =>
      Effect.gen(function* () {
        const withId = yield* makeEvent(command, event);
        yield* Ref.update(events, (existing) => [...existing, withId]);
        return withId;
      });

  // Command decisions need control records, not historical assistant/tool output.
  // Handoff preparation explicitly reads its history after choosing a strategy.
  const readCommandProjection = (threadId: ThreadId) =>
    projectionStore
      .getThreadRecords(
        threadId,
        [
          "runs",
          "attempts",
          "nodes",
          "subagents",
          "providerSessions",
          "providerThreads",
          "providerTurns",
          "runtimeRequests",
          "messages",
          "turnItems",
          "checkpointScopes",
          "contextTransfers",
        ],
        { turnItemTypes: ["user_message", "error"], messageRoles: ["user"] },
      )
      .pipe(
        Effect.map((records): OrchestrationV2ThreadProjection => ({
          ...records,
          checkpoints: [],
          plans: [],
          contextHandoffs: [],
          visibleTurnItems: [],
          updatedAt: records.thread.updatedAt,
        })),
        Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })),
      );

  const readHandoffHistory = (
    threadId: ThreadId,
    input: Omit<Parameters<typeof projectionStore.getHandoffHistory>[0], "threadId" | "budget">,
  ) =>
    projectionStore
      .getHandoffHistory({ threadId, budget: contextHandoffService.historyBudget, ...input })
      .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));

  const readSourcePointRun = Effect.fnUntraced(function* (
    threadId: ThreadId,
    sourcePoint: Extract<
      OrchestrationV2Command,
      { type: "thread.fork" | "thread.merge_back" }
    >["sourcePoint"],
    operation: "fork" | "merge_back",
  ) {
    const records = yield* projectionStore
      .getThreadRecords(threadId, ["runs"], {
        runLimit: 1,
        runOrder: "desc",
        ...(sourcePoint.type === "run"
          ? { runIds: [sourcePoint.runId] }
          : sourcePoint.type === "checkpoint"
            ? { runCheckpointId: sourcePoint.checkpointId }
            : operation === "fork"
              ? { runStatuses: forkableSourceRunStatuses }
              : { runStatuses: ["completed"], runHasCheckpoint: true }),
      })
      .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
    return records.runs[0];
  });

  const readSourcePointControl = Effect.fnUntraced(function* (
    threadId: ThreadId,
    sourcePoint: Extract<
      OrchestrationV2Command,
      { type: "thread.fork" | "thread.merge_back" }
    >["sourcePoint"],
    operation: "fork" | "merge_back",
  ) {
    const source = yield* readSourcePointRun(threadId, sourcePoint, operation);
    const projection = yield* projectionStore
      .getMessageDispatchProjection({
        threadId,
        runIds: source === undefined ? [] : [source.id],
        taskIds: [],
      })
      .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
    return {
      projection,
      sourceRun:
        source === undefined ? null : (projection.runs.find((run) => run.id === source.id) ?? null),
    };
  });

  const makeNotificationTurnItem = Effect.fnUntraced(function* (
    item: OrchestrationV2TurnItem,
    message: Pick<OrchestrationV2ConversationMessage, "notification" | "delegatedCompletion">,
    tasks: ReadonlyArray<OrchestrationV2Subagent>,
  ) {
    if (message.delegatedCompletion === undefined)
      return notificationTurnItem(item, message, tasks);
    const count = yield* projectionStore
      .getSubagentCount(item.threadId, message.delegatedCompletion.parentRunId)
      .pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: item.threadId, cause }),
        ),
      );
    return notificationTurnItem(item, message, tasks, count);
  });

  const getProjectionWithPendingEvents = (
    threadId: ThreadId,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    messageCommand?: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
  ) =>
    Effect.gen(function* () {
      const pending = (yield* Ref.get(events)).filter((event) => event.threadId === threadId);
      const stored = yield* Effect.option(
        messageCommand === undefined
          ? readCommandProjection(threadId)
          : projectionStore
              .getMessageDispatchProjection({
                threadId,
                messageId: messageCommand.messageId,
                ...(messageCommand.steerTarget?.type === "opening_message"
                  ? { steerOpeningMessageId: messageCommand.steerTarget.messageId }
                  : {}),
                ...(messageCommand.modelSelection === undefined
                  ? {}
                  : { providerInstanceId: messageCommand.modelSelection.instanceId }),
                runIds: [
                  messageCommand.continuationOfRunId,
                  messageCommand.steerMiss?.runId,
                  messageCommand.manualContinuationOfRunId,
                  messageCommand.restartContinuationOfRunId,
                  messageCommand.delegatedCompletion?.parentRunId,
                  messageCommand.steerTarget?.type === "run"
                    ? messageCommand.steerTarget.runId
                    : undefined,
                  ...(messageCommand.dispatchMode.type === "steer_active" ||
                  messageCommand.dispatchMode.type === "restart_active"
                    ? [messageCommand.dispatchMode.targetRunId]
                    : []),
                ].filter((id): id is RunId => id !== undefined),
                taskIds:
                  messageCommand.delegatedCompletion?.taskIds ??
                  (messageCommand.delegatedQuestion === undefined
                    ? []
                    : [messageCommand.delegatedQuestion.taskId]),
                includeWorkStartedAt:
                  messageCommand.notification !== undefined ||
                  messageCommand.delegatedCompletion !== undefined ||
                  messageCommand.restartContinuationOfRunId !== undefined,
              })
              .pipe(
                Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })),
              ),
      );
      let projection: OrchestrationV2ThreadProjection;
      if (Option.isSome(stored)) {
        projection = stored.value;
      } else {
        const created = pending.find(
          (
            event,
          ): event is Extract<OrchestrationV2DomainEvent, { readonly type: "thread.created" }> =>
            event.type === "thread.created",
        );
        if (created === undefined) {
          return yield* new OrchestratorProjectionError({ threadId });
        }
        projection = emptyProjection(created);
      }

      for (const event of pending) {
        if (event.type === "thread.created" && projection.thread.id === event.payload.id) {
          projection = { ...projection, thread: event.payload, updatedAt: event.occurredAt };
          continue;
        }
        projection = applyToProjection(projection, event);
      }
      return projection;
    });

  const makeSystemEvent = <Event extends OrchestrationV2DomainEvent>(event: Omit<Event, "id">) =>
    Effect.gen(function* () {
      const eventId = yield* idAllocator.allocate.event({
        threadId: event.threadId,
      });
      return {
        ...event,
        id: eventId,
      } as Event;
    });

  const writeSystemEvents = (
    events: ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">>,
    effects: ReadonlyArray<PendingOrchestrationEffectV2> = [],
    updateDelegatedCompletionOnlyRunId?: RunId,
  ) =>
    Effect.gen(function* () {
      const withIds = yield* Effect.forEach(events, (event) =>
        "id" in event
          ? Effect.succeed(event as OrchestrationV2DomainEvent)
          : makeSystemEvent(event),
      );
      yield* eventSink.writeWithEffects({
        events: withIds,
        effects,
        ...(updateDelegatedCompletionOnlyRunId === undefined
          ? {}
          : { updateDelegatedCompletionOnlyRunId }),
      });
    });

  const completionDeliveryRun = (
    projection: Pick<OrchestrationV2ThreadProjection, "messages" | "runs">,
    delivery: OrchestrationV2DelegatedCompletionDelivery | null | undefined,
  ) => {
    if (delivery == null) return undefined;
    const message = projection.messages.find((candidate) => candidate.id === delivery.messageId);
    return projection.runs.find((candidate) => candidate.id === message?.runId);
  };

  const completionDeliveryMessage = (
    projection: Pick<OrchestrationV2ThreadProjection, "messages">,
    delivery: OrchestrationV2DelegatedCompletionDelivery | null | undefined,
  ) =>
    delivery === null || delivery === undefined
      ? undefined
      : projection.messages.find((candidate) => candidate.id === delivery.messageId);

  /**
   * The delivery message and its Run for one cohort, read by identity. Delegated delivery
   * decisions never depend on unrelated history, so they stay bounded as Threads grow.
   */
  const readCompletionDeliveryRecords = (threadId: ThreadId, parentRun: OrchestrationV2Run) =>
    Effect.gen(function* () {
      const delivery = parentRun.delegatedCompletion?.delivery;
      if (delivery === null || delivery === undefined)
        return { messages: [], runs: [parentRun] } as const;
      const { messages } = yield* projectionStore.getThreadRecords(threadId, ["messages"], {
        messageIds: [delivery.messageId],
      });
      const deliveryRunId = messages[0]?.runId ?? null;
      const { runs } =
        deliveryRunId === null || deliveryRunId === parentRun.id
          ? { runs: [] }
          : yield* projectionStore.getThreadRecords(threadId, ["runs"], {
              runIds: [deliveryRunId],
            });
      return { messages, runs: [parentRun, ...runs] } as const;
    });

  const offerDelegatedCompletionDelivery = (threadId: ThreadId, parentRunId: RunId) =>
    Effect.gen(function* () {
      const head = yield* projectionStore.getThreadRecords(threadId, ["runs"], {
        runIds: [parentRunId],
      });
      const parentRun = head.runs[0];
      const cohort = parentRun?.delegatedCompletion;
      const delivery = cohort?.delivery;
      if (
        parentRun === undefined ||
        cohort?.disposition !== "open" ||
        delivery === null ||
        delivery === undefined ||
        delivery.taskIds.length === 0 ||
        head.thread.archivedAt !== null ||
        head.thread.deletedAt !== null
      ) {
        return;
      }
      const records = yield* readCompletionDeliveryRecords(threadId, parentRun);
      if (completionDeliveryMessage(records, delivery) !== undefined) {
        const deliveryRun = completionDeliveryRun(records, delivery);
        const providerTurns =
          deliveryRun?.activeAttemptId === null || deliveryRun?.activeAttemptId === undefined
            ? []
            : (yield* projectionStore.getThreadRecords(threadId, ["providerTurns"], {
                providerTurnAttemptIds: [deliveryRun.activeAttemptId],
              })).providerTurns;
        if (!isUndeliveredMailboxSteer({ ...records, providerTurns }, delivery.messageId)) return;
      }
      const providerThread =
        parentRun.providerThreadId === null
          ? undefined
          : (yield* projectionStore.getThreadRecords(threadId, ["providerThreads"], {
              providerThreadIds: [parentRun.providerThreadId],
            })).providerThreads.find((candidate) => candidate.id === parentRun.providerThreadId);
      if (providerThread === undefined) {
        return;
      }
      yield* continuationRequests.offer({
        threadId,
        providerThreadId: providerThread.id,
        driver: providerThread.driver,
        detail: null,
        delivery: "message_text",
        delegatedCompletion: {
          parentRunId,
          generation: delivery.generation,
          messageId: delivery.messageId,
        },
      });
    });

  const offerDelegatedCompletionDeliveries = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const projection = yield* projectionStore.getThreadRecords(threadId, ["runs"], {
        runOpenDelivery: true,
      });
      for (const run of projection.runs) {
        yield* offerDelegatedCompletionDelivery(threadId, run.id);
      }
    });

  const emitQueuedRunCancellation = (input: {
    readonly command: OrchestrationV2ServerCommand;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly projection: Pick<OrchestrationV2ThreadProjection, "nodes" | "attempts">;
    readonly run: OrchestrationV2Run;
    readonly now: DateTime.Utc;
  }) =>
    Effect.gen(function* () {
      const rootNode =
        input.run.rootNodeId === null
          ? undefined
          : input.projection.nodes.find((candidate) => candidate.id === input.run.rootNodeId);
      const attempt =
        input.run.activeAttemptId === null
          ? undefined
          : input.projection.attempts.find(
              (candidate) => candidate.id === input.run.activeAttemptId,
            );
      const emitEvent = emit(input.events, input.command);
      yield* emitEvent({
        type: "run.updated",
        threadId: input.run.threadId,
        runId: input.run.id,
        ...(input.run.rootNodeId === null ? {} : { nodeId: input.run.rootNodeId }),
        providerInstanceId: input.run.providerInstanceId,
        occurredAt: input.now,
        payload: {
          ...input.run,
          status: "cancelled",
          queuePosition: null,
          completedAt: input.now,
        },
      });
      if (attempt !== undefined && rootNode !== undefined) {
        yield* emitEvent({
          type: "run-attempt.updated",
          threadId: input.run.threadId,
          runId: input.run.id,
          nodeId: rootNode.id,
          providerInstanceId: input.run.providerInstanceId,
          occurredAt: input.now,
          payload: {
            ...attempt,
            status: "cancelled",
            completedAt: input.now,
          },
        });
      }
      if (rootNode !== undefined) {
        yield* emitEvent({
          type: "node.updated",
          threadId: input.run.threadId,
          runId: input.run.id,
          nodeId: rootNode.id,
          providerInstanceId: input.run.providerInstanceId,
          occurredAt: input.now,
          payload: {
            ...rootNode,
            status: "cancelled",
            completedAt: input.now,
          },
        });
      }
    });

  const recordStartedSubagentFollowup = Effect.fnUntraced(function* (
    command: Extract<OrchestrationV2Command, { type: "message.dispatch" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const started = (yield* Ref.get(events)).some(
      (event) =>
        event.type === "run.created" &&
        event.payload.userMessageId === command.messageId &&
        event.payload.deferredDelegatedFollowup === undefined,
    );
    if (started) yield* recordSubagentFollowup(command, events);
  });

  const recordDeferredFollowup = Effect.fnUntraced(function* (
    runEvent: Omit<Extract<OrchestrationV2DomainEvent, { type: "run.updated" }>, "id">,
    message: OrchestrationV2ConversationMessage | undefined,
  ) {
    const {
      deferredDelegatedFollowup: deferred,
      steerTargetRunId: _,
      declinedProviderTurnId: _declined,
      ...run
    } = runEvent.payload;
    const started = { ...runEvent, payload: run };
    if (deferred === undefined || message === undefined) return [started];
    const command = {
      type: "message.dispatch",
      commandId: deferred.commandId,
      threadId: run.threadId,
      messageId: message.id,
      text: message.text,
      attachments: message.attachments,
      dispatchMode: { type: "start_immediately" },
      // A queued notice's follow-up reports the notice, as it would have when it queued.
      ...(message.notification === undefined ? {} : { notification: message.notification }),
      ...(message.senderThreadId === undefined ? {} : { senderThreadId: message.senderThreadId }),
      senderRunId: deferred.senderRunId,
      createdBy: message.createdBy,
      creationSource: message.creationSource,
    } as const;
    const events = yield* Ref.make<Array<OrchestrationV2DomainEvent>>([]);
    const emitEvent = emit(events, command);
    yield* emitEvent(started);
    yield* emitEvent({
      type: "message.updated",
      threadId: run.threadId,
      occurredAt: runEvent.occurredAt,
      payload: { ...message, createdAt: runEvent.occurredAt },
    });
    yield* recordSubagentFollowup(command, events);
    // Only project the task and Run update. The queued message already exists.
    const followup = (yield* Ref.get(events)).slice(2);
    return followup.length === 0 ? [started] : followup;
  });

  const failQueuedRunStart = (threadId: ThreadId, cause: unknown) =>
    Effect.gen(function* () {
      const projection = yield* projectionStore.getThreadRecords(
        threadId,
        ["runs", "nodes", "attempts", "providerThreads", "turnItems", "messages"],
        { turnItemTypes: [], messageRoles: ["user"] },
      );
      const queuedRun = nextQueuedRun(projection);
      if (queuedRun === undefined) return;
      const now = yield* DateTime.now;
      const rootNode = projection.nodes.find((node) => node.id === queuedRun.rootNodeId);
      const attempt = projection.attempts.find((entry) => entry.id === queuedRun.activeAttemptId);
      const providerThread = projection.providerThreads.find(
        (entry) => entry.id === queuedRun.providerThreadId,
      );
      const handoffUnsupported =
        typeof cause === "object" &&
        cause !== null &&
        "_tag" in cause &&
        cause._tag === "CommandPolicyCapabilityUnsupportedError";
      const failureCause =
        typeof cause === "object" &&
        cause !== null &&
        "_tag" in cause &&
        cause._tag === "OrchestratorDispatchError" &&
        "cause" in cause
          ? cause.cause
          : cause;
      const failure = makeProviderFailure({
        cause: failureCause,
        code: handoffUnsupported ? "context_handoff_unsupported" : "queued_start_failed",
        class: handoffUnsupported ? "validation_error" : "unknown",
      });
      const followup = yield* recordDeferredFollowup(
        {
          type: "run.updated",
          threadId,
          runId: queuedRun.id,
          ...(rootNode === undefined ? {} : { nodeId: rootNode.id }),
          providerInstanceId: queuedRun.providerInstanceId,
          occurredAt: now,
          payload: { ...queuedRun, status: "failed", queuePosition: null, completedAt: now },
        },
        projection.messages.find((message) => message.id === queuedRun.userMessageId),
      );
      const pendingSteer =
        queuedRun.steerTargetRunId === undefined
          ? null
          : yield* projectionStore.getTurnItem({
              threadId,
              itemId: idAllocator.derive.userTurnItem({ messageId: queuedRun.userMessageId }),
            });
      yield* writeSystemEvents([
        ...(attempt !== undefined && rootNode !== undefined
          ? [
              {
                type: "run-attempt.updated" as const,
                threadId,
                runId: queuedRun.id,
                nodeId: rootNode.id,
                providerInstanceId: queuedRun.providerInstanceId,
                occurredAt: now,
                payload: { ...attempt, status: "failed" as const, completedAt: now },
              },
            ]
          : []),
        ...(rootNode === undefined
          ? []
          : [
              {
                type: "node.updated" as const,
                threadId,
                runId: queuedRun.id,
                nodeId: rootNode.id,
                providerInstanceId: queuedRun.providerInstanceId,
                occurredAt: now,
                payload: { ...rootNode, status: "failed" as const, completedAt: now },
              },
            ]),
        ...(rootNode === undefined || providerThread === undefined
          ? []
          : [
              {
                type: "turn-item.updated" as const,
                threadId,
                runId: queuedRun.id,
                nodeId: rootNode.id,
                providerInstanceId: queuedRun.providerInstanceId,
                occurredAt: now,
                payload: {
                  id: idAllocator.derive.turnItemFromProviderItem({
                    driver: providerThread.driver,
                    nativeItemId: `queued-start-failure:${queuedRun.id}`,
                  }),
                  threadId,
                  runId: queuedRun.id,
                  nodeId: rootNode.id,
                  providerThreadId: providerThread.id,
                  providerTurnId: null,
                  nativeItemRef: null,
                  parentItemId: null,
                  ordinal: yield* nextTurnItemOrdinal(projection),
                  status: "failed" as const,
                  title: "Queued provider could not start",
                  startedAt: now,
                  completedAt: now,
                  updatedAt: now,
                  type: "error" as const,
                  failure,
                },
              },
            ]),
        ...followup,
        ...(pendingSteer?.type === "user_message" && pendingSteer.inputIntent === "pending_steer"
          ? [
              {
                type: "turn-item.updated" as const,
                threadId,
                runId: queuedRun.id,
                occurredAt: now,
                payload: {
                  ...pendingSteer,
                  runId: queuedRun.id,
                  nodeId: queuedRun.rootNodeId,
                  providerThreadId: queuedRun.providerThreadId,
                  ordinal: yield* nextTurnItemOrdinal(projection),
                  inputIntent: "turn_start" as const,
                  updatedAt: now,
                },
              },
              {
                type: "message.delivery.updated" as const,
                threadId,
                runId: queuedRun.id,
                occurredAt: now,
                payload: { messageId: queuedRun.userMessageId, delivery: "not_sent" as const },
              },
            ]
          : []),
      ]);
    });

  /** Every list the conversation keeps, the latest last, with the Run that kept it. */
  const keptSteps = Effect.fnUntraced(function* (threadId: ThreadId) {
    const { runs, turnItems } = yield* projectionStore
      .getThreadRecords(threadId, ["runs", "turnItems"], { turnItemTypes: ["todo_list"] })
      .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
    const kept = new Map(
      runs.flatMap((run) => (run.status === "rolled_back" ? [] : [[run.id, run]])),
    );
    return (
      turnItems
        .flatMap((list) => {
          if (list.type !== "todo_list" || list.runId === null) return [];
          const run = kept.get(list.runId);
          return run === undefined
            ? []
            : [{ run, list, workStartedAt: orchestrationV2RunWorkStartedAt(run) }];
        })
        // One Run can hold two lists when a provider keeps its own; items read in order.
        .toSorted((left, right) => left.run.ordinal - right.run.ordinal)
    );
  });

  /**
   * A list when work on it is left. A step only the end of its Run's reply finished counts as
   * left, since this work goes on with it; `reopened` then puts that Run's own record right.
   */
  const leftOf = (
    kept: { readonly run: OrchestrationV2Run; readonly list: TodoListItem } | undefined,
    now: DateTime.Utc,
  ) => {
    if (kept === undefined) return undefined;
    const list = { ...kept.list, steps: reopenSteps(kept.list.steps, now) };
    if (stepsFinished(list.steps)) return undefined;
    const reopened = kept.list.steps.some((step) => step.finishedByReply)
      ? stepListEvents(list, kept.run.providerInstanceId, now)
      : [];
    return { list, reopened };
  };

  /** A delegated task moves the step it does, wherever the conversation's work now stands. */
  const taskStepEvents = Effect.fnUntraced(function* (
    parentThreadId: ThreadId,
    task: OrchestrationV2Subagent,
    now: DateTime.Utc,
    reopens = false,
  ) {
    const { childThreadId } = task;
    if (childThreadId === null) return [];
    const latest = (yield* keptSteps(parentThreadId)).findLast(({ list }) =>
      list.steps.some((step) => step.task?.threadId === childThreadId),
    );
    if (latest === undefined) return [];
    const { run, list } = latest;
    const moved = followTask(
      list,
      {
        task: { taskId: task.id, threadId: childThreadId },
        status: stepStatusOfTask(task.status),
      },
      { reopens, live: hasLiveRun({ runs: [run] }) },
      now,
    );
    return moved === null ? [] : stepListEvents(moved, run.providerInstanceId, now);
  });

  /** The list a Run keeps itself, whichever provider runs it. */
  const stepsEvents = (
    run: OrchestrationV2Run,
    { goal, steps }: Pick<TodoListPlan, "goal" | "steps">,
    item: {
      readonly ordinal: number;
      readonly startedAt: DateTime.Utc;
      readonly continuesRunId: RunId | null | undefined;
    },
    now: DateTime.Utc,
  ) =>
    stepListEvents(
      {
        id: idAllocator.derive.runSignalTurnItem({ runId: run.id, signal: "steps" }),
        threadId: run.threadId,
        runId: run.id,
        nodeId: run.rootNodeId,
        providerThreadId: run.providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: item.ordinal,
        status: "completed",
        title: null,
        startedAt: item.startedAt,
        completedAt: now,
        updatedAt: now,
        type: "todo_list",
        planId: idAllocator.derive.runSteps({ runId: run.id }),
        ...(item.continuesRunId ? { continuesRunId: item.continuesRunId } : {}),
        ...(goal === undefined ? {} : { goal }),
        steps,
      },
      run.providerInstanceId,
      now,
    );

  /**
   * A wake carries on earlier work, so its Run opens with the list that work left unfinished
   * instead of showing none until the Agent touches it.
   */
  const continuedStepsEvents = Effect.fnUntraced(function* (
    run: OrchestrationV2Run,
    message: Pick<OrchestrationV2ConversationMessage, "delegatedCompletion">,
    ordinal: number,
    now: DateTime.Utc,
  ) {
    if (run.workStartedAt === undefined) return [];
    const unfinished = leftOf(
      listToContinue(yield* keptSteps(run.threadId), {
        workStartedAt: run.workStartedAt,
        taskIds: message.delegatedCompletion?.taskIds ?? [],
      }),
      now,
    );
    if (unfinished === undefined) return [];
    return [
      ...unfinished.reopened,
      ...stepsEvents(
        run,
        { ...unfinished.list, steps: startNextStep(unfinished.list.steps) },
        { ordinal, startedAt: now, continuesRunId: unfinished.list.runId },
        now,
      ),
    ];
  });

  const startNextQueuedRun = (
    threadId: ThreadId,
    options?: {
      readonly failedRunId?: RunId;
      readonly endedRunId?: RunId;
      readonly expectedRunId?: RunId;
      readonly selectedRunId?: RunId;
      readonly resumed?: boolean;
      readonly recordHoldOnly?: boolean;
    },
  ): Effect.Effect<void, OrchestratorV2Error> =>
    Effect.gen(function* () {
      if (yield* projectionStore.isExecutionPaused(threadId).pipe(Effect.orDie)) return;
      // Every terminal run checks the queue. Only a deliverable queued run
      // needs the transcript for provider handoff and legacy import context.
      if (yield* readExecutionHandoff(projectionStore, threadId)) return;
      if (
        !(yield* projectionStore.canStartQueuedRun(threadId, {
          ignoreSteers: true,
          ignoreHolds: true,
        }))
      )
        return;
      const queueHead = yield* projectionStore.getQueuedRunHead(threadId, options?.selectedRunId);
      if (
        queueHead === null ||
        (options?.expectedRunId !== undefined && queueHead.runId !== options.expectedRunId)
      )
        return;
      const projection = yield* projectionStore
        .getMessageDispatchProjection({
          threadId,
          messageId: MessageId.make(queueHead.userMessageId),
          runIds: [
            RunId.make(queueHead.runId),
            ...(options?.failedRunId === undefined ? [] : [options.failedRunId]),
            ...(options?.endedRunId === undefined ? [] : [options.endedRunId]),
          ],
          taskIds: [],
        })
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));

      if (
        projection.thread.archivedAt !== null ||
        projection.thread.deletedAt !== null ||
        projection.runs.some(isBlockingRun)
      ) {
        return;
      }

      // The limit already stopped this thread. Starting the queue would send
      // every waiting message and drop it from the queue as each one fails.
      const sessionError =
        projection.providerSessions
          .filter((session) => session.providerInstanceId === projection.thread.providerInstanceId)
          .toSorted(
            (left, right) =>
              DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt),
          )[0]?.lastError ?? null;
      if (usageLimitBlockedRun(projection.runs, projection.turnItems, sessionError) !== null) {
        return;
      }
      const queuedRun = projection.runs.find(
        (run) => run.id === queueHead.runId && run.status === "queued",
      );
      if (queuedRun === undefined) return;
      if (queuedRun.steerTargetRunId !== undefined) {
        const opening = yield* projectionStore.getRunMessage(threadId, queuedRun.steerTargetRunId);
        const target = projection.runs.find((run) => run.id === queuedRun.steerTargetRunId);
        if (
          opening?.delivery === "not_sent" ||
          ((target?.status === "failed" || target?.status === "cancelled") &&
            !projection.providerTurns.some((turn) => turn.runAttemptId === target.activeAttemptId))
        ) {
          const command = {
            type: "queued-run.cancel-internal",
            commandId: CommandId.make(`command:unbound-steer:${queuedRun.id}`),
            threadId,
            runId: queuedRun.id,
          } as const;
          const events = yield* Ref.make<Array<OrchestrationV2DomainEvent>>([]);
          yield* cancelQueuedRun(command, events, queuedRun, projection);
          yield* eventSink
            .write({ commandId: command.commandId, events: yield* Ref.get(events) })
            .pipe(mapDispatchError(command));
          return yield* startNextQueuedRun(threadId, options);
        }
      } else if (options?.selectedRunId === undefined && hasHeldQueue(projection.runs)) {
        return;
      }
      // A provider that just failed will likely fail the next message too.
      // Hold the queue so the user decides when to resume it. Validation
      // failures (setup, unsupported handoff) belong to that message alone,
      // and a message queued for another provider is how users recover.
      // A message queued behind a worktree that was cancelled or never created
      // would run in the project checkout instead, so it waits for the user.
      const failedRun = latestExecutedRun(projection.runs);
      const failureClass =
        failedRun?.status === "failed" &&
        options?.resumed !== true &&
        (options?.failedRunId === undefined || failedRun.id === options.failedRunId)
          ? latestRootProviderFailure(failedRun, projection.turnItems)?.class
          : undefined;
      const worktreeMissing =
        failedRun?.id === options?.endedRunId &&
        failedRun?.workspacePreparation?.type === "worktree" &&
        projection.thread.worktreePath === null;
      // A host can retain the configuration captured by already-admitted work
      // while disabling new requests. Standalone project policy still applies.
      const settings = yield* (
        serverSettings.getAdmittedWorkSettings ?? serverSettings.getSettings
      ).pipe(Effect.orDie);
      const projectOverride =
        settings.projectSettingsOverrides[projection.thread.projectId]?.providerInstances?.[
          queuedRun.providerInstanceId
        ]?.enabled;
      const machineInstance = Object.hasOwn(
        settings.providerInstances,
        queuedRun.providerInstanceId,
      )
        ? settings.providerInstances[queuedRun.providerInstanceId]
        : undefined;
      const instanceDisabledForProject =
        projectOverride !== undefined
          ? !projectOverride
          : machineInstance !== undefined && !resolveProviderInstanceEnabled(machineInstance);
      if (
        worktreeMissing ||
        instanceDisabledForProject ||
        (failureClass !== undefined &&
          failureClass !== "validation_error" &&
          failedRun?.providerInstanceId === queuedRun.providerInstanceId)
      ) {
        const now = yield* DateTime.now;
        const queuedRecords = yield* projectionStore
          .getThreadRecords(threadId, ["runs"], { runStatuses: ["queued"] })
          .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
        yield* writeSystemEvents(
          queuedRecords.runs
            .filter((run) => run.steerTargetRunId === undefined)
            .map((run) => ({
              type: "run.updated" as const,
              threadId,
              runId: run.id,
              providerInstanceId: run.providerInstanceId,
              occurredAt: now,
              payload: { ...run, queueHeld: true },
            })),
        );
        if (
          queuedRun.steerTargetRunId === undefined ||
          worktreeMissing ||
          instanceDisabledForProject
        )
          return;
      }
      if (options?.recordHoldOnly) return;
      if (
        options?.selectedRunId === undefined &&
        !(yield* projectionStore.canStartQueuedRun(threadId, {
          ignoreHolds: queuedRun.steerTargetRunId !== undefined,
        }))
      )
        return;
      const rootNodeId = queuedRun.rootNodeId;
      const attemptId = queuedRun.activeAttemptId;
      const providerThreadId = queuedRun.providerThreadId;
      if (rootNodeId === null || attemptId === null || providerThreadId === null) {
        return yield* new OrchestratorDispatchError({
          commandId: CommandId.make(`command:system:start-queued:${queuedRun.id}`),
          commandType: "message.dispatch",
          cause: `Queued run ${queuedRun.id} is missing execution identity.`,
        });
      }
      // A paused Run keeps its identity; each replacement attempt needs its own start and admission.
      const commandId = CommandId.make(`command:system:start-queued:${queuedRun.id}:${attemptId}`);

      const rootNode = projection.nodes.find((candidate) => candidate.id === rootNodeId);
      const attempt = projection.attempts.find((candidate) => candidate.id === attemptId);
      const queuedMessage = projection.messages.find(
        (candidate) => candidate.id === queuedRun.userMessageId,
      );
      if (queuedMessage?.delegatedQuestion !== undefined) {
        const { taskId, requestId } = queuedMessage.delegatedQuestion;
        const parent = yield* projectionStore
          .getThreadRecords(threadId, ["subagents"], { subagentIds: [taskId] })
          .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
        const task = parent.subagents.find((task) => task.id === taskId);
        const request =
          task?.childThreadId == null
            ? undefined
            : yield* projectionStore
                .getRuntimeRequest(task.childThreadId, requestId)
                .pipe(
                  Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })),
                );
        if (request?.status === "pending" && task?.unconfirmedQuestionIds?.includes(requestId))
          return;
        if (request?.status !== "pending" || task?.receivedQuestionIds?.includes(requestId)) {
          const events = yield* Ref.make<Array<OrchestrationV2DomainEvent>>([]);
          yield* dispatchQueuedRunCancel(
            { type: "queued-run.cancel-internal", commandId, threadId, runId: queuedRun.id },
            events,
          );
          yield* eventSink
            .write({ commandId, events: yield* Ref.get(events) })
            .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
          return yield* startNextQueuedRun(threadId, options);
        }
      }
      const existingUserItem = projection.turnItems.find(
        (
          candidate,
        ): candidate is Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }> =>
          candidate.type === "user_message" && candidate.messageId === queuedRun.userMessageId,
      );
      const queuedProviderThread = projection.providerThreads.find(
        (candidate) => candidate.id === providerThreadId,
      );
      const storedCheckpointScope = projection.checkpointScopes.find(
        (scope) => scope.id === rootNode?.checkpointScopeId,
      );
      if (
        rootNode === undefined ||
        attempt === undefined ||
        queuedMessage === undefined ||
        queuedProviderThread === undefined ||
        (rootNode.checkpointScopeId !== null && storedCheckpointScope === undefined)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId,
          commandType: "message.dispatch",
          cause: `Queued run ${queuedRun.id} is missing projection state.`,
        });
      }

      const now = yield* DateTime.now;
      const selectionChanged = !modelSelectionsEqual(
        projection.thread.modelSelection,
        queuedRun.modelSelection,
      );
      const switchPlan = selectionChanged
        ? yield* providerSwitchService
            .plan({ projection, targetModelSelection: queuedRun.modelSelection })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestratorDispatchError({
                    commandId,
                    commandType: "message.dispatch",
                    cause,
                  }),
              ),
            )
        : null;
      const activeProviderThread = projection.providerThreads.find(
        (candidate) =>
          candidate.id === projection.thread.activeProviderThreadId &&
          candidate.status !== "closed",
      );
      const canResumeAcrossInstances =
        switchPlan?.instanceChanged === true &&
        switchPlan.transition.type === "restart_and_resume" &&
        activeProviderThread !== undefined &&
        activeProviderThread.nativeThreadRef !== null;
      const deliveryProviderThread =
        canResumeAcrossInstances && activeProviderThread !== undefined
          ? {
              ...queuedProviderThread,
              nativeThreadRef: activeProviderThread.nativeThreadRef,
              nativeConversationHeadRef: activeProviderThread.nativeConversationHeadRef,
              nativeMetadata: activeProviderThread.nativeMetadata,
            }
          : queuedProviderThread;
      const targetAdapter = yield* providerAdapters.get(queuedRun.providerInstanceId).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorDispatchError({
              commandId,
              commandType: "message.dispatch",
              cause,
            }),
        ),
      );
      const targetCapabilities = yield* targetAdapter.getCapabilities().pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorDispatchError({
              commandId,
              commandType: "message.dispatch",
              cause,
            }),
        ),
      );
      const latestCompletedRun = projection.runs.findLast((run) => run.status === "completed");
      const latestHandoffRun = projection.runs.findLast(isHandoffSourceRun);
      const targetLastCompletedRun = yield* projectionStore
        .getLastDeliveredRun(threadId, queuedProviderThread.id)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
      const needsFullContext = deliveryProviderThread.nativeThreadRef === null;
      const coveredHistory =
        canResumeAcrossInstances ||
        latestHandoffRun === undefined ||
        (targetLastCompletedRun?.ordinal ?? 0) >= latestHandoffRun.ordinal
          ? null
          : yield* readHandoffHistory(threadId, {
              scope: "conversation",
              runOrdinalFrom: (targetLastCompletedRun?.ordinal ?? 0) + 1,
              runOrdinalTo: latestHandoffRun.ordinal,
              runStatuses: ["completed", "failed", "interrupted"],
              includeImported:
                needsFullContext &&
                latestCompletedRun !== undefined &&
                hasImportedThreadHistory(projection.thread.historyOrigin),
            });
      const legacyImportHistory =
        hasImportedThreadHistory(projection.thread.historyOrigin) &&
        latestCompletedRun === undefined
          ? yield* readHandoffHistory(threadId, {
              scope: "local",
              runIds: [],
              includeImported: true,
              includeConversationSummary: true,
            })
          : null;
      const handoffStrategy = needsFullContext
        ? ("full_thread_summary" as const)
        : ("delta_since_target_last_seen" as const);
      const transferId =
        coveredHistory === null || coveredHistory.sourceRunCount === 0
          ? null
          : yield* idAllocator.allocate
              .contextTransfer({
                sourceThreadId: threadId,
                targetThreadId: threadId,
                type: "provider_handoff",
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestratorDispatchError({
                      commandId,
                      commandType: "message.dispatch",
                      cause,
                    }),
                ),
              );
      if (transferId !== null) {
        yield* commandPolicy.ensureContextHandoff({
          commandId,
          threadId,
          providerInstanceId: queuedRun.providerInstanceId,
          capabilities: targetCapabilities,
          strategy: needsFullContext ? "full_thread_summary" : "delta_context",
        });
      }
      const handoff =
        transferId === null || latestHandoffRun === undefined
          ? null
          : yield* contextHandoffService
              .prepareProviderHandoff({
                threadId,
                targetRunId: queuedRun.id,
                transferId,
                fromProviderThreadIds: coveredHistory!.fromProviderThreadIds,
                toProviderThreadId: queuedProviderThread.id,
                fromProviderInstanceId: latestHandoffRun.providerInstanceId,
                toProviderInstanceId: queuedRun.providerInstanceId,
                coveredRunOrdinals: coveredHistory!.coveredRunOrdinals,
                strategy: handoffStrategy,
                items: [],
                preparedHistory: coveredHistory!,
                createdAt: now,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestratorDispatchError({
                      commandId,
                      commandType: "message.dispatch",
                      cause,
                    }),
                ),
              );
      const legacyImportRecoveryHandoff =
        latestCompletedRun === undefined &&
        needsFullContext &&
        (legacyImportHistory?.sourceItemCount ?? 0) > 0
          ? yield* contextHandoffService
              .prepareLegacyImport({
                threadId,
                targetRunId: queuedRun.id,
                toProviderThreadId: queuedProviderThread.id,
                toProviderInstanceId: queuedRun.providerInstanceId,
                items: [],
                preparedHistory: legacyImportHistory!,
                createdAt: now,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestratorDispatchError({
                      commandId,
                      commandType: "message.dispatch",
                      cause,
                    }),
                ),
              )
          : null;
      const activeHandoff = handoff ?? legacyImportRecoveryHandoff;
      const checkpointScope =
        storedCheckpointScope ??
        (yield* runtimePolicy
          .resolve({ thread: projection.thread, modelSelection: queuedRun.modelSelection })
          .pipe(
            Effect.flatMap((resolvedRuntimePolicy) =>
              checkpointService.prepareRootRunScope({
                threadId,
                runId: queuedRun.id,
                rootNodeId: rootNode.id,
                providerThreadId: queuedProviderThread.id,
                cwd: resolvedRuntimePolicy.cwd ?? projection.thread.worktreePath ?? process.cwd(),
                createdAt: now,
              }),
            ),
            Effect.mapError(
              (cause) =>
                new OrchestratorDispatchError({
                  commandId,
                  commandType: "message.dispatch",
                  cause,
                }),
            ),
          ));
      const providerSessionId =
        (!canResumeAcrossInstances &&
        queuedProviderThread.providerSessionId !== null &&
        !switchPlan?.releaseProviderSessionIds.includes(queuedProviderThread.providerSessionId)
          ? queuedProviderThread.providerSessionId
          : null) ??
        (yield* providerAdapters.get(queuedRun.providerInstanceId).pipe(
          Effect.flatMap((adapter) =>
            providerSessionIdFor({
              adapter,
              providerInstanceId: queuedRun.providerInstanceId,
              threadId,
            }),
          ),
          Effect.mapError(
            (cause) =>
              new OrchestratorDispatchError({
                commandId,
                commandType: "message.dispatch",
                cause,
              }),
          ),
        ));
      const providerThread: OrchestrationV2ProviderThread = {
        ...deliveryProviderThread,
        providerSessionId,
        status: "not_loaded",
        firstRunOrdinal: queuedProviderThread.firstRunOrdinal ?? queuedRun.ordinal,
        lastRunOrdinal: queuedRun.ordinal,
        handoffIds: appendContextHandoffId(
          appendContextHandoffId(queuedProviderThread.handoffIds, handoff?.id ?? null),
          legacyImportRecoveryHandoff?.id ?? null,
        ),
        updatedAt: now,
      };
      const startingRun: OrchestrationV2Run = {
        ...queuedRun,
        status: "starting",
        queuePosition: null,
        startedAt: null,
        contextHandoffId: activeHandoff?.id ?? null,
        ...wakeWorkStartedAt(projection.runs, {
          notification: queuedMessage.notification,
          delegatedCompletion: queuedMessage.delegatedCompletion,
          ...(queuedRun.continuationOfRunId === undefined
            ? {}
            : { continuationOfRunId: queuedRun.continuationOfRunId }),
          restartContinuationOfRunId: queuedRun.restartContinuationOfRunId,
        }),
      };
      const userTurnItem: OrchestrationV2TurnItem = {
        ...(existingUserItem ?? {
          id: idAllocator.derive.userTurnItem({ messageId: queuedMessage.id }),
          threadId,
          runId: queuedRun.id,
          nodeId: rootNodeId,
          providerThreadId: queuedProviderThread.id,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          status: "completed",
          title: null,
          type: "user_message",
          messageId: queuedMessage.id,
          text: queuedMessage.text,
          attachments: queuedMessage.attachments,
          ...(queuedMessage.context ? { context: queuedMessage.context } : {}),
          createdBy: queuedMessage.createdBy,
          creationSource: queuedMessage.creationSource,
          ...(queuedMessage.scheduledTaskId === undefined
            ? {}
            : { scheduledTaskId: queuedMessage.scheduledTaskId }),
          ...(queuedMessage.senderThreadId === undefined
            ? {}
            : { senderThreadId: queuedMessage.senderThreadId }),
          ...(queuedMessage.respondedBy === undefined
            ? {}
            : { respondedBy: queuedMessage.respondedBy }),
          ...(queuedMessage.questionReplies === undefined
            ? {}
            : { questionReplies: queuedMessage.questionReplies }),
          ...(queuedMessage.mods === undefined ? {} : { mods: queuedMessage.mods }),
        }),
        runId: queuedRun.id,
        nodeId: rootNodeId,
        providerThreadId: queuedProviderThread.id,
        providerTurnId: null,
        nativeItemRef: null,
        ordinal: yield* nextTurnItemOrdinal(projection),
        inputIntent: queuedRun.steerTargetRunId === undefined ? "queued_turn" : "turn_start",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      };
      const handoffTurnItem: OrchestrationV2TurnItem | null =
        activeHandoff === null
          ? null
          : {
              id: idAllocator.derive.runSignalTurnItem({
                runId: queuedRun.id,
                signal: `context-handoff:${activeHandoff.id}`,
              }),
              threadId,
              runId: queuedRun.id,
              nodeId: rootNodeId,
              providerThreadId: queuedProviderThread.id,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: queuedRun.ordinal * 100 - 1,
              status: "completed",
              title: handoff === null ? "Imported context" : "Provider handoff",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "handoff",
              contextHandoffId: activeHandoff.id,
              fromProviderThreadIds: activeHandoff.fromProviderThreadIds,
              toProviderThreadId: activeHandoff.toProviderThreadId,
              fromProviderInstanceIds: Array.from(
                new Set(
                  (coveredHistory?.sourceSelections ?? []).map(
                    (selection) => selection.providerInstanceId,
                  ),
                ),
              ),
              toProviderInstanceId: queuedRun.providerInstanceId,
              fromModelSelections: Array.from(
                new Map(
                  (coveredHistory?.sourceSelections ?? []).map((run) => [
                    `${run.modelSelection.instanceId}\0${run.modelSelection.model}`,
                    run.modelSelection,
                  ]),
                ).values(),
              ),
              toModel: queuedRun.modelSelection.model,
              strategy: activeHandoff.strategy,
              summary: activeHandoff.summaryText,
            };
      const checkpointEvents: ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">> =
        storedCheckpointScope === undefined
          ? [
              {
                type: "checkpoint-scope.created",
                threadId,
                runId: queuedRun.id,
                nodeId: rootNode.id,
                providerInstanceId: queuedRun.providerInstanceId,
                occurredAt: now,
                payload: checkpointScope,
              },
              {
                type: "node.updated",
                threadId,
                runId: queuedRun.id,
                nodeId: rootNode.id,
                providerInstanceId: queuedRun.providerInstanceId,
                occurredAt: now,
                payload: { ...rootNode, checkpointScopeId: checkpointScope.id },
              },
            ]
          : [];
      const sessionsToDetach = projection.providerSessions.filter(
        (session) =>
          switchPlan?.releaseProviderSessionIds.includes(session.id) &&
          session.status !== "stopped" &&
          session.status !== "error",
      );
      const followup = yield* recordDeferredFollowup(
        {
          type: "run.updated",
          threadId,
          runId: queuedRun.id,
          nodeId: rootNodeId,
          providerInstanceId: queuedRun.providerInstanceId,
          occurredAt: now,
          payload: startingRun,
        },
        queuedMessage,
      );
      const steps = yield* continuedStepsEvents(
        startingRun,
        queuedMessage,
        userTurnItem.ordinal + 1,
        now,
      );
      const timing = yield* MessageDeliveryTiming;
      timing?.markQueued(threadId, queuedMessage.id);
      const dismissals =
        existingUserItem && existingUserItem.inputIntent !== "pending_steer"
          ? []
          : yield* messageQuestionDismissals(commandId, queuedMessage);
      yield* writeSystemEvents(
        [
          ...dismissals,
          ...(selectionChanged
            ? [
                {
                  type:
                    queuedRun.providerInstanceId === projection.thread.providerInstanceId
                      ? ("thread.model-selection-updated" as const)
                      : ("thread.provider-switched" as const),
                  threadId,
                  providerInstanceId: queuedRun.providerInstanceId,
                  occurredAt: now,
                  payload: {
                    ...projection.thread,
                    providerInstanceId: queuedRun.providerInstanceId,
                    modelSelection: queuedRun.modelSelection,
                    updatedAt: now,
                  },
                },
              ]
            : []),
          ...(queuedRun.interactionMode !== undefined &&
          queuedRun.interactionMode !== projection.thread.interactionMode
            ? [
                {
                  type: "thread.interaction-mode-updated" as const,
                  threadId,
                  providerInstanceId: queuedRun.providerInstanceId,
                  occurredAt: now,
                  payload: {
                    ...projection.thread,
                    providerInstanceId: queuedRun.providerInstanceId,
                    modelSelection: queuedRun.modelSelection,
                    interactionMode: queuedRun.interactionMode,
                    updatedAt: now,
                  },
                },
              ]
            : []),
          ...(handoff === null || transferId === null || latestHandoffRun === undefined
            ? []
            : [
                {
                  type: "context-transfer.created" as const,
                  threadId,
                  runId: queuedRun.id,
                  providerInstanceId: queuedRun.providerInstanceId,
                  occurredAt: now,
                  payload: {
                    id: transferId,
                    type: "provider_handoff" as const,
                    sourceThreadId: threadId,
                    targetThreadId: threadId,
                    sourcePoint: contextSourcePointForRun(projection, latestHandoffRun),
                    basePoint:
                      needsFullContext || targetLastCompletedRun === null
                        ? null
                        : contextSourcePointForRun(projection, targetLastCompletedRun),
                    sourceProviderInstanceId: latestHandoffRun.providerInstanceId,
                    targetProviderInstanceId: queuedRun.providerInstanceId,
                    targetRunId: queuedRun.id,
                    status: "consumed" as const,
                    resolution: {
                      strategy: needsFullContext
                        ? ("portable_context" as const)
                        : ("delta_context" as const),
                      contextHandoffId: handoff.id,
                    },
                    createdBy: queuedMessage.createdBy,
                    error: null,
                    createdAt: now,
                    updatedAt: now,
                    consumedAt: now,
                  },
                },
                {
                  type: "context-handoff.updated" as const,
                  threadId,
                  runId: queuedRun.id,
                  providerInstanceId: queuedRun.providerInstanceId,
                  occurredAt: now,
                  payload: handoff,
                },
              ]),
          ...(legacyImportRecoveryHandoff === null
            ? []
            : [
                {
                  type: "context-handoff.updated" as const,
                  threadId,
                  runId: queuedRun.id,
                  providerInstanceId: queuedRun.providerInstanceId,
                  occurredAt: now,
                  payload: legacyImportRecoveryHandoff,
                },
              ]),
          ...(handoffTurnItem === null
            ? []
            : [
                {
                  type: "turn-item.updated" as const,
                  threadId,
                  runId: queuedRun.id,
                  nodeId: rootNodeId,
                  providerInstanceId: queuedRun.providerInstanceId,
                  occurredAt: now,
                  payload: handoffTurnItem,
                },
              ]),
          ...sessionsToDetach.map((session) => ({
            type: "provider-session.detached" as const,
            threadId,
            driver: session.driver,
            providerInstanceId: session.providerInstanceId,
            occurredAt: now,
            payload: {
              providerSessionId: session.id,
              detachedAt: now,
              reason: "Provider or model selection changed.",
            },
          })),
          ...checkpointEvents,
          {
            type: "provider-thread.updated",
            threadId,
            providerInstanceId: queuedRun.providerInstanceId,
            occurredAt: now,
            payload: providerThread,
          },
          {
            type: "turn-item.updated",
            threadId,
            runId: queuedRun.id,
            nodeId: rootNodeId,
            providerInstanceId: queuedRun.providerInstanceId,
            occurredAt: now,
            payload: notificationTurnItem(userTurnItem, queuedMessage, projection.subagents),
          },
          ...steps,
          ...followup,
        ],
        [
          ...sessionsToDetach.map((session) => ({
            id: `effect:${commandId}:provider-session.detach:${session.id}`,
            commandId,
            threadId,
            request: {
              type: "provider-session.detach" as const,
              providerSessionId: session.id,
              detail: "Provider or model selection changed.",
            },
          })),
          {
            id: `effect:${commandId}:provider-turn.start:${queuedRun.id}`,
            commandId,
            threadId,
            request: { type: "provider-turn.start", runId: queuedRun.id },
          },
        ],
      );
    }).pipe(
      Effect.catch((cause) =>
        readExecutionHandoff(projectionStore, threadId).pipe(
          Effect.flatMap((hold) => (hold ? Effect.void : failQueuedRunStart(threadId, cause))),
        ),
      ),
      Effect.mapError((cause) =>
        Schema.is(OrchestratorV2Error)(cause)
          ? cause
          : new OrchestratorProjectionError({ threadId, cause }),
      ),
    );

  // A queued Steer can become a separate delegated turn at start. Use the
  // same parent-before-child lock order as normal delegated message intake.
  const withQueuedRunStartLock = <A, E, R>(threadId: ThreadId, effect: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const parent = yield* appOwnedSubagentParentThreadId(threadId).pipe(
        Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })),
      );
      const start = threadDispatch.withLock(threadId, effect);
      return yield* parent === undefined ? start : threadDispatch.withLock(parent, start);
    });

  const resumeQueuedRuns = Effect.gen(function* () {
    const threadIds = yield* projectionStore.getRecoveryThreadIds("queued-runs");
    let resumed = 0;
    for (const threadId of threadIds) {
      const resumedThread = yield* Effect.gen(function* () {
        if (!(yield* projectionStore.canStartQueuedRun(threadId))) return false;
        yield* withQueuedRunStartLock(threadId, startNextQueuedRun(threadId));
        return true;
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Failed to resume queued V2 run after recovery", {
            threadId,
            cause,
          }).pipe(Effect.as(false)),
        ),
      );
      if (resumedThread) {
        resumed += 1;
      }
    }
    return resumed;
  }).pipe(
    Effect.mapError(
      (cause) =>
        new OrchestratorDispatchError({
          commandId: CommandId.make("command:system:resume-queued-runs"),
          commandType: "message.dispatch",
          cause,
        }),
    ),
  );

  const dispatchDelegatedTaskCompletionDeliveryResolution = (
    command: Extract<
      OrchestrationV2Command,
      {
        readonly type:
          | "delegated_task.completion-delivery.acknowledge"
          | "delegated_task.completion-delivery.dispose";
      }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) =>
    Effect.gen(function* () {
      const projection = yield* projectionStore
        .getThreadRecords(
          command.parentThreadId,
          ["subagents", "runs", "messages", "nodes", "attempts", "turnItems"],
          { turnItemTypes: [], messageRoles: ["user"] },
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorProjectionError({
                threadId: command.parentThreadId,
                cause,
              }),
          ),
        );
      const task = projection.subagents.find(
        (candidate) => candidate.id === command.taskId && candidate.origin === "app_owned",
      );
      if (task === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Delegated task ${command.taskId} is not an app-owned task of thread ${command.parentThreadId}.`,
        });
      }
      const state =
        command.type === "delegated_task.completion-delivery.acknowledge"
          ? "acknowledged"
          : "disposed";
      const now = yield* DateTime.now;
      const emitEvent = emit(events, command);
      // task_status and session reads use distinct command IDs, so two
      // valid observations can race after their read preflight. Re-emit the
      // existing task row so the second dispatch is a successful idempotent
      // no-op rather than "already acknowledged/disposed" or empty-events.
      if (
        task.completionDelivery?.state === state ||
        (command.type === "delegated_task.completion-delivery.acknowledge" &&
          task.completionDelivery?.state === "disposed")
      ) {
        yield* emitEvent({
          type: "subagent.updated",
          threadId: command.parentThreadId,
          ...(task.runId === null ? {} : { runId: task.runId }),
          nodeId: task.id,
          driver: task.driver,
          providerInstanceId: task.providerInstanceId,
          occurredAt: now,
          payload: task,
        });
        return;
      }
      const updatedTask: OrchestrationV2Subagent = {
        ...task,
        completionDelivery: {
          state,
          observedByRunId:
            command.type === "delegated_task.completion-delivery.acknowledge"
              ? command.observedByRunId
              : null,
        },
        updatedAt: now,
      };
      yield* emitEvent({
        type: "subagent.updated",
        threadId: command.parentThreadId,
        ...(task.runId === null ? {} : { runId: task.runId }),
        nodeId: task.id,
        driver: task.driver,
        providerInstanceId: task.providerInstanceId,
        occurredAt: now,
        payload: updatedTask,
      });

      const parentRun =
        task.runId === null
          ? undefined
          : projection.runs.find((candidate) => candidate.id === task.runId);
      const cohort = parentRun?.delegatedCompletion;
      const delivery = cohort?.delivery;
      if (
        parentRun === undefined ||
        cohort === undefined ||
        delivery === null ||
        delivery === undefined
      ) {
        return;
      }
      if (!delivery.taskIds.includes(task.id)) {
        return;
      }

      const remainingTaskIds = delivery.taskIds.filter((taskId) => taskId !== task.id);
      const deliveryRun = completionDeliveryRun(projection, delivery);
      const clearDelivery =
        remainingTaskIds.length === 0 &&
        (deliveryRun === undefined || deliveryRun.status === "queued");
      const updatedCohort: OrchestrationV2DelegatedCompletionCohort = {
        ...cohort,
        delivery: clearDelivery
          ? null
          : {
              ...delivery,
              taskIds: remainingTaskIds,
            },
      };
      yield* emitEvent({
        type: "run.updated",
        threadId: command.parentThreadId,
        runId: parentRun.id,
        ...(parentRun.rootNodeId === null ? {} : { nodeId: parentRun.rootNodeId }),
        providerInstanceId: parentRun.providerInstanceId,
        occurredAt: now,
        payload: {
          ...parentRun,
          delegatedCompletion: updatedCohort,
        },
      });

      if (deliveryRun?.status === "queued") {
        if (remainingTaskIds.length === 0) {
          yield* emitQueuedRunCancellation({
            command,
            events,
            projection,
            run: deliveryRun,
            now,
          });
          return parentRun.id;
        }
        const message = completionDeliveryMessage(projection, delivery);
        if (message !== undefined) {
          const wake = delegatedCompletionWakeDetail(remainingTaskIds, projection.subagents);
          yield* emitEvent({
            type: "message.updated",
            threadId: command.parentThreadId,
            runId: deliveryRun.id,
            ...(deliveryRun.rootNodeId === null ? {} : { nodeId: deliveryRun.rootNodeId }),
            providerInstanceId: deliveryRun.providerInstanceId,
            occurredAt: now,
            payload: {
              ...message,
              text: wake.text,
              delegatedCompletion: {
                parentRunId: parentRun.id,
                generation: delivery.generation,
                taskIds: remainingTaskIds,
                inlinedResults: wake.inlinedResults,
              },
              updatedAt: now,
            },
          });
        }
      }
      return parentRun.id;
    });

  const disposeDelegatedCompletionCohort = (input: {
    readonly command: OrchestrationV2ServerCommand;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      "runs" | "subagents" | "messages" | "nodes" | "attempts"
    >;
    readonly parentRunId: RunId;
    readonly disposition: "stopped" | "disposed";
    readonly now: DateTime.Utc;
    readonly cancelQueuedDelivery?: boolean;
  }) =>
    Effect.gen(function* () {
      const parentRun = input.projection.runs.find(
        (candidate) => candidate.id === input.parentRunId,
      );
      if (parentRun === undefined) {
        return;
      }
      const cohort = parentRun.delegatedCompletion;
      const tasks = input.projection.subagents.filter(
        (candidate) => candidate.origin === "app_owned" && candidate.runId === input.parentRunId,
      );
      if (cohort === undefined && tasks.length === 0) {
        return;
      }
      const emitEvent = emit(input.events, input.command);
      const nextDisposition = cohort?.disposition === "disposed" ? "disposed" : input.disposition;
      const nextCohort = {
        disposition: nextDisposition,
        nextGeneration: cohort?.nextGeneration ?? 1,
        delivery: null,
      } as const;
      yield* emitEvent({
        type: "run.updated",
        threadId: parentRun.threadId,
        runId: parentRun.id,
        ...(parentRun.rootNodeId === null ? {} : { nodeId: parentRun.rootNodeId }),
        providerInstanceId: parentRun.providerInstanceId,
        occurredAt: input.now,
        payload: {
          ...parentRun,
          delegatedCompletion: nextCohort,
        },
      });
      for (const task of tasks) {
        if (
          task.completionDelivery?.state === "acknowledged" ||
          task.completionDelivery?.state === "delivered" ||
          task.completionDelivery?.state === "disposed"
        ) {
          continue;
        }
        yield* emitEvent({
          type: "subagent.updated",
          threadId: parentRun.threadId,
          ...(task.runId === null ? {} : { runId: task.runId }),
          nodeId: task.id,
          driver: task.driver,
          providerInstanceId: task.providerInstanceId,
          occurredAt: input.now,
          payload: {
            ...task,
            completionDelivery: {
              state: "disposed",
              observedByRunId: null,
            },
            updatedAt: input.now,
          },
        });
      }
      const deliveryRun = completionDeliveryRun(input.projection, cohort?.delivery ?? null);
      if (input.cancelQueuedDelivery !== false && deliveryRun?.status === "queued") {
        yield* emitQueuedRunCancellation({
          command: input.command,
          events: input.events,
          projection: input.projection,
          run: deliveryRun,
          now: input.now,
        });
      }
    });

  const disposeAllDelegatedCompletionCohorts = (input: {
    readonly command: OrchestrationV2Command;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      "runs" | "subagents" | "messages" | "nodes" | "attempts"
    >;
    readonly now: DateTime.Utc;
    readonly cancelQueuedDelivery?: boolean;
  }) =>
    Effect.forEach(
      Array.from(
        new Set([
          ...input.projection.runs
            .filter((run) => run.delegatedCompletion !== undefined)
            .map((run) => run.id),
          ...input.projection.subagents
            .filter((task) => task.origin === "app_owned" && task.runId !== null)
            .map((task) => task.runId!),
        ]),
      ),
      (parentRunId) =>
        disposeDelegatedCompletionCohort({
          ...input,
          parentRunId,
          disposition: "disposed",
        }),
      { concurrency: 1, discard: true },
    );

  const dispatchThreadCreate = Effect.fn("orchestrationV2.dispatch.threadCreate")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "thread.create" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.command_id": command.commandId,
      "orchestration_v2.command_type": command.type,
      "orchestration_v2.thread_id": command.threadId,
      "orchestration_v2.driver": command.modelSelection.instanceId,
    });
    if (command.systemPrompt !== undefined)
      yield* providerAdapters
        .get(command.modelSelection.instanceId)
        .pipe(Effect.flatMap(requireSystemPromptSupport), mapDispatchError(command));

    const now = yield* DateTime.now;
    const emitEvent = emit(events, command);
    const thread: OrchestrationV2AppThread = {
      createdBy: command.createdBy,
      creationSource: command.creationSource,
      id: command.threadId,
      projectId: command.projectId,
      title: command.title,
      providerInstanceId: command.modelSelection.instanceId,
      modelSelection: command.modelSelection,
      runtimeMode: command.runtimeMode,
      interactionMode: command.interactionMode,
      branch: command.branch,
      worktreePath: command.worktreePath,
      ...(command.executionLocation === undefined
        ? {}
        : { executionLocation: command.executionLocation }),
      ...(command.systemPrompt === undefined ? {} : { systemPrompt: command.systemPrompt }),
      activeProviderThreadId: null,
      ...(command.importedNativeThread === undefined
        ? {}
        : { historyOrigin: "native_import" as const }),
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: command.threadId,
      },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      snoozedUntil: null,
      snoozedAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    };

    yield* emitEvent({
      type: "thread.created",
      threadId: command.threadId,
      providerInstanceId: command.modelSelection.instanceId,
      occurredAt: now,
      payload: thread,
    });
    if (command.importedNativeThread !== undefined) {
      yield* emitEvent({
        type: "provider-thread.updated",
        threadId: command.threadId,
        driver: command.importedNativeThread.ref.driver,
        providerInstanceId: command.modelSelection.instanceId,
        occurredAt: now,
        payload: {
          id: idAllocator.derive.providerThread({
            driver: command.importedNativeThread.ref.driver,
            providerInstanceId: command.modelSelection.instanceId,
            nativeThreadId: command.importedNativeThread.ref.nativeId,
          }),
          driver: command.importedNativeThread.ref.driver,
          providerInstanceId: command.modelSelection.instanceId,
          providerSessionId: null,
          appThreadId: command.threadId,
          ownerNodeId: null,
          nativeThreadRef: command.importedNativeThread.ref,
          nativeConversationHeadRef: null,
          status: "not_loaded",
          firstRunOrdinal: null,
          lastRunOrdinal: null,
          handoffIds: [],
          forkedFrom: null,
          contextUsage: null,
          nativeMetadata: command.importedNativeThread.metadata ?? null,
          createdAt: now,
          updatedAt: now,
        },
      });
    }
  });

  const dispatchThreadVisit = Effect.fn("orchestrationV2.dispatch.threadVisit")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "thread.visit" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const thread = yield* projectionStore
      .getThread(command.threadId)
      .pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
        ),
      );
    if (thread.deletedAt !== null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is deleted.`,
      });
    }
    const visitedAt = DateTime.make(command.visitedAt);
    if (Option.isNone(visitedAt)) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} visit time ${command.visitedAt} is not a valid timestamp.`,
      });
    }
    const movesForward =
      thread.lastVisitedAt === null ||
      DateTime.toEpochMillis(visitedAt.value) > DateTime.toEpochMillis(thread.lastVisitedAt);
    // Viewing a thread changes read state only. Loading its transcript (or
    // bumping updatedAt) makes a routine read receipt scale with its history.
    yield* emit(
      events,
      command,
    )({
      type: "thread.visited",
      threadId: command.threadId,
      providerInstanceId: thread.providerInstanceId,
      occurredAt: yield* DateTime.now,
      payload: movesForward ? { ...thread, lastVisitedAt: visitedAt.value } : thread,
    });
  });

  // Checked under the thread lock: the watch or the thread can change while the host is read.
  // The watch is recorded first so the wake's own thread events carry it.
  const dispatchPullRequestWatchSync = Effect.fn("orchestrationV2.dispatch.pullRequestWatchSync")(
    function* (
      command: Extract<
        OrchestrationV2ServerCommand,
        { readonly type: "thread.pull-request-watch.sync" }
      >,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
      effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    ) {
      const thread = yield* projectionStore
        .getThread(command.threadId)
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
          ),
        );
      const key = normalizeThreadPullRequestKey(command);
      const link = threadPullRequestsOf(thread).find(
        (candidate) =>
          candidate.source !== "stack-dismissed" && threadPullRequestKeysEqual(candidate, key),
      );
      // Same rule as a direct message.dispatch: a provider-native subagent takes no messages.
      const inactive =
        thread.archivedAt !== null ||
        thread.settledOverride === "settled" ||
        thread.settledAt !== null ||
        isProviderNativeSubagentThread(thread);
      if (link?.watch?.startedAt !== command.startedAt || (command.wake && inactive)) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "The pull request watch ended or its thread settled while it was read.",
        });
      }
      yield* dispatchThreadMutation(command, events, effects);
      if (command.wake === undefined) return;
      yield* dispatchMessage(
        {
          type: "message.dispatch",
          commandId: command.commandId,
          threadId: command.threadId,
          messageId: command.wake.messageId,
          text: command.wake.text,
          notification: command.wake.notification,
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
        },
        events,
        effects,
      );
    },
  );

  const dispatchThreadMutation = Effect.fn("orchestrationV2.dispatch.threadMutation")(function* (
    command: Extract<
      OrchestrationV2ServerCommand,
      {
        readonly type:
          | "thread.archive"
          | "thread.unarchive"
          | "thread.settle"
          | "thread.unsettle"
          | "thread.snooze"
          | "thread.unsnooze"
          | "thread.auto-settle.set"
          | "thread.pin"
          | "thread.unpin"
          | "thread.pin.reorder"
          | "thread.active.reorder"
          | "thread.mark-unread"
          | "thread.metadata.update"
          | "thread.pull-request.link"
          | "thread.pull-request.unlink"
          | "thread.pull-request-link.sync"
          | "thread.pull-request.watch"
          | "thread.pull-request-watch.sync"
          | "thread.pull-request.sync"
          | "thread.runtime-mode.set"
          | "thread.interaction-mode.set"
          | "thread.model-selection.set"
          | "provider.switch";
      }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) {
    const thread = yield* projectionStore.getThread(command.threadId).pipe(
      Effect.mapError(
        (cause) =>
          new OrchestratorProjectionError({
            threadId: command.threadId,
            cause,
          }),
      ),
    );
    if (thread.deletedAt !== null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is deleted.`,
      });
    }
    if (
      command.type === "thread.metadata.update" &&
      thread.executionHandoff?.operationId.startsWith(NATIVE_THREAD_IMPORT_OPERATION_PREFIX) &&
      (command.executionHandoff !== undefined ||
        command.worktreePath !== undefined ||
        command.projectId !== undefined)
    )
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause:
          "The conversation's Codex import must finish before changing its execution directory.",
      });
    if (command.type === "thread.metadata.update" && command.projectId !== undefined) {
      const target = yield* projects.get(command.projectId).pipe(mapDispatchError(command));
      if (thread.lineage.rootThreadId !== thread.id || Option.isNone(target))
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Project placement requires an execution root and an existing Project.",
        });
    }
    if (
      command.type === "thread.pull-request.watch" &&
      command.watching &&
      isProviderNativeSubagentThread(thread)
    ) {
      return yield* new OrchestratorSubagentThreadReadOnlyError({
        commandId: command.commandId,
        threadId: command.threadId,
      });
    }
    if (
      command.type === "thread.pull-request.watch" &&
      command.watching &&
      (thread.settledOverride === "settled" ||
        thread.settledAt !== null ||
        thread.archivedAt !== null)
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is settled or archived and cannot watch pull requests.`,
      });
    }
    // A subagent or delegated task reports to its parent thread, which owns the pull request.
    // Its own watch would wake it on every change of a PR it was not asked to babysit.
    if (
      command.type === "thread.pull-request.watch" &&
      command.watching &&
      thread.lineage.relationshipToParent === "subagent"
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is a subagent; its parent thread watches pull requests.`,
      });
    }
    // Only the agent's watch_pull_request links as "agent". A call that raced a Stop may land
    // after its run ended, so the latest run that executed decides. A user can still watch.
    if (
      command.type === "thread.pull-request.watch" &&
      command.watching &&
      command.link?.source === "agent"
    ) {
      const { runs } = yield* projectionStore
        .getThreadRecords(command.threadId, ["runs"])
        .pipe(mapDispatchError(command));
      const latest = latestExecutedRun(runs);
      if (latest !== null && (yield* stopReachedRun(command, command.threadId, latest.id))) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} was stopped.`,
        });
      }
    }
    if (
      command.type === "thread.metadata.update" &&
      command.expectedWorktreePath !== undefined &&
      command.expectedWorktreePath !== thread.worktreePath
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} worktree changed before the metadata update could be applied.`,
      });
    }
    if (
      command.type === "thread.metadata.update" &&
      command.expectedExecutionHandoffId !== undefined &&
      command.expectedExecutionHandoffId !== (thread.executionHandoff?.operationId ?? null)
    )
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "The execution location transaction changed.",
      });
    if (
      command.type === "thread.metadata.update" &&
      command.subagentsMayDelegate !== undefined &&
      thread.lineage.rootThreadId !== thread.id
    )
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Only a conversation's lead chooses whether its subagents may delegate.",
      });
    if (command.type === "thread.metadata.update" && command.expectedEmpty === true) {
      const records = yield* projectionStore
        .getThreadRecords(command.threadId, ["runs"])
        .pipe(mapDispatchError(command));
      const messageCount = yield* projectionStore
        .getMessageCount(command.threadId)
        .pipe(mapDispatchError(command));
      if (messageCount > 0 || records.runs.length > 0)
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} is no longer empty.`,
        });
    }
    if (command.type === "thread.archive" && thread.archivedAt !== null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is already archived.`,
      });
    }
    if (command.type === "thread.unarchive" && thread.archivedAt === null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is not archived.`,
      });
    }
    if (
      (command.type === "thread.settle" ||
        command.type === "thread.unsettle" ||
        command.type === "thread.snooze" ||
        command.type === "thread.unsnooze" ||
        command.type === "thread.auto-settle.set" ||
        command.type === "thread.pin" ||
        command.type === "thread.unpin" ||
        command.type === "thread.pin.reorder" ||
        command.type === "thread.active.reorder" ||
        command.type === "thread.pull-request.sync") &&
      thread.archivedAt !== null
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is archived.`,
      });
    }
    // Only pinned threads have a slot in the arranged order. Rejecting
    // (rather than silently pinning) keeps a raced reorder-after-unpin from
    // resurrecting a pin the user just cleared.
    if (command.type === "thread.pin.reorder" && thread.pinnedAt == null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is not pinned and cannot be reordered.`,
      });
    }
    if (
      command.type === "thread.active.reorder" &&
      (thread.pinnedAt != null || thread.settledOverride === "settled")
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is not active and cannot be reordered.`,
      });
    }
    if (command.type === "thread.pull-request.sync") {
      const project = yield* projects.get(command.projectId).pipe(mapDispatchError(command));
      const currentSequence = yield* eventSink.latestSequence({ threadId: command.threadId }).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorProjectionError({
              threadId: command.threadId,
              cause,
            }),
        ),
      );
      if (
        Option.isNone(project) ||
        project.value.deletedAt !== null ||
        project.value.workspaceRoot !== command.expected.workspaceRoot ||
        currentSequence > command.snapshotSequence ||
        thread.projectId !== command.projectId ||
        thread.branch !== command.expected.branch ||
        thread.worktreePath !== command.expected.worktreePath ||
        !threadPullRequestLinksEqual(
          thread.linkedPullRequest ?? null,
          command.expected.linkedPullRequest,
        ) ||
        !threadPullRequestLinksEqual(
          thread.branchPullRequest ?? null,
          command.expected.branchPullRequest,
        )
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} changed before pull request discovery.`,
        });
      }
    }
    if (command.type === "thread.settle") {
      const projection = yield* loadProjectionForCommand(
        command,
        ["runs", "runtimeRequests", "messages"],
        { turnItemTypes: [], messageRoles: ["user"] },
      );
      // Queued notification and delegated-completion runs only wake the agent.
      // They are not user messages and are hidden from the queue UI, so they
      // must not block settling; they are cancelled below instead.
      const automaticQueuedRuns = projection.runs.filter(
        (run) => run.status === "queued" && isRuntimeDeliveryRun(projection, run),
      );
      const runningRunExists = projection.runs.some((run) =>
        ["preparing", "starting", "running", "waiting"].includes(run.status),
      );
      // Includes a queue held after a Stop, which otherwise shows no activity.
      const queuedMessageExists = projection.runs.some(
        (run) => run.status === "queued" && !automaticQueuedRuns.includes(run),
      );
      const pendingRequests = projection.runtimeRequests.filter(
        (request) => request.status === "pending",
      );
      const blockingRequestExists = pendingRequests.some(
        (request) => request.kind !== "user_input" || request.responseCapability.type !== "message",
      );
      // The reason is shown to the user, so it names what to clear first.
      const blocker = blockingRequestExists
        ? "is waiting on a question. Answer it before settling."
        : runningRunExists
          ? "is still running. Stop it before settling."
          : queuedMessageExists
            ? "has a queued message. Send it or remove it from the queue before settling."
            : null;
      if (blocker !== null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} ${blocker}`,
        });
      }

      // Message-capable async questions do not keep provider callbacks alive.
      // Resolve them in the settle transaction so a settled thread never has
      // an actionable question attached to it.
      for (const request of pendingRequests) {
        yield* dispatchRuntimeRequestRespond(
          {
            type: "runtime-request.respond",
            commandId: command.commandId,
            threadId: command.threadId,
            requestId: request.id,
            decision: "cancel",
          },
          events,
          effects,
        );
      }
      for (const run of automaticQueuedRuns) {
        yield* dispatchQueuedRunCancel(
          {
            type: "queued-run.cancel-internal",
            commandId: command.commandId,
            threadId: command.threadId,
            runId: run.id,
          },
          events,
        );
      }
    }

    if (command.type === "thread.model-selection.set" || command.type === "provider.switch") {
      const projection = yield* getProjectionWithPendingEvents(command.threadId, events);
      const recovering = projection.runs.find(
        (run) =>
          (run.status === "running" || run.status === "starting") && run.recovery !== undefined,
      );
      const message = projection.messages.find(
        (message) => message.id === recovering?.userMessageId,
      );
      if (recovering !== undefined && message !== undefined) {
        yield* dispatchSteerIntoRun({
          command,
          events,
          effects,
          projection,
          modelSelection: command.modelSelection,
          targetRunId: recovering.id,
          messageId: message.id,
          text: message.text,
          attachments: message.attachments,
          createdBy: message.createdBy,
          creationSource: message.creationSource,
          forceRestart: true,
          retainInput: true,
        });
        return;
      }
    }

    const needsProviderState =
      command.type === "thread.model-selection.set" ||
      command.type === "provider.switch" ||
      command.type === "thread.archive" ||
      command.type === "thread.settle" ||
      (command.type === "thread.metadata.update" &&
        command.worktreePath !== undefined &&
        command.worktreePath !== thread.worktreePath);
    const providerContext = needsProviderState
      ? yield* projectionStore
          .getThreadProviderContext(
            command.threadId,
            command.type === "thread.model-selection.set" || command.type === "provider.switch"
              ? command.modelSelection.instanceId
              : undefined,
          )
          .pipe(mapDispatchError(command))
      : null;
    const providerSwitchPlan =
      command.type === "thread.model-selection.set" || command.type === "provider.switch"
        ? yield* Effect.gen(function* () {
            yield* providerAdapters.get(command.modelSelection.instanceId).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestratorProviderAdapterError({
                    commandId: command.commandId,
                    providerInstanceId: command.modelSelection.instanceId,
                    cause,
                  }),
              ),
            );
            return yield* providerSwitchService
              .plan({
                projection: providerContext!,
                targetModelSelection: command.modelSelection,
              })
              .pipe(mapDispatchError(command));
          })
        : null;

    const now = yield* DateTime.now;
    let snoozedUntil: DateTime.Utc | null = null;
    if (command.type === "thread.snooze") {
      const projection = yield* loadProjectionForCommand(command, ["runs", "runtimeRequests"], {
        turnItemTypes: [],
      });
      const parsedSnoozedUntil = DateTime.make(command.snoozedUntil);
      if (
        Option.isNone(parsedSnoozedUntil) ||
        DateTime.toEpochMillis(parsedSnoozedUntil.value) <= DateTime.toEpochMillis(now)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} snooze wake time ${command.snoozedUntil} is not in the future.`,
        });
      }
      if (projection.runtimeRequests.some((request) => request.status === "pending")) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} has a pending question and cannot be snoozed.`,
        });
      }
      if (projection.runs.some((run) => run.status === "queued")) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} has a queued run and cannot be snoozed.`,
        });
      }
      snoozedUntil = parsedSnoozedUntil.value;
    }
    let markUnreadVisitedAt: DateTime.Utc | null = null;
    if (command.type === "thread.mark-unread") {
      const projection = yield* loadProjectionForCommand(command, ["runs"]);
      const latestRunCompletedAt = projection.runs.at(-1)?.completedAt ?? null;
      if (latestRunCompletedAt === null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} has no completed run to mark unread.`,
        });
      }
      markUnreadVisitedAt = DateTime.subtract(latestRunCompletedAt, { milliseconds: 1 });
    }
    const updatedThread: OrchestrationV2AppThread = (() => {
      switch (command.type) {
        case "thread.archive":
          // An archived thread takes no wakes, so its watches end like a settled thread's.
          return {
            ...thread,
            archivedAt: now,
            pullRequests: thread.pullRequests?.map((link) => withPullRequestWatch(link, undefined)),
            updatedAt: now,
          };
        case "thread.unarchive":
          return { ...thread, archivedAt: null, updatedAt: now };
        case "thread.settle": {
          // Settling is "I'm done with this": it clears a pin the same way it
          // parks the thread (mirrors the v1 decider's settle/pin exclusion).
          const wasPinned = thread.pinnedAt != null;
          const alreadySettled =
            thread.settledOverride === "settled" && thread.settledAt !== null && !wasPinned;
          return {
            ...thread,
            settledOverride: "settled",
            settledAt: alreadySettled ? thread.settledAt : (command.settledAt ?? now),
            pullRequests: thread.pullRequests?.map((link) => withPullRequestWatch(link, undefined)),
            unsettledAt: null,
            pinnedAt: null,
            pinOrderKey: null,
            activeOrderKey: null,
            updatedAt: alreadySettled ? thread.updatedAt : now,
          };
        }
        case "thread.unsettle": {
          const alreadyPinnedActive = thread.settledOverride === "active";
          return {
            ...thread,
            settledOverride: "active",
            settledAt: null,
            unsettledAt: alreadyPinnedActive ? (thread.unsettledAt ?? null) : now,
            updatedAt: alreadyPinnedActive ? thread.updatedAt : now,
          };
        }
        case "thread.snooze": {
          const sameWakeTime =
            thread.snoozedUntil != null &&
            snoozedUntil !== null &&
            DateTime.toEpochMillis(thread.snoozedUntil) === DateTime.toEpochMillis(snoozedUntil);
          const existingSnoozedAt = sameWakeTime ? (thread.snoozedAt ?? null) : null;
          return {
            ...thread,
            snoozedUntil,
            snoozedAt: existingSnoozedAt ?? now,
            updatedAt: existingSnoozedAt === null ? now : thread.updatedAt,
          };
        }
        case "thread.unsnooze": {
          const alreadyAwake = thread.snoozedUntil == null;
          return {
            ...thread,
            snoozedUntil: null,
            snoozedAt: null,
            lastSnoozeWakeAt: alreadyAwake ? thread.lastSnoozeWakeAt : now,
            updatedAt: alreadyAwake ? thread.updatedAt : now,
          };
        }
        case "thread.auto-settle.set": {
          const unchanged = command.enabled === (thread.autoSettleDisabledAt == null);
          return {
            ...thread,
            autoSettleDisabledAt: command.enabled ? null : (thread.autoSettleDisabledAt ?? now),
            updatedAt: unchanged ? thread.updatedAt : now,
          };
        }
        case "thread.pin": {
          // Pinning is a promotion: it clears the parked states rather than
          // silently outranking them — an explicit settle is un-settled and a
          // snooze's return ticket is spent (the thread is on top NOW).
          const alreadyPinned = thread.pinnedAt != null;
          const promotes = thread.settledOverride === "settled" || thread.snoozedUntil != null;
          return {
            ...thread,
            pinnedAt: alreadyPinned ? thread.pinnedAt : now,
            // A fresh pin takes the client's slot in the arranged order; on a
            // re-pin the existing key wins so raced duplicates cannot move a
            // thread the user already placed.
            ...(alreadyPinned || command.orderKey === undefined
              ? {}
              : { pinOrderKey: command.orderKey }),
            settledOverride:
              thread.settledOverride === "settled" ? "active" : thread.settledOverride,
            settledAt: thread.settledOverride === "settled" ? null : thread.settledAt,
            snoozedUntil: null,
            snoozedAt: null,
            lastSnoozeWakeAt: thread.snoozedUntil == null ? thread.lastSnoozeWakeAt : now,
            updatedAt: alreadyPinned && !promotes ? thread.updatedAt : now,
          };
        }
        case "thread.unpin": {
          const alreadyUnpinned = thread.pinnedAt == null;
          return {
            ...thread,
            pinnedAt: null,
            // Unpin clears the slot: re-pinning is "pin again", not "restore
            // an ancient position".
            pinOrderKey: null,
            updatedAt: alreadyUnpinned ? thread.updatedAt : now,
          };
        }
        case "thread.pin.reorder": {
          // Idempotent by re-emission (see thread.settle): a duplicate drop on
          // the same slot keeps the existing updatedAt so it projects as a
          // no-op.
          const keyUnchanged = thread.pinOrderKey === command.orderKey;
          return {
            ...thread,
            pinOrderKey: command.orderKey,
            updatedAt: keyUnchanged ? thread.updatedAt : now,
          };
        }
        case "thread.active.reorder": {
          return {
            ...thread,
            activeOrderKey: command.orderKey,
            // Arranging the active list is not thread activity.
            updatedAt: thread.updatedAt,
          };
        }
        case "thread.mark-unread":
          return { ...thread, lastVisitedAt: markUnreadVisitedAt };
        case "thread.metadata.update": {
          const { subagentsMayDelegate: _subagentsMayDelegate, ...withoutDelegationChoice } =
            thread;
          return {
            ...(command.subagentsMayDelegate === undefined
              ? thread
              : command.subagentsMayDelegate === null
                ? withoutDelegationChoice
                : { ...thread, subagentsMayDelegate: command.subagentsMayDelegate }),
            ...(command.title === undefined ? {} : { title: command.title }),
            ...(command.projectId === undefined ? {} : { projectId: command.projectId }),
            ...(command.branch === undefined ? {} : { branch: command.branch }),
            ...(command.worktreePath === undefined ? {} : { worktreePath: command.worktreePath }),
            ...(command.executionLocation === undefined
              ? {}
              : { executionLocation: command.executionLocation }),
            ...(command.executionHandoff === undefined
              ? {}
              : { executionHandoff: command.executionHandoff }),
            ...(command.linkedPullRequest === undefined
              ? {}
              : {
                  linkedPullRequest: command.linkedPullRequest,
                  pullRequests: [
                    ...threadPullRequestsOf(thread).filter(
                      (link) =>
                        !(
                          thread.linkedPullRequest &&
                          threadPullRequestKeysEqual(
                            link,
                            legacyThreadPullRequestKey(thread.linkedPullRequest),
                          )
                        ) &&
                        !(
                          command.linkedPullRequest &&
                          threadPullRequestKeysEqual(
                            link,
                            legacyThreadPullRequestKey(command.linkedPullRequest),
                          )
                        ),
                    ),
                    ...(command.linkedPullRequest
                      ? [legacyPullRequestLink(thread, command.linkedPullRequest, now)]
                      : []),
                  ],
                }),
            updatedAt: now,
          };
        }
        case "thread.pull-request.link":
        case "thread.pull-request.unlink":
        case "thread.pull-request-link.sync": {
          const key = normalizeThreadPullRequestKey(command);
          const links = threadPullRequestsOf(thread);
          const existing = links.find((link) => threadPullRequestKeysEqual(link, key));
          let pullRequests = links;
          if (command.type === "thread.pull-request.link") {
            const undismisses =
              existing?.source === "stack-dismissed" &&
              command.source !== "stack" &&
              command.source !== "stack-dismissed";
            if (existing && !undismisses) return thread;
            const link = existing
              ? { ...existing, source: command.source, url: command.url }
              : {
                  ...key,
                  url: command.url,
                  source: command.source,
                  linkedAt: DateTime.formatIso(now),
                  snapshot: null,
                  stack: null,
                };
            const branch = thread.branchPullRequest;
            const branchKey = branch ? legacyThreadPullRequestKey(branch) : null;
            pullRequests = [
              ...(command.source === "manual" &&
              branch &&
              branchKey &&
              visibleThreadPullRequests(links).length === 0 &&
              !threadPullRequestKeysEqual(branchKey, key) &&
              !links.some((entry) => threadPullRequestKeysEqual(entry, branchKey))
                ? [
                    {
                      ...branchKey,
                      url: branch.url,
                      source: "manual" as const,
                      linkedAt: DateTime.formatIso(now),
                      snapshot: null,
                      stack: null,
                    },
                  ]
                : []),
              ...links.filter((entry) => !threadPullRequestKeysEqual(entry, key)),
              link,
            ];
          } else if (command.type === "thread.pull-request.unlink") {
            if (!existing) return thread;
            const belongsToStack =
              existing.source === "stack" ||
              existing.stack !== null ||
              links.some(
                (link) =>
                  link.host.toLowerCase() === key.host &&
                  link.repository.toLowerCase() === key.repository &&
                  link.stack?.layers.some((layer) => layer.number === key.number),
              );
            pullRequests = belongsToStack
              ? links.map((link) =>
                  link === existing
                    ? {
                        ...withPullRequestWatch(link, undefined),
                        source: "stack-dismissed" as const,
                      }
                    : link,
                )
              : links.filter((link) => link !== existing);
          } else {
            if (!existing) return thread;
            pullRequests = links.map((link) =>
              link === existing
                ? { ...link, snapshot: command.snapshot, stack: command.stack }
                : link,
            );
          }
          return {
            ...thread,
            pullRequests,
            linkedPullRequest:
              thread.linkedPullRequest &&
              pullRequests.some(
                (link) =>
                  link.source !== "stack-dismissed" &&
                  threadPullRequestKeysEqual(
                    link,
                    legacyThreadPullRequestKey(thread.linkedPullRequest!),
                  ),
              )
                ? thread.linkedPullRequest
                : null,
            updatedAt: command.type === "thread.pull-request-link.sync" ? thread.updatedAt : now,
          };
        }
        case "thread.pull-request.watch":
        case "thread.pull-request-watch.sync": {
          const key = normalizeThreadPullRequestKey(command);
          const startedAt = DateTime.formatIso(now);
          const linked = threadPullRequestsOf(thread);
          const visible = (link: ThreadPullRequestLink) =>
            link.source !== "stack-dismissed" && threadPullRequestKeysEqual(link, key);
          // A watch started on an unlinked (or dismissed) pull request links it in the same step.
          const links =
            command.type === "thread.pull-request.watch" &&
            command.watching &&
            command.link !== undefined &&
            !linked.some(visible)
              ? [
                  ...linked.filter((link) => !threadPullRequestKeysEqual(link, key)),
                  {
                    ...key,
                    url: command.link.url,
                    source: command.link.source,
                    linkedAt: startedAt,
                    snapshot: null,
                    stack: null,
                  },
                ]
              : linked;
          const existing = links.find(visible);
          if (existing === undefined) return thread;
          const watch =
            command.type === "thread.pull-request-watch.sync"
              ? // Progress read before a stop or restart must not bring the old watch back.
                existing.watch?.startedAt === command.startedAt
                ? (command.watch ?? undefined)
                : existing.watch
              : !command.watching
                ? undefined
                : (existing.watch ?? {
                    startedAt,
                    headSha: null,
                    failedChecks: [],
                    passed: false,
                    passedChecks: [],
                    remarksThrough: startedAt,
                    remarkIds: [],
                    conflicting: false,
                    wakes: 0,
                  });
          if (watch === existing.watch && links === linked) return thread;
          return {
            ...thread,
            pullRequests: links.map((link) =>
              link === existing ? withPullRequestWatch(link, watch) : link,
            ),
            // A user or agent starting or stopping a watch is activity; recorded progress is not.
            updatedAt: command.type === "thread.pull-request.watch" ? now : thread.updatedAt,
          };
        }
        case "thread.pull-request.sync":
          return {
            ...thread,
            branchPullRequest: command.branchPullRequest,
            ...(command.linkedPullRequest === undefined
              ? {}
              : {
                  linkedPullRequest: command.linkedPullRequest,
                  pullRequests: [
                    ...threadPullRequestsOf(thread).filter(
                      (link) =>
                        !(
                          thread.linkedPullRequest &&
                          threadPullRequestKeysEqual(
                            link,
                            legacyThreadPullRequestKey(thread.linkedPullRequest),
                          )
                        ) &&
                        !(
                          command.linkedPullRequest &&
                          threadPullRequestKeysEqual(
                            link,
                            legacyThreadPullRequestKey(command.linkedPullRequest),
                          )
                        ),
                    ),
                    ...(command.linkedPullRequest
                      ? [legacyPullRequestLink(thread, command.linkedPullRequest, now)]
                      : []),
                  ],
                }),
            updatedAt: thread.updatedAt,
          };
        case "thread.runtime-mode.set":
          return { ...thread, runtimeMode: command.runtimeMode, updatedAt: now };
        case "thread.interaction-mode.set":
          return { ...thread, interactionMode: command.interactionMode, updatedAt: now };
        case "thread.model-selection.set":
        case "provider.switch":
          return {
            ...thread,
            providerInstanceId: command.modelSelection.instanceId,
            modelSelection: command.modelSelection,
            updatedAt: now,
          };
      }
    })();
    const eventType = (() => {
      switch (command.type) {
        case "thread.archive":
          return "thread.archived" as const;
        case "thread.unarchive":
          return "thread.unarchived" as const;
        case "thread.settle":
          return "thread.settled" as const;
        case "thread.unsettle":
          return "thread.unsettled" as const;
        case "thread.snooze":
          return "thread.snoozed" as const;
        case "thread.unsnooze":
          return "thread.unsnoozed" as const;
        case "thread.auto-settle.set":
          return "thread.auto-settle-set" as const;
        case "thread.pin":
          return "thread.pinned" as const;
        case "thread.unpin":
          return "thread.unpinned" as const;
        case "thread.pin.reorder":
          return "thread.pin-reordered" as const;
        case "thread.active.reorder":
          return "thread.active-reordered" as const;
        case "thread.mark-unread":
          return "thread.marked-unread" as const;
        case "thread.metadata.update":
          return "thread.metadata-updated" as const;
        case "thread.pull-request.link":
        case "thread.pull-request.unlink":
        case "thread.pull-request-link.sync":
        case "thread.pull-request.watch":
        case "thread.pull-request-watch.sync":
        case "thread.pull-request.sync":
          return "thread.pull-request-synced" as const;
        case "thread.runtime-mode.set":
          return "thread.runtime-mode-updated" as const;
        case "thread.interaction-mode.set":
          return "thread.interaction-mode-updated" as const;
        case "thread.model-selection.set":
          return thread.providerInstanceId === command.modelSelection.instanceId
            ? ("thread.model-selection-updated" as const)
            : ("thread.provider-switched" as const);
        case "provider.switch":
          return "thread.provider-switched" as const;
      }
    })();
    yield* emit(
      events,
      command,
    )({
      type: eventType,
      threadId: command.threadId,
      providerInstanceId: updatedThread.providerInstanceId,
      occurredAt: now,
      payload: updatedThread,
    });

    // A committed move and the original message's renewed admission share the
    // release receipt. Startup queue recovery can finish sending after a crash.
    if (
      command.type === "thread.metadata.update" &&
      command.executionHandoff === null &&
      thread.executionHandoff?.sourceLocation !== undefined &&
      updatedThread.worktreePath !== null &&
      updatedThread.worktreePath !== thread.executionHandoff.sourceLocation.cwd
    )
      yield* requeueWorkspaceMissingRun(command, updatedThread, events);

    if (command.type === "thread.archive") {
      const projection = yield* loadProjectionForCommand(
        command,
        ["runs", "attempts", "nodes", "subagents", "messages"],
        { turnItemTypes: [], messageRoles: ["user"] },
      );
      const emitEvent = emit(events, command);
      const activeRunIds = new Set(
        projection.runs
          .filter((run) => run.status === "queued" || run.recovery !== undefined)
          .map((run) => run.id),
      );
      for (const run of projection.runs.filter((candidate) => activeRunIds.has(candidate.id))) {
        if (run.recovery !== undefined)
          yield* settleRecoveryRows(command, run, events, "cancelled");
        yield* emitEvent({
          type: "run.updated",
          threadId: command.threadId,
          runId: run.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: {
            ...withoutRunRecovery(run),
            status: "cancelled",
            queuePosition: null,
            completedAt: now,
          },
        });
      }
      for (const attempt of projection.attempts.filter(
        (candidate) =>
          activeRunIds.has(candidate.runId) &&
          (candidate.status === "pending" || candidate.status === "running"),
      )) {
        const run = projection.runs.find((candidate) => candidate.id === attempt.runId)!;
        yield* emitEvent({
          type: "run-attempt.updated",
          threadId: command.threadId,
          runId: attempt.runId,
          nodeId: attempt.rootNodeId,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: { ...attempt, status: "cancelled", completedAt: now },
        });
      }
      for (const node of projection.nodes.filter(
        (candidate) =>
          candidate.runId !== null &&
          activeRunIds.has(candidate.runId) &&
          ["pending", "running", "waiting"].includes(candidate.status),
      )) {
        const run = projection.runs.find((candidate) => candidate.id === node.runId)!;
        yield* emitEvent({
          type: "node.updated",
          threadId: command.threadId,
          runId: run.id,
          nodeId: node.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: { ...node, status: "cancelled", completedAt: now },
        });
      }
      yield* disposeAllDelegatedCompletionCohorts({
        command,
        events,
        projection: yield* getProjectionWithPendingEvents(command.threadId, events),
        now,
        cancelQueuedDelivery: false,
      });
    }

    // Settle joins archive here: both mean "done with this
    // thread", so a live provider session must not keep running background
    // work (PR monitors, dev servers, subagent fleets) after any of them
    // lands. The settle guard above already rejects active or blocked runs,
    // so for settle this only ever stops an idle session; commands are
    // decided serially against the projection, so a turn start that
    // re-engages the thread cannot race this detach.
    const detachSessionIds = new Set(
      command.type === "thread.archive" || command.type === "thread.settle"
        ? (providerContext?.providerSessions ?? []).map((session) => session.id)
        : command.type === "thread.metadata.update" &&
            command.worktreePath !== undefined &&
            command.worktreePath !== thread.worktreePath
          ? (providerContext?.providerSessions ?? []).map((session) => session.id)
          : (providerSwitchPlan?.releaseProviderSessionIds ?? []),
    );
    if (detachSessionIds.size > 0) {
      const liveSessions = (providerContext?.providerSessions ?? []).filter(
        (session) =>
          detachSessionIds.has(session.id) &&
          session.status !== "stopped" &&
          session.status !== "error",
      );
      yield* Effect.forEach(
        liveSessions,
        (session) =>
          Effect.gen(function* () {
            yield* emit(
              events,
              command,
            )({
              type: "provider-session.detached",
              threadId: command.threadId,
              driver: session.driver,
              providerInstanceId: session.providerInstanceId,
              occurredAt: now,
              payload: {
                providerSessionId: session.id,
                detachedAt: now,
                reason:
                  command.type === "thread.archive"
                    ? "Thread archived."
                    : command.type === "thread.settle"
                      ? "Thread settled."
                      : command.type === "thread.metadata.update"
                        ? "Workspace changed."
                        : "Provider or model selection changed.",
              },
            });
            const pendingEffect = {
              id: `effect:${command.commandId}:provider-session.detach:${session.id}`,
              commandId: command.commandId,
              threadId: command.threadId,
              request: {
                type: "provider-session.detach",
                providerSessionId: session.id,
                detail:
                  command.type === "thread.archive"
                    ? "Thread archived."
                    : command.type === "thread.settle"
                      ? "Thread settled."
                      : command.type === "thread.metadata.update"
                        ? "Workspace changed."
                        : "Provider or model selection changed.",
                // Terminal detaches revoke the thread's MCP credentials; other
                // detach reasons keep them so a re-attaching provider process
                // stays authorized.
                ...(command.type === "thread.archive" ? { revokeMcpCredential: true } : {}),
              },
            } satisfies PendingOrchestrationEffectV2;
            yield* Ref.update(effects, (existing) => [...existing, pendingEffect]);
          }),
        { concurrency: 1, discard: true },
      );
    }

    if (command.type === "thread.archive") {
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:terminal.cleanup`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: { type: "terminal.cleanup" },
        } satisfies PendingOrchestrationEffectV2,
      ]);
    }
  });

  const dispatchExecutionPause = Effect.fn("Orchestrator.dispatchExecutionPause")(function* (
    command: Extract<OrchestrationV2Command, { type: "thread.execution-pause" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    if (
      !(yield* projectionStore.isExecutionPaused(command.threadId).pipe(mapDispatchError(command)))
    )
      return;
    const projection = yield* projectionStore
      .getThreadRecords(command.threadId, [
        "runs",
        "attempts",
        "nodes",
        "providerTurns",
        "providerThreads",
        "messages",
      ])
      .pipe(mapDispatchError(command));
    const now = yield* DateTime.now;
    const emitEvent = emit(events, command);
    if (command.phase === "settled") {
      for (const turn of projection.providerTurns) {
        if (turn.status !== "running") continue;
        yield* emitEvent({
          type: "provider-turn.updated",
          threadId: command.threadId,
          occurredAt: now,
          payload: { ...turn, status: "interrupted", completedAt: now },
        });
      }
      for (const native of projection.providerThreads) {
        if (!native.pendingBackgroundTasks?.length) continue;
        yield* emitEvent({
          type: "provider-thread.updated",
          threadId: command.threadId,
          occurredAt: now,
          payload: { ...native, status: "not_loaded", pendingBackgroundTasks: [], updatedAt: now },
        });
      }
      return;
    }
    // Cut off steering in the same command that parks the reply. Otherwise an
    // older provider request can prevent the detach that Resume waits for.
    const unsettledSteers = new Set(
      yield* effectOutbox
        .unsettledSteerMessageIds(command.threadId)
        .pipe(mapDispatchError(command)),
    );
    for (const message of projection.messages) {
      if (message.delivery !== "pending" || !unsettledSteers.has(message.id)) continue;
      yield* emitEvent({
        type: "message.delivery.updated",
        threadId: command.threadId,
        ...(message.runId === null ? {} : { runId: message.runId }),
        occurredAt: now,
        payload: {
          messageId: message.id,
          delivery: message.steerDispatchStarted ? "unknown" : "not_sent",
        },
      });
    }
    for (const run of projection.runs) {
      if (run.status === "queued" && run.steerTargetRunId !== undefined)
        yield* cancelQueuedRun(command, events, run, projection);
    }
    for (const run of projection.runs) {
      if (!["starting", "running", "waiting"].includes(run.status)) continue;
      const attempt = projection.attempts.find((a) => a.id === run.activeAttemptId);
      const node = projection.nodes.find((n) => n.id === run.rootNodeId);
      if (!attempt || !node || (run.recovery && attempt.status === "failed")) continue;
      const ordinal =
        Math.max(
          ...projection.attempts.filter((a) => a.runId === run.id).map((a) => a.attemptOrdinal),
        ) + 1;
      const attemptId = idAllocator.derive.runAttempt({ runId: run.id, attemptOrdinal: ordinal });
      const nodeId = idAllocator.derive.rootNodeAttempt({ runId: run.id, attemptOrdinal: ordinal });
      const message = projection.messages.find((m) => m.id === run.userMessageId);
      yield* emitEvent({
        type: "run-attempt.updated",
        threadId: command.threadId,
        runId: run.id,
        occurredAt: now,
        payload: { ...attempt, status: "interrupted", completedAt: now },
      });
      yield* emitEvent({
        type: "node.updated",
        threadId: command.threadId,
        runId: run.id,
        occurredAt: now,
        payload: { ...node, status: "interrupted", completedAt: now },
      });
      yield* emitEvent({
        type: "run-attempt.created",
        threadId: command.threadId,
        runId: run.id,
        occurredAt: now,
        payload: {
          ...attempt,
          id: attemptId,
          attemptOrdinal: ordinal,
          rootNodeId: nodeId,
          providerTurnId: null,
          reason: "steering_restart",
          continuation: message?.delivery === "pending" ? "resend" : "prompt",
          status: "pending",
          startedAt: null,
          completedAt: null,
        },
      });
      yield* emitEvent({
        type: "node.updated",
        threadId: command.threadId,
        runId: run.id,
        occurredAt: now,
        payload: {
          ...node,
          id: nodeId,
          rootNodeId: nodeId,
          status: "pending",
          providerTurnId: null,
          startedAt: null,
          completedAt: null,
        },
      });
      yield* emitEvent({
        type: "run.updated",
        threadId: command.threadId,
        runId: run.id,
        occurredAt: now,
        payload: {
          ...run,
          rootNodeId: nodeId,
          activeAttemptId: attemptId,
          status: "queued",
          queuePosition: run.ordinal,
          startedAt: null,
          completedAt: null,
        },
      });
    }
    return {
      effectTypes: ["provider-turn.steer", "pending-steer.expire", "queue.wake"],
      reason: "Work paused",
    } as const;
  });

  const dispatchProviderSessionDetach = Effect.fn("orchestrationV2.dispatch.providerSessionDetach")(
    function* (
      command: Extract<OrchestrationV2Command, { readonly type: "provider-session.detach" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
      effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    ) {
      if (command.onlyIfIdle) {
        const shell = yield* projectionStore
          .getThread(command.threadId)
          .pipe(
            Effect.mapError(
              (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
            ),
          );
        if (shell === null)
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "The execution Thread does not exist.",
          });
        const activity = yield* projectionStore
          .getProjectExecutionActivity(shell.projectId)
          .pipe(
            Effect.mapError(
              (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
            ),
          );
        if (activity.run || activity.runtimeRequest || activity.nativeBackground)
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "The Project has active Agent execution.",
          });
      }
      const projection = yield* projectionStore
        .getThreadRecords(command.threadId, ["providerSessions"])
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
          ),
        );
      let session:
        | {
            readonly id: ProviderSessionId;
            readonly driver: ProviderDriverKind;
            readonly providerInstanceId: ProviderInstanceId;
          }
        | undefined = projection.providerSessions.find(
        (candidate) => candidate.id === command.providerSessionId,
      );
      if (
        session === undefined &&
        command.revokeMcpCredential === true &&
        command.retirementRunId !== undefined
      ) {
        const hold = yield* readExecutionHandoff(projectionStore, command.threadId).pipe(
          mapDispatchError(command),
        );
        const source = yield* projectionStore
          .getExecutionRetirementContext(command.threadId, command.retirementRunId)
          .pipe(mapDispatchError(command));
        if (
          hold !== null &&
          source.providerThread?.providerSessionId === command.providerSessionId &&
          source.providerThread.nativeThreadRef !== null &&
          source.run !== undefined &&
          source.isRetirementTarget
        )
          session = {
            id: command.providerSessionId,
            driver: source.providerThread.driver,
            providerInstanceId: source.providerThread.providerInstanceId,
          };
      }
      if (session === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Provider session ${command.providerSessionId} does not belong to thread ${command.threadId}.`,
        });
      }
      const now = yield* DateTime.now;
      yield* emit(
        events,
        command,
      )({
        type: "provider-session.detached",
        threadId: command.threadId,
        driver: session.driver,
        providerInstanceId: session.providerInstanceId,
        occurredAt: now,
        payload: {
          providerSessionId: session.id,
          detachedAt: now,
          ...(command.reason === undefined ? {} : { reason: command.reason }),
        },
      });
      const pendingEffect = {
        id: `effect:${command.commandId}:provider-session.detach:${command.providerSessionId}`,
        commandId: command.commandId,
        threadId: command.threadId,
        request: {
          type: "provider-session.detach",
          providerSessionId: command.providerSessionId,
          ...(command.reason === undefined ? {} : { detail: command.reason }),
          ...(command.revokeMcpCredential === undefined
            ? {}
            : { revokeMcpCredential: command.revokeMcpCredential }),
        },
      } satisfies PendingOrchestrationEffectV2;
      yield* Ref.update(effects, (existing) => [...existing, pendingEffect]);
    },
  );

  const dispatchThreadFork = Effect.fn("orchestrationV2.dispatch.threadFork")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "thread.fork" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.command_id": command.commandId,
      "orchestration_v2.command_type": command.type,
      "orchestration_v2.source_thread_id": command.sourceThreadId,
      "orchestration_v2.target_thread_id": command.targetThreadId,
      "orchestration_v2.source_point_type": command.sourcePoint.type,
    });

    const source = command.sideChat
      ? yield* projectionStore
          .getThreadRecords(command.sourceThreadId, ["runs"], {
            runLimit: 1,
            runOrder: "desc",
            runStatuses: [
              "completed",
              "waiting",
              "failed",
              "interrupted",
              "cancelled",
              "preparing",
              "starting",
              "running",
            ],
          })
          .pipe(mapDispatchError(command))
      : null;
    const { projection: sourceProjection, sourceRun } =
      source === null
        ? yield* readSourcePointControl(command.sourceThreadId, command.sourcePoint, "fork")
        : {
            projection: yield* projectionStore
              .getMessageDispatchProjection({
                threadId: command.sourceThreadId,
                runIds: source.runs.map((run) => run.id),
                taskIds: [],
              })
              .pipe(mapDispatchError(command)),
            sourceRun: source.runs[0] ?? null,
          };
    if (sourceRun === null && !command.sideChat) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `No stable source run was found for fork source ${command.sourcePoint.type}.`,
      });
    }
    if (sourceRun !== null && !command.sideChat && !isForkableSourceRunStatus(sourceRun.status)) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: forkableSourceRunStatusError(sourceRun),
      });
    }
    const capturedPrefix =
      command.sideChat || sourceProjection.thread.capturedContext
        ? yield* readHandoffHistory(command.sourceThreadId, {
            scope: "conversation",
            includeImported: true,
            ...(sourceRun === null ? {} : { runOrdinalTo: sourceRun.ordinal }),
            ...(command.sideChat
              ? {}
              : {
                  asOfRunOrdinalTo: true,
                  historyRevision: sourceProjection.thread.historyRevision,
                }),
          })
        : null;
    const captured =
      capturedPrefix === null || !command.sideChat
        ? capturedPrefix
        : {
            ...capturedPrefix,
            sourceItemCount: capturedPrefix.sourceItemCount + 1,
            history: {
              ...capturedPrefix.history,
              messages: [
                ...capturedPrefix.history.messages,
                {
                  role: "user" as const,
                  text: SIDE_CHAT_BOUNDARY_TEXT,
                  kind: "side_chat_boundary",
                  status: "completed",
                  threadId: command.targetThreadId,
                  runId: null,
                  providerThreadId: null,
                  itemId: TurnItemId.make(`side-chat-boundary:${command.targetThreadId}`),
                },
              ],
            },
          };
    const sourceProviderThread =
      sourceRun === null ? undefined : providerThreadForRun(sourceProjection, sourceRun);
    const now = command.createdAt ?? (yield* DateTime.now);
    const emitEvent = emit(events, command);
    const transferId = yield* mapDispatchError(command)(
      idAllocator.allocate.contextTransfer({
        sourceThreadId: sourceProjection.thread.id,
        targetThreadId: command.targetThreadId,
        type: "fork",
      }),
    );
    const planned =
      sourceRun === null || (command.sideChat && !isForkableSourceRunStatus(sourceRun.status))
        ? {
            targetThread: forkThread({
              sourceProjection,
              targetThreadId: command.targetThreadId,
              rootPolicy: "independent_root",
              ...(command.title === undefined ? {} : { title: command.title }),
              createdBy: command.createdBy,
              creationSource: command.creationSource,
              createdAt: now,
            }),
            transfer: null,
          }
        : yield* threadForkService
            .plan({
              sourceProjection,
              sourceRun,
              sourceProviderThread,
              canonicalSourcePoint: contextSourcePointForRun(sourceProjection, sourceRun),
              transferId,
              targetThreadId: command.targetThreadId,
              ...(command.rootPolicy === undefined ? {} : { rootPolicy: command.rootPolicy }),
              ...(command.title === undefined ? {} : { title: command.title }),
              createdBy: command.createdBy,
              creationSource: command.creationSource,
              createdAt: now,
            })
            .pipe(mapDispatchError(command));

    const targetThread =
      captured === null
        ? planned.targetThread
        : {
            ...planned.targetThread,
            capturedContext: true as const,
            ...(command.sideChat
              ? {
                  sideChat: {
                    sourceThreadId: command.sourceThreadId,
                    sourceRunId: sourceRun?.id ?? null,
                    nativeFork: sourceRun !== null && isForkableSourceRunStatus(sourceRun.status),
                  },
                }
              : {}),
          };
    const transfer = planned.transfer;
    yield* emitEvent({
      type: "thread.created",
      threadId: command.targetThreadId,
      providerInstanceId: targetThread.providerInstanceId,
      occurredAt: now,
      payload: targetThread,
    });
    if (captured !== null)
      yield* emitEvent({
        type: "side-chat.context-captured",
        threadId: command.targetThreadId,
        occurredAt: now,
        payload: captured,
      });
    if (transfer === null || (command.sideChat && !targetThread.sideChat?.nativeFork)) return;
    yield* emitEvent({
      type: "context-transfer.created",
      threadId: command.targetThreadId,
      providerInstanceId: transfer.sourceProviderInstanceId ?? targetThread.providerInstanceId,
      occurredAt: now,
      payload: transfer,
    });
  });

  const dispatchThreadMergeBack = Effect.fn("orchestrationV2.dispatch.threadMergeBack")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "thread.merge_back" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.command_id": command.commandId,
      "orchestration_v2.command_type": command.type,
      "orchestration_v2.source_thread_id": command.sourceThreadId,
      "orchestration_v2.target_thread_id": command.targetThreadId,
      "orchestration_v2.source_point_type": command.sourcePoint.type,
    });

    const { projection: sourceProjection, sourceRun } = yield* readSourcePointControl(
      command.sourceThreadId,
      command.sourcePoint,
      "merge_back",
    );
    const targetProjection = yield* projectionStore
      .getThreadRecords(command.targetThreadId, ["contextTransfers"], {
        contextTransferSourceThreadId: command.sourceThreadId,
        contextTransferTargetThreadId: command.targetThreadId,
        contextTransferTypes: ["merge_back"],
        contextTransferStatuses: ["pending"],
        contextTransferLimit: 128,
      })
      .pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: command.targetThreadId, cause }),
        ),
      );
    // A fork that became its own root keeps its source only as the Run it forked from.
    const forkedFrom = sourceProjection.thread.forkedFrom;
    const forkOfTarget =
      (sourceProjection.thread.lineage.relationshipToParent === "fork" &&
        sourceProjection.thread.lineage.parentThreadId === command.targetThreadId) ||
      (forkedFrom?.type === "run" && forkedFrom.threadId === command.targetThreadId);
    if (!forkOfTarget) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.sourceThreadId} is not a fork of ${command.targetThreadId}.`,
      });
    }

    if (sourceRun === null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `No stable source run was found for merge-back source ${command.sourcePoint.type}.`,
      });
    }
    if (sourceRun.status !== "completed" && sourceRun.status !== "waiting") {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Merge-back source run ${sourceRun.id} is ${sourceRun.status}; only provider-finished runs are supported.`,
      });
    }

    const forkTransfer = (yield* projectionStore
      .getThreadRecords(command.sourceThreadId, ["contextTransfers"], {
        contextTransferSourceThreadId: command.targetThreadId,
        contextTransferTargetThreadId: command.sourceThreadId,
        contextTransferTypes: ["fork"],
        contextTransferLimit: 1,
      })
      .pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: command.sourceThreadId, cause }),
        ),
      )).contextTransfers[0];
    if (forkTransfer === undefined) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `No fork transfer exists between ${command.targetThreadId} and ${command.sourceThreadId}.`,
      });
    }

    const sourceProviderThread = providerThreadForRun(sourceProjection, sourceRun);
    const now = command.createdAt ?? (yield* DateTime.now);
    const emitEvent = emit(events, command);
    const transferId = yield* mapDispatchError(command)(
      idAllocator.allocate.contextTransfer({
        sourceThreadId: command.sourceThreadId,
        targetThreadId: command.targetThreadId,
        type: "merge_back",
      }),
    );
    const pendingMergeBackTransfersForPair = targetProjection.contextTransfers.filter(
      (transfer) =>
        transfer.type === "merge_back" &&
        transfer.status === "pending" &&
        transfer.sourceThreadId === command.sourceThreadId &&
        transfer.targetThreadId === command.targetThreadId,
    );
    const transfer: OrchestrationV2ContextTransfer = {
      id: transferId,
      type: "merge_back",
      sourceThreadId: command.sourceThreadId,
      targetThreadId: command.targetThreadId,
      sourcePoint: contextSourcePointForRun(sourceProjection, sourceRun),
      basePoint: forkTransfer.sourcePoint,
      sourceProviderInstanceId: sourceRun.providerInstanceId,
      targetProviderInstanceId: targetProjection.thread.modelSelection.instanceId,
      targetRunId: null,
      status: "pending",
      resolution: null,
      createdBy: command.createdBy,
      error:
        sourceProviderThread === undefined ? "Source merge-back run has no provider thread." : null,
      createdAt: now,
      updatedAt: now,
      consumedAt: null,
    };

    for (const pendingTransfer of pendingMergeBackTransfersForPair) {
      yield* emitEvent({
        type: "context-transfer.updated",
        threadId: command.targetThreadId,
        providerInstanceId: sourceRun.providerInstanceId,
        occurredAt: now,
        payload: {
          ...pendingTransfer,
          status: "superseded",
          error: `Superseded by merge-back transfer ${transferId}.`,
          updatedAt: now,
        },
      });
    }
    yield* emitEvent({
      type: "context-transfer.created",
      threadId: command.targetThreadId,
      providerInstanceId: sourceRun.providerInstanceId,
      occurredAt: now,
      payload: transfer,
    });
  });

  const dispatchPromoteSideChat = Effect.fn("orchestrationV2.dispatch.promoteSideChat")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "thread.promote_side_chat" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const { thread, runs, runtimeRequests, providerThreads, subagents, contextTransfers } =
      yield* loadProjectionForCommand(
        command,
        ["runs", "runtimeRequests", "providerThreads", "subagents", "contextTransfers"],
        {
          runStatuses: ["preparing", "queued", "starting", "running", "waiting"],
          runLimit: 1,
          pendingRequests: true,
          contextTransferTypes: ["fork"],
          contextTransferStatuses: ["pending"],
          contextTransferTargetThreadId: command.threadId,
        },
      );
    if (thread.deletedAt !== null)
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "The side chat no longer exists.",
      });
    if (thread.sideChat === undefined) return;
    const refuse = (cause: string) =>
      new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause,
      });
    if (runs.length > 0 || runtimeRequests.length > 0)
      return yield* refuse(
        "Finish the reply, queued messages and pending requests before opening this side chat as a chat.",
      );
    const shell = yield* projectionStore.getThreadShell(thread.id).pipe(mapDispatchError(command));
    if (
      (shell?.pendingBackgroundTasks?.length ?? 0) > 0 ||
      providerThreads.some((provider) => (provider.pendingBackgroundTasks?.length ?? 0) > 0) ||
      subagents.some(
        (task) =>
          isOrchestrationV2WorkActive(task.status) ||
          task.completionDelivery?.state === "pending" ||
          task.completionDelivery?.state === "claimed",
      )
    )
      return yield* refuse(
        "Finish background and delegated work before opening this side chat as a chat.",
      );

    const now = yield* DateTime.now;
    const emitEvent = emit(events, command);
    for (const provider of providerThreads) {
      if (
        provider.appThreadId !== thread.id ||
        provider.ownerNodeId !== null ||
        provider.status === "closed"
      )
        continue;
      // Native conversations can retain launch-time instructions. Continue with portable history.
      yield* emitEvent({
        type: "provider-thread.updated",
        threadId: thread.id,
        driver: provider.driver,
        providerInstanceId: provider.providerInstanceId,
        occurredAt: now,
        payload: { ...provider, status: "closed", updatedAt: now },
      });
    }
    for (const fork of contextTransfers)
      yield* emitEvent({
        type: "context-transfer.updated",
        threadId: thread.id,
        occurredAt: now,
        payload: { ...fork, status: "superseded", error: null, updatedAt: now },
      });
    const { sideChat, ...ordinary } = thread;
    const promoted = {
      type: "thread.metadata-updated",
      threadId: thread.id,
      occurredAt: now,
      previousSideChatSourceThreadId: sideChat.sourceThreadId,
      payload: {
        ...ordinary,
        activeProviderThreadId: null,
        promotedSideChatContext: sideChat.contextCleared ? "cleared" : "retained",
        updatedAt: now,
      },
    } as const;
    yield* emitEvent(promoted);
  });

  /**
   * Ends the conversation's context after its latest settled Run. The marker belongs to that Run,
   * so rewinding it restores the earlier context; every native conversation that has seen the
   * cleared Runs retires, and the active Agent keeps its session with a fresh conversation.
   */
  const dispatchThreadClearContext = Effect.fn("orchestrationV2.dispatch.threadClearContext")(
    function* (
      command: Extract<OrchestrationV2Command, { readonly type: "thread.clear_context" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    ) {
      const refuse = (cause: string) =>
        new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause,
        });
      const unsettled = yield* loadProjectionForCommand(command, ["runs"], {
        runStatuses: ["preparing", "queued", "starting", "running", "waiting"],
        runLimit: 1,
      });
      if (unsettled.runs.length > 0)
        return yield* refuse(
          "Wait for the reply and queued messages to finish, then clear the context.",
        );
      const projection = yield* loadProjectionForCommand(
        command,
        ["runs", "providerThreads", "subagents", "contextTransfers"],
        {
          runStatuses: ["completed", "failed", "interrupted", "cancelled"],
          runOrder: "desc",
          runLimit: 1,
          contextTransferTargetThreadId: command.threadId,
          contextTransferTypes: ["merge_back", "fork"],
          contextTransferStatuses: ["pending"],
          contextTransferLimit: 128,
        },
      );
      const afterRun = projection.runs[0];
      if (afterRun === undefined) {
        if (!projection.thread.sideChat)
          return yield* refuse("Send a message before clearing the context.");
        const now = command.createdAt ?? (yield* DateTime.now);
        const emitEvent = emit(events, command);
        yield* emitEvent({
          type: "thread.metadata-updated",
          threadId: command.threadId,
          occurredAt: now,
          payload: {
            ...projection.thread,
            sideChat: { ...projection.thread.sideChat, contextCleared: true, nativeFork: false },
            updatedAt: now,
          },
        });
        for (const transfer of projection.contextTransfers.filter(
          (transfer) => transfer.status === "pending",
        ))
          yield* emitEvent({
            type: "context-transfer.updated",
            threadId: command.threadId,
            occurredAt: now,
            payload: {
              ...transfer,
              status: "superseded",
              error: "Superseded by clearing the context.",
              updatedAt: now,
            },
          });
        return;
      }
      if (
        projection.providerThreads.some(
          (thread) => (thread.pendingBackgroundTasks?.length ?? 0) > 0,
        )
      )
        return yield* refuse("Stop background work before clearing the context.");
      if (
        projection.subagents.some(
          (task) =>
            isOrchestrationV2WorkActive(task.status) ||
            task.completionDelivery?.state === "pending" ||
            task.completionDelivery?.state === "claimed",
        )
      )
        return yield* refuse("Wait for subagents to report back before clearing the context.");
      const cleared = yield* loadProjectionForCommand(command, ["turnItems"], {
        turnItemRunIds: [afterRun.id],
        turnItemTypes: ["context_cleared"],
      });
      if (cleared.turnItems.length > 0) return;

      const now = command.createdAt ?? (yield* DateTime.now);
      const emitEvent = emit(events, command);
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: afterRun.id,
        ...(afterRun.rootNodeId === null ? {} : { nodeId: afterRun.rootNodeId }),
        providerInstanceId: afterRun.providerInstanceId,
        occurredAt: now,
        payload: {
          id: idAllocator.derive.runSignalTurnItem({
            runId: afterRun.id,
            signal: `context-cleared:${command.commandId}`,
          }),
          threadId: command.threadId,
          runId: afterRun.id,
          nodeId: afterRun.rootNodeId,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: yield* nextTurnItemOrdinal(projection),
          status: "completed",
          title: "Context cleared",
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "context_cleared",
        },
      });
      const rootThreads = projection.providerThreads.filter(
        (thread) =>
          thread.appThreadId === command.threadId &&
          thread.ownerNodeId === null &&
          thread.status !== "closed",
      );
      for (const retired of rootThreads) {
        yield* emitEvent({
          type: "provider-thread.updated",
          threadId: command.threadId,
          driver: retired.driver,
          providerInstanceId: retired.providerInstanceId,
          occurredAt: now,
          payload: { ...retired, status: "closed", updatedAt: now },
        });
      }
      // The active Agent keeps its session; only its native conversation starts over.
      const active = rootThreads.find(
        (thread) => thread.id === projection.thread.activeProviderThreadId,
      );
      const fresh: OrchestrationV2ProviderThread | null =
        active === undefined
          ? null
          : {
              ...active,
              id: idAllocator.derive.providerThread({
                driver: active.driver,
                nativeThreadId: `pending:clear:${command.commandId}`,
              }),
              nativeThreadRef: null,
              nativeConversationHeadRef: null,
              status: "not_loaded",
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              forkedFrom: null,
              pendingBackgroundTasks: [],
              contextUsage: null,
              goal: null,
              createdAt: now,
              updatedAt: now,
            };
      if (fresh !== null)
        yield* emitEvent({
          type: "provider-thread.updated",
          threadId: command.threadId,
          driver: fresh.driver,
          providerInstanceId: fresh.providerInstanceId,
          occurredAt: now,
          payload: fresh,
        });
      yield* emitEvent({
        type: "thread.metadata-updated",
        threadId: command.threadId,
        occurredAt: now,
        payload: {
          ...projection.thread,
          activeProviderThreadId: fresh?.id ?? null,
          ...(projection.thread.sideChat
            ? { sideChat: { ...projection.thread.sideChat, nativeFork: false } }
            : {}),
          updatedAt: now,
        },
      });
      // Work merged back from a fork is context the next message would have carried.
      for (const transfer of pendingMergeBackTransfersForThread(projection)) {
        yield* emitEvent({
          type: "context-transfer.updated",
          threadId: command.threadId,
          occurredAt: now,
          payload: {
            ...transfer,
            status: "superseded",
            error: "Superseded by clearing the context.",
            updatedAt: now,
          },
        });
      }
    },
  );

  const settleRecoveryRows = Effect.fnUntraced(function* (
    command: OrchestrationV2ServerCommand,
    run: OrchestrationV2Run,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    status: "cancelled" | "completed" | "failed",
  ) {
    const now = yield* DateTime.now;
    const records = yield* projectionStore
      .getThreadRecords(run.threadId, ["turnItems"], {
        turnItemRunId: run.id,
        turnItemTypes: ["error"],
        turnItemStatuses: ["running"],
      })
      .pipe(mapDispatchError(command));
    for (const item of records.turnItems) {
      if (item.type !== "error" || item.retry === undefined) continue;
      yield* emit(
        events,
        command,
      )({
        type: "turn-item.updated",
        threadId: run.threadId,
        runId: run.id,
        ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: { ...item, status, completedAt: now, updatedAt: now },
      });
    }
  });

  /** Bring a recovering reply's scheduled attempt forward; a settled or changed reply is left alone. */
  const dispatchRunRecoverNow = Effect.fn("orchestrationV2.dispatch.runRecoverNow")(function* (
    command: Extract<OrchestrationV2Command, { type: "run.recover-now" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const projection = yield* loadProjectionForCommand(
      command,
      ["runs", "attempts", "messages", "providerTurns", "turnItems"],
      {
        messageRoles: ["user"],
        turnItemRunId: command.runId,
        turnItemTypes: ["error", "run_interrupt_request"],
      },
    );
    const run = projection.runs.find((candidate) => candidate.id === command.runId);
    const attempt = projection.attempts.find((candidate) => candidate.id === run?.activeAttemptId);
    if (
      run?.recovery === undefined ||
      attempt === undefined ||
      !eligibleRunRecovery(projection, run) ||
      !(yield* hasPendingRunRecovery(run, projection.attempts, effectOutbox).pipe(
        mapDispatchError(command),
      ))
    )
      return undefined;
    const now = yield* DateTime.now;
    if (DateTime.toEpochMillis(run.recovery.nextAttemptAt) <= DateTime.toEpochMillis(now))
      return undefined;
    const emitEvent = emit(events, command);
    // A usage wait cut short is not one Nodex sat through for the person: if the limit still
    // holds, the wait that follows takes its place in the reply's count.
    const { usageLimitWaits, ...unwaited } = run;
    const waits = (usageLimitWaits ?? 0) - (run.recovery.kind === "usage_limit" ? 1 : 0);
    yield* emitEvent({
      type: "run.updated",
      threadId: run.threadId,
      runId: run.id,
      ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: {
        ...unwaited,
        ...(waits > 0 ? { usageLimitWaits: waits } : {}),
        recovery: { ...run.recovery, nextAttemptAt: now },
      },
    });
    for (const item of projection.turnItems) {
      if (item.type !== "error" || item.status !== "running" || item.retry === undefined) continue;
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: run.threadId,
        runId: run.id,
        ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: { ...item, updatedAt: now, retry: { ...item.retry, retryDelayMs: 0 } },
      });
    }
    return [recoveryEffectId(run.id, attempt.attemptOrdinal + 1)];
  });

  const dispatchRunRecovery = Effect.fn("orchestrationV2.dispatch.runRecovery")(function* (
    command: Extract<OrchestrationV2Command, { type: "run.recover" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) {
    const projection = yield* loadProjectionForCommand(
      command,
      [
        "runs",
        "attempts",
        "messages",
        "nodes",
        "providerThreads",
        "providerSessions",
        "providerTurns",
        "turnItems",
      ],
      {
        messageRoles: ["user"],
        turnItemRunId: command.runId,
        turnItemTypes: ["error", "run_interrupt_request"],
      },
    );
    const run = projection.runs.find((run) => run.id === command.runId);
    const attempt = projection.attempts.find((attempt) => attempt.id === run?.activeAttemptId);
    const providerThread = projection.providerThreads.find(
      (thread) => thread.id === run?.providerThreadId,
    );
    if (
      run?.recovery === undefined ||
      run.status !== "running" ||
      attempt?.status !== "failed" ||
      attempt.attemptOrdinal + 1 !== command.attemptOrdinal ||
      projection.attempts.some(
        (candidate) =>
          candidate.runId === run.id && candidate.attemptOrdinal >= command.attemptOrdinal,
      ) ||
      providerThread === undefined ||
      !eligibleRunRecovery(projection, run) ||
      (yield* stopReachedRun(command, command.threadId, run.id))
    )
      return;
    if (
      !(yield* hasPendingRunRecovery(run, projection.attempts, effectOutbox).pipe(
        mapDispatchError(command),
      ))
    )
      return;
    const now = yield* DateTime.now;
    const early = DateTime.toEpochMillis(now) < DateTime.toEpochMillis(run.recovery.nextAttemptAt);
    // A usage wait serves the person: it ends at once when they turn continuing off, and when it
    // comes due so late that resuming the work would surprise them.
    const ends =
      run.recovery.kind === "usage_limit" &&
      (!(yield* continueAfterUsageLimits) || isUsageLimitWaitOverdue(run.recovery, now));
    if (early && !ends) return;
    if (ends) {
      yield* emit(
        events,
        command,
      )({
        type: "run.updated",
        threadId: run.threadId,
        runId: run.id,
        ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: { ...withoutRunRecovery(run), status: "failed", completedAt: now },
      });
      yield* settleRecoveryRows(command, run, events, "failed");
      return early
        ? { effectTypes: ["run.recover" as const], reason: "Usage waits were turned off." }
        : undefined;
    }
    const adapter = yield* providerAdapters
      .get(run.providerInstanceId)
      .pipe(mapDispatchError(command));
    const capabilities = yield* adapter.getCapabilities().pipe(mapDispatchError(command));
    const delivery = projection.messages.find(
      (message) => message.id === run.userMessageId,
    )!.delivery;
    const continuation =
      delivery === "accepted"
        ? capabilities.turns.supportsEmptyContinuation === true
          ? ("empty" as const)
          : ("prompt" as const)
        : ("resend" as const);
    const attemptId = idAllocator.derive.runAttempt({
      runId: run.id,
      attemptOrdinal: command.attemptOrdinal,
    });
    const rootNodeId = idAllocator.derive.rootNodeAttempt({
      runId: run.id,
      attemptOrdinal: command.attemptOrdinal,
    });
    const policy = yield* runtimePolicy
      .resolve({ thread: projection.thread, modelSelection: run.modelSelection })
      .pipe(mapDispatchError(command));
    const cwd =
      policy.cwd ??
      projection.thread.worktreePath ??
      projection.providerSessions.find((session) => session.id === providerThread.providerSessionId)
        ?.cwd;
    if (cwd == null)
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Recovery has no execution directory.",
      });
    const scope = yield* checkpointService
      .prepareRootRunScope({
        threadId: command.threadId,
        runId: run.id,
        rootNodeId,
        providerThreadId: providerThread.id,
        cwd,
        createdAt: now,
      })
      .pipe(Effect.flatMap(checkpointService.ensureScope), mapDispatchError(command));
    const nextAttempt: OrchestrationV2RunAttempt = {
      id: attemptId,
      runId: run.id,
      attemptOrdinal: command.attemptOrdinal,
      rootNodeId,
      providerInstanceId: run.providerInstanceId,
      providerThreadId: providerThread.id,
      providerTurnId: null,
      reason: "provider_recovery",
      continuation,
      status: "pending",
      startedAt: null,
      completedAt: null,
    };
    const root: OrchestrationV2ExecutionNode = {
      id: rootNodeId,
      threadId: command.threadId,
      runId: run.id,
      parentNodeId: null,
      rootNodeId,
      kind: "root_turn",
      status: "pending",
      countsForRun: true,
      providerThreadId: providerThread.id,
      providerTurnId: null,
      nativeItemRef: null,
      runtimeRequestId: null,
      checkpointScopeId: scope.id,
      startedAt: null,
      completedAt: null,
    };
    const payloads = [
      {
        type: "run.updated" as const,
        payload: { ...run, status: "starting" as const, rootNodeId, activeAttemptId: attemptId },
      },
      { type: "run-attempt.created" as const, payload: nextAttempt },
      { type: "node.updated" as const, payload: root },
      { type: "checkpoint-scope.created" as const, payload: scope },
    ];
    for (const event of payloads)
      yield* emit(
        events,
        command,
      )({
        ...event,
        threadId: command.threadId,
        runId: run.id,
        nodeId: rootNodeId,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
      });
    yield* Ref.update(effects, (existing) => [
      ...existing,
      {
        id: `effect:provider-turn.start:${run.id}:${command.attemptOrdinal}`,
        commandId: command.commandId,
        threadId: command.threadId,
        // A usage wait released its tree's capacity; continuing accepted work takes it back.
        request: {
          type: "provider-turn.start" as const,
          runId: run.id,
          activationClass: "continuation" as const,
        },
      },
    ]);
  });

  const dispatchSteerIntoRun = (input: {
    readonly command: Extract<
      OrchestrationV2Command,
      {
        readonly type:
          | "message.dispatch"
          | "queued-message.promote-to-steer"
          | "thread.model-selection.set"
          | "provider.switch";
      }
    >;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      | "runs"
      | "messages"
      | "providerSessions"
      | "providerThreads"
      | "providerTurns"
      | "subagents"
      | "attempts"
      | "nodes"
      | "thread"
      | "turnItems"
    >;
    readonly modelSelection: ModelSelection;
    readonly targetRunId: OrchestrationV2Run["id"];
    readonly messageId: OrchestrationV2ConversationMessage["id"];
    readonly text: string;
    readonly questionReplies?: OrchestrationV2ConversationMessage["questionReplies"];
    readonly attachments: ReadonlyArray<ChatAttachment>;
    readonly context?: import("@nodex/runtime-contracts").OrchestrationMessageContext | undefined;
    readonly createdBy: OrchestrationV2ConversationMessage["createdBy"];
    readonly creationSource: OrchestrationV2ConversationMessage["creationSource"];
    readonly scheduledTaskId?: OrchestrationV2ConversationMessage["scheduledTaskId"];
    readonly senderThreadId?: OrchestrationV2ConversationMessage["senderThreadId"];
    readonly respondedBy?: OrchestrationV2ConversationMessage["respondedBy"];
    readonly delegatedCompletion?: OrchestrationV2ConversationMessage["delegatedCompletion"];
    readonly delegatedQuestion?: OrchestrationV2ConversationMessage["delegatedQuestion"];
    readonly notification?: OrchestrationV2ConversationMessage["notification"];
    readonly forceRestart: boolean;
    readonly steeringSession?: ProviderAdapter.ProviderAdapterV2SessionRuntime;
    readonly skillInvocations?: OrchestrationV2ConversationMessage["skillInvocations"];
    readonly retainInput?: boolean;
    readonly modelPolicyOrigin?: OrchestrationV2Run["modelPolicyOrigin"];
  }) =>
    Effect.gen(function* () {
      const targetRun = input.projection.runs.find(
        (candidate) => candidate.id === input.targetRunId,
      );
      if (targetRun === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause: `Target run ${input.targetRunId} was not found.`,
        });
      }
      const refusal = steeringContentRefusal(input);
      if (refusal !== undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause: refusal,
        });
      }
      const steering = inspectRunSteering(input.projection, targetRun);
      if (steering.type !== "ready") {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause: steering.reason,
        });
      }
      const { rootNodeId, providerThread, providerSessionId, providerTurn, waitingRecovery } =
        steering;
      const targetMessage = input.projection.messages.find(
        (message) => message.id === targetRun.userMessageId,
      );
      const sessionOption =
        input.steeringSession === undefined
          ? yield* providerSessions.get(providerSessionId).pipe(mapDispatchError(input.command))
          : Option.some(input.steeringSession);
      if (Option.isNone(sessionOption) && !waitingRecovery) {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause: `Provider session ${providerThread.providerSessionId} is not active.`,
        });
      }

      const session = Option.getOrUndefined(sessionOption);
      const capabilities =
        session?.providerSession.capabilities ??
        (yield* providerAdapters.get(targetRun.providerInstanceId).pipe(
          Effect.flatMap((adapter) => adapter.getCapabilities()),
          mapDispatchError(input.command),
        ));
      const now = yield* DateTime.now;
      const emitEvent = emit(input.events, input.command);
      const selectionChanged = !modelSelectionsEqual(
        targetRun.modelSelection,
        input.modelSelection,
      );
      const providerInstanceChanged =
        targetRun.providerInstanceId !== input.modelSelection.instanceId;
      const selectionTransition =
        selectionChanged && !providerInstanceChanged
          ? yield* providerAdapters.get(targetRun.providerInstanceId).pipe(
              Effect.flatMap((adapter) =>
                adapter.planSelectionTransition({
                  current: targetRun.modelSelection,
                  target: input.modelSelection,
                  sessionCapabilities: capabilities,
                }),
              ),
              Effect.mapError(
                (cause) =>
                  new OrchestratorProviderAdapterError({
                    commandId: input.command.commandId,
                    providerInstanceId: targetRun.providerInstanceId,
                    cause,
                  }),
              ),
            )
          : null;
      if (selectionTransition?.type === "reject") {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause: selectionTransition.reason,
        });
      }
      const appendSteeringMessage = (messageInput: {
        readonly runId: OrchestrationV2Run["id"];
        readonly nodeId: OrchestrationV2ExecutionNode["id"];
        readonly providerTurnId: OrchestrationV2ProviderTurn["id"] | null;
        readonly providerThreadId: OrchestrationV2ProviderThread["id"];
        readonly providerInstanceId: ProviderInstanceId;
      }) =>
        Effect.gen(function* () {
          if (input.retainInput) return;
          const original = input.projection.messages.find(
            (message) => message.id === input.messageId,
          );
          const message: OrchestrationV2ConversationMessage = {
            createdBy: input.createdBy,
            creationSource: input.creationSource,
            ...(input.notification === undefined ? {} : { notification: input.notification }),
            ...(input.delegatedQuestion === undefined
              ? {}
              : { delegatedQuestion: input.delegatedQuestion }),
            ...(input.delegatedCompletion === undefined
              ? {}
              : { delegatedCompletion: input.delegatedCompletion }),
            ...(input.scheduledTaskId === undefined
              ? {}
              : { scheduledTaskId: input.scheduledTaskId }),
            ...(input.senderThreadId === undefined ? {} : { senderThreadId: input.senderThreadId }),
            ...(input.respondedBy === undefined ? {} : { respondedBy: input.respondedBy }),
            id: input.messageId,
            delivery: original?.delivery ?? "pending",
            threadId: input.command.threadId,
            runId: messageInput.runId,
            nodeId: messageInput.nodeId,
            role: "user",
            text: input.text,
            ...(input.questionReplies === undefined
              ? {}
              : { questionReplies: input.questionReplies }),
            ...(input.skillInvocations === undefined
              ? {}
              : { skillInvocations: input.skillInvocations }),
            attachments: input.attachments,
            ...(input.context ? { context: input.context } : {}),
            ...(original?.mods === undefined ? {} : { mods: original.mods }),
            streaming: false,
            createdAt: original?.createdAt ?? now,
            updatedAt: now,
          };
          const turnItem: OrchestrationV2TurnItem = {
            createdBy: input.createdBy,
            creationSource: input.creationSource,
            ...(input.scheduledTaskId === undefined
              ? {}
              : { scheduledTaskId: input.scheduledTaskId }),
            ...(input.senderThreadId === undefined ? {} : { senderThreadId: input.senderThreadId }),
            ...(input.respondedBy === undefined ? {} : { respondedBy: input.respondedBy }),
            id: idAllocator.derive.userTurnItem({ messageId: input.messageId }),
            threadId: input.command.threadId,
            runId: messageInput.runId,
            nodeId: messageInput.nodeId,
            providerThreadId: messageInput.providerThreadId,
            providerTurnId: messageInput.providerTurnId,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: yield* nextTurnItemOrdinal(input.projection),
            status: "completed",
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "user_message",
            messageId: input.messageId,
            delivery: original?.delivery ?? "pending",
            inputIntent:
              input.command.type === "queued-message.promote-to-steer"
                ? "promoted_queued_to_steer"
                : "steer",
            text: input.text,
            ...(input.questionReplies === undefined
              ? {}
              : { questionReplies: input.questionReplies }),
            attachments: input.attachments,
            ...(input.context ? { context: input.context } : {}),
            ...(original?.mods === undefined ? {} : { mods: original.mods }),
          };
          yield* emitEvent({
            type: "message.updated",
            threadId: input.command.threadId,
            runId: messageInput.runId,
            nodeId: messageInput.nodeId,
            providerInstanceId: messageInput.providerInstanceId,
            occurredAt: now,
            payload: message,
          });
          yield* emitEvent({
            type: "turn-item.updated",
            threadId: input.command.threadId,
            runId: messageInput.runId,
            nodeId: messageInput.nodeId,
            providerInstanceId: messageInput.providerInstanceId,
            occurredAt: now,
            payload: yield* makeNotificationTurnItem(turnItem, message, input.projection.subagents),
          });
        });

      // A selection the provider applies on its next turn restarts the run when
      // the provider can restart it. Otherwise the steer joins the running turn
      // and the selection waits for the next one, rather than failing the steer.
      const turnCapabilities = capabilities.turns;
      const selectionMustApplyNow =
        selectionChanged &&
        (providerInstanceChanged || selectionTransition?.type !== "apply_on_next_turn");
      const steeringPolicy = waitingRecovery
        ? "interrupt_restart"
        : yield* enforceCommandPolicy(input.command)(
            commandPolicy.decideSteeringExecution({
              commandId: input.command.commandId,
              threadId: input.command.threadId,
              providerInstanceId: targetRun.providerInstanceId,
              capabilities,
              forceRestart:
                input.forceRestart ||
                selectionMustApplyNow ||
                (selectionChanged &&
                  turnCapabilities.supportsInterrupt &&
                  turnCapabilities.supportsSteeringByInterruptRestart),
            }),
          );

      if (steeringPolicy === "active_steering" && providerTurn !== undefined) {
        // The steer's selection becomes the saved next-turn choice, even when it
        // matches the running run again. A delegated completion carries the
        // run's selection, not a user choice, so it never replaces the saved one.
        // The saved choice may name another instance, so it moves with the steer.
        const instanceChanged =
          input.projection.thread.providerInstanceId !== input.modelSelection.instanceId;
        if (
          input.delegatedCompletion === undefined &&
          input.notification === undefined &&
          (instanceChanged ||
            !modelSelectionsEqual(input.projection.thread.modelSelection, input.modelSelection))
        ) {
          yield* emitEvent({
            type: instanceChanged ? "thread.provider-switched" : "thread.model-selection-updated",
            threadId: input.command.threadId,
            providerInstanceId: input.modelSelection.instanceId,
            occurredAt: now,
            payload: {
              ...input.projection.thread,
              providerInstanceId: input.modelSelection.instanceId,
              modelSelection: input.modelSelection,
              updatedAt: now,
            },
          });
        }
        yield* appendSteeringMessage({
          runId: targetRun.id,
          nodeId: rootNodeId,
          providerTurnId: providerTurn.id,
          providerThreadId: providerThread.id,
          providerInstanceId: targetRun.providerInstanceId,
        });
        yield* Ref.update(input.effects, (existing) => [
          ...existing,
          {
            id: `effect:${input.command.commandId}:provider-turn.steer:${providerTurn.id}`,
            commandId: input.command.commandId,
            threadId: input.command.threadId,
            request: {
              type: "provider-turn.steer",
              // Notices enter at the next boundary; people's words reach the model now.
              delivery: runtimeNoticeSource(input) === undefined ? "prompt" : "boundary",
              runId: targetRun.id,
              activationClass: input.createdBy === "user" ? "person" : "continuation",
              modelPolicyOrigin: input.modelPolicyOrigin ?? "automatic",
              providerSessionId,
              providerThreadId: providerThread.id,
              providerTurnId: providerTurn.id,
              messageId: input.messageId,
            },
          } satisfies PendingOrchestrationEffectV2,
        ]);
        return;
      }

      const currentAttempt = input.projection.attempts.find(
        (candidate) => candidate.id === targetRun.activeAttemptId,
      );
      const currentRootNode = input.projection.nodes.find(
        (candidate) => candidate.id === rootNodeId,
      );
      const attemptOrdinal =
        Math.max(
          0,
          ...input.projection.attempts
            .filter((candidate) => candidate.runId === targetRun.id)
            .map((candidate) => candidate.attemptOrdinal),
        ) + 1;
      const nextAttemptId = idAllocator.derive.runAttempt({
        runId: targetRun.id,
        attemptOrdinal,
      });
      const nextRootNodeId = idAllocator.derive.rootNodeAttempt({
        runId: targetRun.id,
        attemptOrdinal,
      });
      let restartProviderThread = providerThread;
      let restartSessionTransition:
        | {
            readonly type: "replace";
            readonly replacementProviderSessionId: ProviderSessionId;
          }
        | { readonly type: "detach" }
        | null = null;
      let restartHandoff: OrchestrationV2ContextHandoff | null = null;
      let restartTransfer: OrchestrationV2ContextTransfer | null = null;
      const canResumeAcrossInstances =
        providerInstanceChanged &&
        providerThread.nativeThreadRef !== null &&
        (yield* providerSwitchService
          .plan({
            projection: {
              ...input.projection,
              thread: { ...input.projection.thread, modelSelection: targetRun.modelSelection },
            },
            targetModelSelection: input.modelSelection,
          })
          .pipe(mapDispatchError(input.command))).transition.type === "restart_and_resume";
      const requiresProviderThreadHandoff =
        (providerInstanceChanged && !canResumeAcrossInstances) ||
        selectionTransition?.type === "create_with_handoff";
      const requiresProviderSessionRestart =
        canResumeAcrossInstances || selectionTransition?.type === "restart_session";
      if (requiresProviderThreadHandoff) {
        const targetAdapter = yield* providerAdapters.get(input.modelSelection.instanceId).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorProviderAdapterError({
                commandId: input.command.commandId,
                providerInstanceId: input.modelSelection.instanceId,
                cause,
              }),
          ),
        );
        const targetCapabilities = yield* targetAdapter.getCapabilities().pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorProviderAdapterError({
                commandId: input.command.commandId,
                providerInstanceId: input.modelSelection.instanceId,
                cause,
              }),
          ),
        );
        yield* enforceCommandPolicy(input.command)(
          commandPolicy.ensureContextHandoff({
            commandId: input.command.commandId,
            threadId: input.command.threadId,
            providerInstanceId: input.modelSelection.instanceId,
            capabilities: targetCapabilities,
            strategy: "full_thread_summary",
          }),
        );
        const existingTargetProviderThread = rootProviderThreadsForProvider(
          input.projection,
          input.modelSelection.instanceId,
        ).find((candidate) => candidate.id !== providerThread.id);
        const targetProviderSessionId =
          existingTargetProviderThread?.providerSessionId ??
          (yield* mapDispatchError(input.command)(
            providerSessionIdFor({
              adapter: targetAdapter,
              providerInstanceId: input.modelSelection.instanceId,
              threadId: input.command.threadId,
            }),
          ));
        const targetProviderThreadBase: OrchestrationV2ProviderThread =
          existingTargetProviderThread === undefined
            ? {
                id: idAllocator.derive.providerThread({
                  driver: targetAdapter.driver,
                  nativeThreadId: `pending:${targetRun.id}:attempt:${attemptOrdinal}`,
                }),
                driver: targetAdapter.driver,
                providerInstanceId: input.modelSelection.instanceId,
                providerSessionId: targetProviderSessionId,
                appThreadId: input.command.threadId,
                ownerNodeId: null,
                nativeThreadRef: null,
                nativeConversationHeadRef: null,
                status: "not_loaded",
                firstRunOrdinal: targetRun.ordinal,
                lastRunOrdinal: targetRun.ordinal,
                handoffIds: [],
                forkedFrom: null,
                createdAt: now,
                updatedAt: now,
              }
            : {
                ...existingTargetProviderThread,
                providerSessionId: targetProviderSessionId,
                lastRunOrdinal: targetRun.ordinal,
                updatedAt: now,
              };
        const transferId = yield* mapDispatchError(input.command)(
          idAllocator.allocate.contextTransfer({
            sourceThreadId: input.command.threadId,
            targetThreadId: input.command.threadId,
            type: "provider_handoff",
          }),
        );
        restartHandoff = yield* contextHandoffService
          .prepareProviderHandoff({
            threadId: input.command.threadId,
            targetRunId: targetRun.id,
            transferId,
            fromProviderThreadIds: [providerThread.id],
            toProviderThreadId: targetProviderThreadBase.id,
            fromProviderInstanceId: targetRun.providerInstanceId,
            toProviderInstanceId: input.modelSelection.instanceId,
            coveredRunOrdinals: { from: 1, to: targetRun.ordinal },
            strategy: "full_thread_summary",
            items: [],
            preparedHistory: yield* readHandoffHistory(input.command.threadId, {
              scope: "conversation",
              runOrdinalTo: targetRun.ordinal,
              includeImported: hasImportedThreadHistory(input.projection.thread.historyOrigin),
            }),
            createdAt: now,
          })
          .pipe(mapDispatchError(input.command));
        restartProviderThread = {
          ...targetProviderThreadBase,
          handoffIds: Array.from(
            new Set([...targetProviderThreadBase.handoffIds, restartHandoff.id]),
          ),
        };
        restartTransfer = {
          id: transferId,
          type: "provider_handoff",
          sourceThreadId: input.command.threadId,
          targetThreadId: input.command.threadId,
          sourcePoint: contextSourcePointForRun(input.projection, targetRun),
          basePoint: null,
          sourceProviderInstanceId: targetRun.providerInstanceId,
          targetProviderInstanceId: input.modelSelection.instanceId,
          targetRunId: targetRun.id,
          status: "consumed",
          resolution: {
            strategy: "portable_context",
            contextHandoffId: restartHandoff.id,
          },
          createdBy: input.createdBy,
          error: null,
          createdAt: now,
          updatedAt: now,
          consumedAt: now,
        };
        restartSessionTransition = { type: "detach" };
      } else if (requiresProviderSessionRestart) {
        const nextProviderSessionId = yield* mapDispatchError(input.command)(
          idAllocator.allocate.providerSession({
            providerInstanceId: input.modelSelection.instanceId,
            threadId: input.command.threadId,
          }),
        );
        restartProviderThread = {
          ...providerThread,
          providerInstanceId: input.modelSelection.instanceId,
          providerSessionId: nextProviderSessionId,
          status: "not_loaded",
          updatedAt: now,
        };
        restartSessionTransition = {
          type: "replace",
          replacementProviderSessionId: nextProviderSessionId,
        };
      }
      const resolvedRuntimePolicy = yield* runtimePolicy
        .resolve({ thread: input.projection.thread, modelSelection: input.modelSelection })
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorDispatchError({
                commandId: input.command.commandId,
                commandType: input.command.type,
                cause,
              }),
          ),
        );
      const cwd =
        resolvedRuntimePolicy.cwd ??
        input.projection.thread.worktreePath ??
        session?.providerSession.cwd ??
        input.projection.providerSessions.find((session) => session.id === providerSessionId)?.cwd;
      if (cwd == null)
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause: "The next attempt has no execution directory.",
        });
      const checkpointScope = yield* checkpointService
        .prepareRootRunScope({
          threadId: input.command.threadId,
          runId: targetRun.id,
          rootNodeId: nextRootNodeId,
          providerThreadId: restartProviderThread.id,
          cwd,
          createdAt: now,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorDispatchError({
                commandId: input.command.commandId,
                commandType: input.command.type,
                cause,
              }),
          ),
        );
      const ensuredCheckpointScope = yield* checkpointService.ensureScope(checkpointScope).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorDispatchError({
              commandId: input.command.commandId,
              commandType: input.command.type,
              cause,
            }),
        ),
      );
      const restartedRun: OrchestrationV2Run = {
        ...withoutRunRecovery(targetRun),
        ...(input.modelPolicyOrigin === undefined
          ? {}
          : { modelPolicyOrigin: input.modelPolicyOrigin }),
        providerInstanceId: input.modelSelection.instanceId,
        modelSelection: input.modelSelection,
        providerThreadId: restartProviderThread.id,
        rootNodeId: nextRootNodeId,
        activeAttemptId: nextAttemptId,
        userMessageId: input.messageId,
        status: "starting",
        contextHandoffId: restartHandoff?.id ?? targetRun.contextHandoffId,
      };
      const nextAttempt: OrchestrationV2RunAttempt = {
        id: nextAttemptId,
        runId: targetRun.id,
        attemptOrdinal,
        rootNodeId: nextRootNodeId,
        providerInstanceId: input.modelSelection.instanceId,
        providerThreadId: restartProviderThread.id,
        providerTurnId: null,
        reason: "steering_restart",
        ...(input.retainInput
          ? {
              continuation:
                targetMessage?.delivery === "pending"
                  ? ("resend" as const)
                  : capabilities.turns.supportsEmptyContinuation === true &&
                      restartProviderThread.id === providerThread.id
                    ? ("empty" as const)
                    : ("prompt" as const),
            }
          : {}),
        status: "pending",
        startedAt: null,
        completedAt: null,
      };
      const nextRootNode: OrchestrationV2ExecutionNode = {
        id: nextRootNodeId,
        threadId: input.command.threadId,
        runId: targetRun.id,
        parentNodeId: null,
        rootNodeId: nextRootNodeId,
        kind: "root_turn",
        status: "pending",
        countsForRun: true,
        providerThreadId: restartProviderThread.id,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId: ensuredCheckpointScope.id,
        startedAt: null,
        completedAt: null,
      };
      if (currentAttempt !== undefined && currentAttempt.status !== "failed") {
        yield* emitEvent({
          type: "run-attempt.updated",
          threadId: input.command.threadId,
          runId: targetRun.id,
          nodeId: rootNodeId,
          providerInstanceId: targetRun.providerInstanceId,
          occurredAt: now,
          payload: { ...currentAttempt, status: "superseded", completedAt: now },
        });
      }
      if (currentRootNode !== undefined && currentRootNode.status !== "failed") {
        yield* emitEvent({
          type: "node.updated",
          threadId: input.command.threadId,
          runId: targetRun.id,
          nodeId: rootNodeId,
          providerInstanceId: targetRun.providerInstanceId,
          occurredAt: now,
          payload: { ...currentRootNode, status: "interrupted", completedAt: now },
        });
      }
      if (selectionChanged) {
        yield* emitEvent({
          type: providerInstanceChanged
            ? "thread.provider-switched"
            : "thread.model-selection-updated",
          threadId: input.command.threadId,
          providerInstanceId: input.modelSelection.instanceId,
          occurredAt: now,
          payload: {
            ...input.projection.thread,
            providerInstanceId: input.modelSelection.instanceId,
            modelSelection: input.modelSelection,
            updatedAt: now,
          },
        });
      }
      if (requiresProviderThreadHandoff || requiresProviderSessionRestart) {
        yield* emitEvent({
          type: "provider-thread.updated",
          threadId: input.command.threadId,
          driver: restartProviderThread.driver,
          providerInstanceId: input.modelSelection.instanceId,
          occurredAt: now,
          payload: restartProviderThread,
        });
      }
      if (restartHandoff !== null) {
        yield* emitEvent({
          type: "context-handoff.updated",
          threadId: input.command.threadId,
          runId: targetRun.id,
          providerInstanceId: input.modelSelection.instanceId,
          occurredAt: now,
          payload: restartHandoff,
        });
      }
      if (restartTransfer !== null) {
        yield* emitEvent({
          type: "context-transfer.created",
          threadId: input.command.threadId,
          runId: targetRun.id,
          providerInstanceId: input.modelSelection.instanceId,
          occurredAt: now,
          payload: restartTransfer,
        });
      }
      yield* emitEvent({
        type: "run.updated",
        threadId: input.command.threadId,
        runId: targetRun.id,
        nodeId: nextRootNodeId,
        providerInstanceId: input.modelSelection.instanceId,
        occurredAt: now,
        payload: restartedRun,
      });
      yield* emitEvent({
        type: "run-attempt.created",
        threadId: input.command.threadId,
        runId: targetRun.id,
        nodeId: nextRootNodeId,
        providerInstanceId: input.modelSelection.instanceId,
        occurredAt: now,
        payload: nextAttempt,
      });
      yield* emitEvent({
        type: "node.updated",
        threadId: input.command.threadId,
        runId: targetRun.id,
        nodeId: nextRootNodeId,
        providerInstanceId: input.modelSelection.instanceId,
        occurredAt: now,
        payload: nextRootNode,
      });
      yield* emitEvent({
        type: "checkpoint-scope.created",
        threadId: input.command.threadId,
        runId: targetRun.id,
        nodeId: nextRootNodeId,
        providerInstanceId: input.modelSelection.instanceId,
        occurredAt: now,
        payload: ensuredCheckpointScope,
      });
      yield* appendSteeringMessage({
        runId: targetRun.id,
        nodeId: nextRootNodeId,
        providerTurnId: null,
        providerThreadId: restartProviderThread.id,
        providerInstanceId: input.modelSelection.instanceId,
      });
      if (targetRun.recovery !== undefined)
        yield* settleRecoveryRows(input.command, targetRun, input.events, "cancelled");
      if (waitingRecovery) {
        yield* Ref.update(input.effects, (existing) => [
          ...existing,
          ...(restartSessionTransition === null
            ? []
            : [
                {
                  id: `effect:${input.command.commandId}:provider-session.detach:${providerSessionId}`,
                  commandId: input.command.commandId,
                  threadId: input.command.threadId,
                  request: {
                    type: "provider-session.detach" as const,
                    providerSessionId,
                    detail: "Selection change replaced the previous provider session.",
                  },
                },
              ]),
          {
            id: `effect:provider-turn.start:${targetRun.id}:${attemptOrdinal}`,
            commandId: input.command.commandId,
            threadId: input.command.threadId,
            request: {
              type: "provider-turn.start" as const,
              runId: targetRun.id,
              activationClass:
                input.createdBy === "user" ? ("person" as const) : ("continuation" as const),
            },
          },
        ]);
        return;
      }
      if (providerTurn === undefined) return;
      const interruptedAttemptId = targetRun.activeAttemptId;
      if (interruptedAttemptId === null) {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause: `Active run ${targetRun.id} has no attempt to interrupt.`,
        });
      }
      yield* Ref.update(input.effects, (existing) => [
        ...existing,
        {
          id: `effect:${input.command.commandId}:provider-turn.restart:${providerTurn.id}`,
          commandId: input.command.commandId,
          threadId: input.command.threadId,
          request: {
            type: "provider-turn.restart",
            providerSessionId,
            providerThreadId: providerThread.id,
            providerTurnId: providerTurn.id,
            interruptedAttemptId,
            runId: targetRun.id,
            activationClass: input.createdBy === "user" ? "person" : "continuation",
            ...(restartSessionTransition === null
              ? {}
              : { sessionTransition: restartSessionTransition }),
          },
        } satisfies PendingOrchestrationEffectV2,
      ]);
    });

  type MessageDispatch = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;

  /** Nodex did not let the message in. Its identity stays free, so it can be sent again. */
  const unadmitted =
    (command: OrchestrationV2ServerCommand) => (error: { readonly message: string }) => {
      const answer = Schema.is(ExecutionHost.ExecutionHostError)(error) ? error : undefined;
      const held = answer?.code === NODEX_FAILURE_CODES.messageHeld;
      return new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        reason: held
          ? "message_held"
          : answer && answer.retryable !== false
            ? "member_admission_unavailable"
            : "member_admission_refused",
        ...(held ? { heldBy: answer.heldBy ?? [] } : {}),
        cause: error.message,
      });
    };

  /**
   * Who wrote a message, from the call that carried it and never from its words. Admission and
   * guards share it, so nothing a person did not write passes as theirs.
   */
  const messageSender = Effect.fnUntraced(function* (
    command: MessageDispatch,
    continuationRunId: RunId | undefined,
  ) {
    const invocation = yield* ExecutionHost.MessageInvocation;
    const threadId = invocation.senderThreadId ?? command.senderThreadId;
    if (command.scheduledTaskId !== undefined) return { kind: "automation" } as const;
    const runId =
      continuationRunId ??
      (command.createdBy === "agent" && threadId === undefined
        ? command.continuationOfRunId
        : undefined);
    if (runId !== undefined) return { kind: "continuation", runId } as const;
    if (threadId !== undefined || command.createdBy === "agent")
      return {
        kind: "agent",
        threadId,
        runId:
          invocation.senderRunId === undefined
            ? (command.senderRunId ?? null)
            : invocation.senderRunId,
      } as const;
    return {
      kind: "member",
      ...(invocation.memberProof === undefined ? {} : { proof: invocation.memberProof }),
    } as const;
  });

  /** The chat a Thread belongs to, including one this same command creates. */
  const chatRootThreadId = Effect.fnUntraced(function* (
    command: OrchestrationV2ServerCommand,
    threadId: ThreadId,
    pending: ReadonlyArray<OrchestrationV2DomainEvent> = [],
  ) {
    const created = pending.find(
      (event) => event.type === "thread.created" && event.threadId === threadId,
    );
    const thread =
      created?.type === "thread.created"
        ? created.payload
        : yield* projectionStore.getThread(threadId).pipe(mapDispatchError(command));
    return thread.lineage.rootThreadId;
  });

  /** Shows the words to Mods' guards. Everything after this uses only what they return. */
  const guardWords = (
    command: OrchestrationV2ServerCommand,
    input: Parameters<typeof guardMessage>[0],
  ) => guardMessage(input).pipe(Effect.mapError(unadmitted(command)));

  // Every new message goes through this gate. Edits and queue promotion reuse the admitted ID.
  // The plan is still private until the command's event and effect transaction commits. Returns the
  // command with the words that were let in.
  const dispatchMessage = Effect.fn("orchestrationV2.admitMessage")(function* (
    submitted: MessageDispatch,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    continuationRunId?: RunId,
  ) {
    const admissible = requiresRuntimeMessageAdmission(submitted);
    const sender = yield* messageSender(submitted, continuationRunId);
    // A refused steer can move an already-admitted message to a new Run. Its original requester
    // still owns that message, even after the source call ends, and its words are already checked.
    const stored =
      admissible && submitted.continuationOfRunId !== undefined
        ? (yield* projectionStore
            .getThreadRecords(submitted.threadId, ["messages"], {
              messageIds: [submitted.messageId],
            })
            .pipe(mapDispatchError(submitted))).messages.find(
            (message) =>
              message.id === submitted.messageId &&
              message.role === "user" &&
              message.runId === submitted.continuationOfRunId,
          )
        : undefined;
    let command = submitted;
    let mods = stored?.mods ?? submitted.guarded?.mods;
    if (
      admissible &&
      stored === undefined &&
      submitted.guarded === undefined &&
      sender.kind !== "continuation" &&
      // An Agent's own program already has words that were typed into it.
      submitted.nativeInput === undefined
    ) {
      const guarded = yield* guardWords(submitted, {
        rootThreadId: yield* chatRootThreadId(
          submitted,
          submitted.threadId,
          yield* Ref.get(events),
        ),
        from: sender.kind === "member" ? "person" : sender.kind,
        without: submitted.withoutMods,
        rewritable: submitted.questionReplies === undefined,
        content: {
          text: submitted.text,
          context: submitted.context,
          attachments: submitted.attachments,
          answers: submitted.questionReplies?.replies.map(({ answer }) => answer),
        },
      });
      const { text, context, attachments, answers } = guarded.content;
      command = {
        ...submitted,
        text,
        attachments,
        ...(context === undefined ? {} : { context }),
        ...(submitted.questionReplies === undefined || answers === undefined
          ? {}
          : {
              questionReplies: {
                ...submitted.questionReplies,
                replies: submitted.questionReplies.replies.map((reply, index) => ({
                  ...reply,
                  answer: answers[index] ?? "",
                })),
              },
            }),
      };
      mods = guarded.mods;
    }
    yield* planMessageDispatch(command, events, effects);
    if (mods !== undefined)
      yield* Ref.update(events, (planned) =>
        planned.map((event) => {
          if (event.type === "message.updated" && event.payload.id === command.messageId)
            return { ...event, payload: { ...event.payload, mods } };
          if (
            event.type === "turn-item.updated" &&
            event.payload.type === "user_message" &&
            event.payload.messageId === command.messageId
          )
            return { ...event, payload: { ...event.payload, mods } };
          return event;
        }),
      );
    const { admitMessage } = executionHost;
    if (!admitMessage || !admissible || stored !== undefined) return command;
    const pending = yield* Ref.get(events);
    const projectsInput = pending.some(
      (event) =>
        event.type === "message.updated" &&
        event.payload.role === "user" &&
        event.threadId === command.threadId &&
        event.payload.id === command.messageId,
    );
    if (!projectsInput) return command;
    let requester: ExecutionHost.RuntimeMessageAdmission["requester"];
    if (sender.kind === "agent") {
      if (sender.threadId === undefined)
        return yield* unadmitted(command)({
          message: "Nodex could not identify which Agent sent this message.",
        });
      const senderThread = yield* projectionStore
        .getThreadShell(ThreadId.make(sender.threadId))
        .pipe(mapDispatchError(command));
      requester = {
        kind: "agent",
        threadId: sender.threadId,
        ...(senderThread ? { rootThreadId: senderThread.lineage.rootThreadId } : {}),
        runId: sender.runId,
      };
      // The dispatch plan has already proved that a continued Run belongs to the target Thread.
    } else requester = sender;
    yield* admitMessage({
      rootThreadId: yield* chatRootThreadId(command, command.threadId, pending),
      messageId: command.messageId,
      requester,
    }).pipe(Effect.mapError(unadmitted(command)));
    if (requester.kind === "member" && command.createdBy === "user") {
      const timing = yield* MessageDeliveryTiming;
      const queued = pending.some(
        (event) =>
          (event.type === "run.created" || event.type === "run.updated") &&
          event.payload.userMessageId === command.messageId &&
          event.payload.status === "queued",
      );
      yield* timing?.admit(command.threadId, command.messageId, queued) ?? Effect.void;
    }
    return command;
  });

  const planMessageDispatch = (
    command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) =>
    Effect.gen(function* () {
      let projection = yield* getProjectionWithPendingEvents(command.threadId, events, command);
      const continuationOfRunId = command.continuationOfRunId ?? command.manualContinuationOfRunId;
      if (
        continuationOfRunId !== undefined &&
        !projection.runs.some((run) => run.id === continuationOfRunId)
      )
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Continuation source Run does not belong to this Thread.",
        });
      const callerSelection = command.senderThreadId
        ? yield* projectionStore
            .getThreadRecords(command.senderThreadId, ["runs"], {
              runIds: command.senderRunId ? [command.senderRunId] : [],
            })
            .pipe(
              Effect.map((sender) =>
                command.senderRunId
                  ? sender.runs.find((run) => run.id === command.senderRunId)?.modelSelection
                  : sender.thread.modelSelection,
              ),
              Effect.catch(() => Effect.succeed(undefined)),
            )
        : command.createdBy === "agent"
          ? projection.thread.modelSelection
          : undefined;
      const policySourceRun = command.restartContinuationOfRunId
        ? projection.runs.find((run) => run.id === command.restartContinuationOfRunId)
        : undefined;
      const authenticated = (yield* ExecutionHost.McpTurnAdmission)?.actor;
      const modelPolicyOrigin =
        (yield* RetainedModelPolicyOrigin) ??
        (policySourceRun
          ? (policySourceRun.modelPolicyOrigin ?? "automatic")
          : yield* modelPolicy.origin(
              authenticated !== undefined ||
                command.createdBy === "agent" ||
                command.senderThreadId !== undefined,
              authenticated?.providerInstanceId ?? callerSelection?.instanceId,
            ));

      // Capture admission once, independently of later steering and execution attempts.
      // Message provenance determines who started work; model authority remains independent.
      const startedByPerson = policySourceRun
        ? policySourceRun.startedByPerson === true
        : command.createdBy === "user" &&
          authenticated === undefined &&
          command.senderThreadId === undefined &&
          command.delegatedCompletion === undefined &&
          command.scheduledTaskId === undefined;

      if (command.manualContinuationOfRunId !== undefined) {
        const source = projection.runs.find((run) => run.id === command.manualContinuationOfRunId);
        const limited = latestRootProviderFailure(source ?? null, projection.turnItems);
        if (
          command.dispatchMode.type !== "start_immediately" ||
          source === undefined ||
          (source.status !== "interrupted" &&
            !(source.status === "failed" && limited?.class === "usage_limit")) ||
          latestExecutedRun(projection.runs)?.id !== source.id ||
          projection.thread.archivedAt !== null ||
          projection.thread.deletedAt !== null ||
          projection.runtimeRequests.some((request) => request.status === "pending")
        ) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "This thread can no longer be resumed from that run.",
          });
        }
      }
      if (command.restartContinuationOfRunId !== undefined) {
        const source = projection.runs.find((run) => run.id === command.restartContinuationOfRunId);
        if (
          !source ||
          source.status !== "cancelled" ||
          isRestartNoteSource(source, projection.providerTurns) ||
          projection.thread.archivedAt !== null ||
          projection.thread.deletedAt !== null ||
          projection.thread.providerInstanceId !== source.providerInstanceId ||
          // Held queued runs never started; they wait behind the continuation.
          projection.runs.some(
            (run) => run.id !== source.id && run.status !== "queued" && runRanAfter(run, source),
          ) ||
          (yield* stopReachedRun(command, command.threadId, source.id))
        ) {
          // Preserve the current row so stale automatic deliveries receive an
          // accepted receipt without changing work or repeatedly retrying.
          yield* emit(
            events,
            command,
          )({
            type: "thread.metadata-updated",
            threadId: command.threadId,
            occurredAt: yield* DateTime.now,
            payload: projection.thread,
          });
          return;
        }
      }

      const continuedTaskId = projection.runs.find(
        (run) => run.id === command.restartContinuationOfRunId,
      )?.delegatedTaskId;

      if (projection.thread.settledOverride !== null) {
        const now = yield* DateTime.now;
        const thread: OrchestrationV2AppThread = {
          ...projection.thread,
          settledOverride: null,
          settledAt: null,
          unsettledAt:
            projection.thread.settledOverride === "active"
              ? (projection.thread.unsettledAt ?? null)
              : now,
          updatedAt: now,
        };
        yield* emit(
          events,
          command,
        )({
          type: "thread.unsettled",
          threadId: command.threadId,
          providerInstanceId: thread.providerInstanceId,
          occurredAt: now,
          payload: thread,
        });
        projection = yield* getProjectionWithPendingEvents(command.threadId, events, command);
      }
      if (projection.thread.snoozedUntil != null) {
        const now = yield* DateTime.now;
        const thread: OrchestrationV2AppThread = {
          ...projection.thread,
          snoozedUntil: null,
          snoozedAt: null,
          updatedAt: now,
        };
        yield* emit(
          events,
          command,
        )({
          type: "thread.unsnoozed",
          threadId: command.threadId,
          providerInstanceId: thread.providerInstanceId,
          occurredAt: now,
          payload: thread,
        });
        projection = yield* getProjectionWithPendingEvents(command.threadId, events, command);
      }
      const modelSelection = command.modelSelection ?? projection.thread.modelSelection;
      const interactionMode = command.interactionMode ?? projection.thread.interactionMode;
      if (command.steerTarget !== undefined && command.interactionMode !== undefined)
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "An interaction mode change requires a new Turn.",
        });
      const deliveryIntent =
        command.interactionMode === undefined ? command.deliveryIntent : undefined;
      const requestedMode =
        command.interactionMode === undefined || command.dispatchMode.type === "defer_start"
          ? command.dispatchMode
          : { type: "queue_after_active" as const };
      const explicitSteer =
        deliveryIntent === "steer" &&
        requestedMode.type !== "defer_start" &&
        requestedMode.type !== "queue_after_active" &&
        !isRuntimeDeliveryMessage(command);
      if (
        explicitSteer &&
        (yield* projectionStore.isExecutionPaused(command.threadId).pipe(mapDispatchError(command)))
      )
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Work paused before the steer could be sent.",
        });
      if (command.steerMiss !== undefined) {
        const original = projection.messages.find((message) => message.id === command.messageId);
        if (original?.runId !== command.steerMiss.runId || original.delivery !== "pending")
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Steer fallback does not match a pending admitted message.",
          });
        yield* startNextQueuedRun(command.threadId, {
          failedRunId: command.steerMiss.runId,
          recordHoldOnly: true,
        });
      }
      const steerTarget =
        explicitSteer && command.steerTarget
          ? findSteerTarget(projection.runs, command.steerTarget)
          : undefined;
      if (explicitSteer && command.steerTarget && steerTarget === undefined)
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "The opening message for this steer was not sent.",
        });
      if (steerTarget && (yield* stopReachedRun(command, command.threadId, steerTarget.id)))
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "The target reply was stopped.",
        });
      let dispatchMode = resolveMessageDispatchIntent(
        projection,
        requestedMode,
        deliveryIntent === "steer" && !explicitSteer ? undefined : deliveryIntent,
        steerTarget,
        command.steerMiss?.providerTurnId,
      );
      if (explicitSteer && dispatchMode.type === "queue_after_active") {
        const target = projection.runs.find((run) => run.id === dispatchMode.steerTargetRunId);
        const readiness =
          target && inspectRunSteering(projection, target, command.steerMiss?.providerTurnId);
        if (readiness?.type !== "awaiting_turn")
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause:
              readiness?.type === "blocked"
                ? readiness.reason
                : "The current reply cannot be steered.",
          });
      }
      const steerRefusal = steeringContentRefusal(command);
      if (
        steerRefusal !== undefined &&
        dispatchMode.type !== "start_immediately" &&
        dispatchMode.type !== "defer_start"
      ) {
        if (explicitSteer)
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: steerRefusal,
          });
        if (deliveryIntent === "auto") dispatchMode = { type: "queue_after_active" };
      }
      if (!explicitSteer && dispatchMode.type === "steer_active") {
        const targetRunId = dispatchMode.targetRunId;
        const target = projection.runs.find((run) => run.id === targetRunId);
        const turn = latestProviderTurnForAttempt(
          projection.providerTurns.filter((candidate) => candidate.nodeId === target?.rootNodeId),
          target?.activeAttemptId,
        );
        // The client may still show a running turn while its completion is being
        // projected. Preserve the submission as a new turn when steering is too late.
        if (
          target !== undefined &&
          (target.status === "completed" ||
            ((target.status === "running" || target.status === "waiting") &&
              turn !== undefined &&
              turn.status === "completed"))
        ) {
          dispatchMode = { type: "start_immediately" };
        }
      }
      // A restart continuation resumes the interrupted turn, so it starts
      // immediately rather than queueing like other wakes.
      if (
        command.notification !== undefined &&
        (!isNoticeAuthor(command, command.notification) ||
          (dispatchMode.type !== "queue_after_active" &&
            !(
              command.restartContinuationOfRunId !== undefined &&
              dispatchMode.type === "start_immediately"
            )))
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: isHostNotification(command.notification)
            ? "Wait and followed-thread notices must be server-created system messages."
            : "Notifications must be server- or provider-created queued messages.",
        });
      }
      if (command.delegatedQuestion !== undefined) {
        const { taskId, requestId } = command.delegatedQuestion;
        const task = projection.subagents.find(
          (task) => task.id === taskId && task.origin === "app_owned",
        );
        if (
          command.creationSource !== "server" ||
          command.notification?.source.kind !== "delegated_task"
        ) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Question notices must be server-created delegated notifications.",
          });
        }
        if (
          task?.childThreadId == null ||
          task.completionDelivery?.state === "disposed" ||
          task.receivedQuestionIds?.includes(requestId)
        )
          return;
        const request = yield* projectionStore
          .getRuntimeRequest(task.childThreadId, requestId)
          .pipe(mapDispatchError(command));
        if (request?.kind !== "user_input" || request.status !== "pending") return;
        if (
          command.continuationOfRunId === undefined &&
          projection.messages.some((message) => message.id === command.messageId)
        )
          return;
        // A waiting tool owns delivery until it returns; ending the wait emits a catch-up event.
        if (
          projection.runs.some(
            (run) =>
              ["preparing", "starting", "running"].includes(run.status) &&
              run.id === task.runId &&
              (run.taskQuestionWaits?.length ?? 0) > 0,
          )
        )
          return;
      }
      let delegatedCompletion:
        | OrchestrationV2ConversationMessage["delegatedCompletion"]
        | undefined;
      if (command.delegatedCompletion !== undefined) {
        const requestedCompletion = command.delegatedCompletion;
        if (
          command.createdBy !== "agent" ||
          command.creationSource !== "server" ||
          dispatchMode.type !== "queue_after_active"
        ) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Delegated completion delivery must be a server-created queued message.",
          });
        }
        const parentRun = projection.runs.find(
          (candidate) => candidate.id === requestedCompletion.parentRunId,
        );
        const delivery = parentRun?.delegatedCompletion?.delivery;
        if (
          parentRun?.delegatedCompletion?.disposition !== "open" ||
          delivery === null ||
          delivery === undefined ||
          delivery.generation !== requestedCompletion.generation ||
          delivery.messageId !== command.messageId ||
          (projection.messages.some((candidate) => candidate.id === command.messageId) &&
            !isUndeliveredMailboxSteer(projection, command.messageId))
        ) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Delegated completion delivery is no longer dispatchable.",
          });
        }
        delegatedCompletion = projection.messages.find(
          (message) => message.id === command.messageId,
        )?.delegatedCompletion ?? {
          parentRunId: requestedCompletion.parentRunId,
          generation: delivery.generation,
          taskIds: delivery.taskIds,
        };
      }
      // Route every notice under the thread lock, using the live session's
      // capabilities. Never interrupt/restart a turn for a notice.
      const notice = joinsRunningReply(command);
      let declinedProviderTurnId: OrchestrationV2ProviderTurn["id"] | undefined;
      if (notice && dispatchMode.type === "queue_after_active") {
        const entry = yield* noticeEntryTurn(command.threadId, projection).pipe(
          mapDispatchError(command),
        );
        // A notice whose steer this very Turn declined still points at that Turn; it waits in
        // the queue, which remembers the Turn so that only a later one is offered it again.
        if (
          entry !== undefined &&
          command.continuationOfRunId === entry.run.id &&
          projection.messages.some(
            (message) => message.id === command.messageId && message.runId === entry.run.id,
          ) &&
          (yield* projectionStore
            .getThreadRecords(command.threadId, ["turnItems"], {
              turnItemIds: [idAllocator.derive.userTurnItem({ messageId: command.messageId })],
            })
            .pipe(mapDispatchError(command))).turnItems.some(
            (item) => item.providerTurnId === entry.providerTurn.id,
          )
        )
          declinedProviderTurnId = entry.providerTurn.id;
        else if (entry !== undefined)
          dispatchMode = { type: "steer_active", targetRunId: entry.run.id };
      }
      // A retried steer reuses its persisted payload, even if sibling results changed.
      const previousCompletionMessage =
        delegatedCompletion === undefined
          ? undefined
          : projection.messages.find((message) => message.id === command.messageId);
      const wake =
        delegatedCompletion === undefined || previousCompletionMessage !== undefined
          ? undefined
          : delegatedCompletionWakeDetail(
              delegatedCompletion.taskIds,
              (yield* projectionStore
                .getThreadRecords(command.threadId, ["subagents"], {
                  subagentIds: delegatedCompletion.taskIds,
                })
                .pipe(mapDispatchError(command))).subagents,
            );
      const openQuestionDetails: string[] = [];
      if (wake !== undefined && delegatedCompletion !== undefined) {
        for (const taskId of delegatedCompletion.taskIds) {
          const task = projection.subagents.find((task) => task.id === taskId);
          if (task?.childThreadId == null) continue;
          const child = yield* projectionStore
            .getThreadRecords(task.childThreadId, ["runtimeRequests"], {
              pendingUserQuestions: true,
            })
            .pipe(mapDispatchError(command));
          const items: OrchestrationV2TurnItem[] = [];
          for (const request of child.runtimeRequests) {
            const context = yield* projectionStore
              .getRuntimeResponseContext(task.childThreadId, request.id)
              .pipe(mapDispatchError(command));
            if (context.item !== undefined) items.push(context.item);
          }
          const questions = pendingTaskQuestions(child.runtimeRequests, items);
          if (questions.length === 0) continue;
          openQuestionDetails.push(
            `Task ${taskId} still has open questions:\n${questions.map((q) => `${q.requestId}: ${q.preview}`).join("\n")}\nUse task_question respond or dismiss. Answering starts a follow-up task when it needs a new turn; that task's result will wake you.`,
          );
        }
      }
      const dispatchText =
        previousCompletionMessage?.text ??
        [wake?.text ?? command.text, ...openQuestionDetails].join("\n\n");
      if (delegatedCompletion !== undefined && wake !== undefined) {
        delegatedCompletion = { ...delegatedCompletion, inlinedResults: wake.inlinedResults };
      }
      const delivery =
        projection.messages.find((message) => message.id === command.messageId)?.delivery ??
        "pending";
      // Command projections leave plans out, so read the source plan directly.
      const sourcePlanArtifact =
        command.sourcePlanRef === undefined
          ? undefined
          : yield* projectionStore
              .getPlan(command.sourcePlanRef.threadId, command.sourcePlanRef.planId)
              .pipe(mapDispatchError(command));
      const sourcePlan = sourcePlanArtifact?.kind === "proposed_plan" ? sourcePlanArtifact : null;
      if (command.sourcePlanRef !== undefined && sourcePlan === null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Proposed plan ${command.sourcePlanRef.planId} does not exist on thread ${command.sourcePlanRef.threadId}.`,
        });
      }
      if (sourcePlan !== null && sourcePlan.status !== "active") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Proposed plan ${sourcePlan.id} is not active.`,
        });
      }
      const completeSourcePlan = (occurredAt: DateTime.Utc) =>
        sourcePlan === null
          ? Effect.void
          : emit(
              events,
              command,
            )({
              type: "plan.updated",
              threadId: sourcePlan.threadId,
              ...(sourcePlan.runId === null ? {} : { runId: sourcePlan.runId }),
              nodeId: sourcePlan.nodeId,
              occurredAt,
              payload: { ...sourcePlan, status: "completed" },
            });

      let steeringSession: ProviderAdapter.ProviderAdapterV2SessionRuntime | undefined;
      if (
        explicitSteer &&
        (dispatchMode.type === "steer_active" || dispatchMode.type === "restart_active")
      ) {
        const targetRunId = dispatchMode.targetRunId;
        const target = projection.runs.find((run) => run.id === targetRunId);
        const steering = target === undefined ? undefined : inspectRunSteering(projection, target);
        if (steering?.type === "ready" && !steering.waitingRecovery) {
          const session = yield* providerSessions
            .get(steering.providerSessionId)
            .pipe(mapDispatchError(command));
          if (
            Option.isSome(session) &&
            canSteerWithCapabilities(session.value.providerSession.capabilities.turns)
          ) {
            steeringSession = session.value;
            if (
              dispatchMode.type === "restart_active" &&
              !canSteerWithCapabilities(session.value.providerSession.capabilities.turns, true)
            )
              dispatchMode = { type: "steer_active", targetRunId };
          } else {
            return yield* new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause: "The current reply cannot be steered.",
            });
          }
        }
      }
      if (dispatchMode.type === "steer_active" || dispatchMode.type === "restart_active") {
        yield* dispatchSteerIntoRun({
          modelPolicyOrigin,
          command,
          events,
          effects,
          projection,
          // A notice joins the Run on that Run's selection; a different one would restart it.
          modelSelection: !notice
            ? modelSelection
            : (projection.runs.find((run) => run.id === dispatchMode.targetRunId)?.modelSelection ??
              modelSelection),
          delegatedCompletion,
          ...(command.delegatedQuestion === undefined
            ? {}
            : { delegatedQuestion: command.delegatedQuestion }),
          notification: command.notification,
          targetRunId: dispatchMode.targetRunId,
          messageId: command.messageId,
          text: dispatchText,
          ...(command.skillInvocations === undefined
            ? {}
            : { skillInvocations: command.skillInvocations }),
          ...(command.questionReplies === undefined
            ? {}
            : { questionReplies: command.questionReplies }),
          ...(command.context ? { context: command.context } : {}),
          attachments: command.attachments,
          createdBy: command.createdBy,
          creationSource: command.creationSource,
          ...(command.scheduledTaskId === undefined
            ? {}
            : { scheduledTaskId: command.scheduledTaskId }),
          ...(command.senderThreadId === undefined
            ? {}
            : { senderThreadId: command.senderThreadId }),
          ...(command.respondedBy === undefined ? {} : { respondedBy: command.respondedBy }),
          ...(steeringSession === undefined ? {} : { steeringSession }),
          forceRestart: dispatchMode.type === "restart_active",
        });
        return;
      }

      const activeProviderThread = projection.providerThreads.find(
        (candidate) =>
          candidate.id === projection.thread.activeProviderThreadId &&
          candidate.status !== "closed",
      );
      const activeRun =
        explicitSteer && dispatchMode.type === "start_immediately"
          ? undefined
          : projection.runs.find(isBlockingRun);
      // A message queued during worktree setup can arrive after that setup failed
      // without a worktree. It waits, held, like the messages queued before the
      // failure, instead of starting in the project checkout.
      const latestRun = latestExecutedRun(projection.runs);
      const worktreeMissingRun =
        activeRun === undefined &&
        dispatchMode.type === "queue_after_active" &&
        (latestRun?.status === "failed" || latestRun?.status === "interrupted") &&
        latestRun.workspacePreparation?.type === "worktree" &&
        projection.thread.worktreePath === null
          ? latestRun
          : undefined;
      const queueBehindRun = activeRun ?? worktreeMissingRun;
      const pendingMergeBackTransfers = pendingMergeBackTransfersForThread(projection);
      const shouldQueue =
        queueBehindRun !== undefined &&
        (dispatchMode.type === "defer_start" ||
          dispatchMode.type === "start_immediately" ||
          dispatchMode.type === "queue_after_active");
      if (shouldQueue) {
        if (pendingMergeBackTransfers.length > 0) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Thread ${command.threadId} has a pending merge-back transfer; queued merge-back consumption is not implemented yet.`,
          });
        }
        const queueProviderThread =
          activeProviderThread ??
          projection.providerThreads.find(
            (candidate) => candidate.id === queueBehindRun.providerThreadId,
          );
        if (queueProviderThread === undefined) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Active run ${queueBehindRun.id} has no provider thread for queued dispatch.`,
          });
        }
        const now = yield* DateTime.now;
        const ordinal = nextRunOrdinal(projection);
        const runId = idAllocator.derive.run({ threadId: command.threadId, ordinal });
        const targetProviderThread =
          modelSelection.instanceId === queueProviderThread.providerInstanceId
            ? queueProviderThread
            : rootProviderThreadsForProvider(projection, modelSelection.instanceId)[0];
        const queuedAdapter = yield* providerAdapters
          .get(modelSelection.instanceId)
          .pipe(mapDispatchError(command));
        const selectedProviderSession =
          targetProviderThread?.providerSessionId === null ||
          targetProviderThread?.providerSessionId === undefined
            ? undefined
            : projection.providerSessions.find(
                (candidate) => candidate.id === targetProviderThread.providerSessionId,
              );
        const queuedCapabilities =
          selectedProviderSession?.capabilities ??
          (yield* queuedAdapter.getCapabilities().pipe(mapDispatchError(command)));
        if (!explicitSteer && command.steerMiss === undefined)
          yield* enforceCommandPolicy(command)(
            commandPolicy.ensureQueuedMessages({
              commandId: command.commandId,
              threadId: command.threadId,
              providerInstanceId: modelSelection.instanceId,
              capabilities: queuedCapabilities,
            }),
          );
        const queuedProviderThread: OrchestrationV2ProviderThread = targetProviderThread ?? {
          id: idAllocator.derive.providerThread({
            driver: queuedAdapter.driver,
            nativeThreadId: `pending:${runId}`,
          }),
          driver: queuedAdapter.driver,
          providerInstanceId: modelSelection.instanceId,
          providerSessionId: null,
          appThreadId: command.threadId,
          ownerNodeId: null,
          nativeThreadRef: null,
          nativeConversationHeadRef: null,
          status: "not_loaded",
          firstRunOrdinal: null,
          lastRunOrdinal: null,
          handoffIds: [],
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
        };
        const attemptId = idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 });
        const rootNodeId = idAllocator.derive.rootNode({ runId });
        const checkpointScope =
          queueBehindRun.status === "preparing" || worktreeMissingRun !== undefined
            ? null
            : yield* runtimePolicy.resolve({ thread: projection.thread, modelSelection }).pipe(
                Effect.flatMap((resolvedRuntimePolicy) =>
                  checkpointService.prepareRootRunScope({
                    threadId: command.threadId,
                    runId,
                    rootNodeId,
                    providerThreadId: queuedProviderThread.id,
                    cwd:
                      resolvedRuntimePolicy.cwd ??
                      selectedProviderSession?.cwd ??
                      projection.thread.worktreePath ??
                      process.cwd(),
                    createdAt: now,
                  }),
                ),
                Effect.mapError(
                  (cause) =>
                    new OrchestratorDispatchError({
                      commandId: command.commandId,
                      commandType: command.type,
                      cause,
                    }),
                ),
              );
        const steerTargetRunId = explicitSteer ? queueBehindRun.id : undefined;
        const run: OrchestrationV2Run = {
          startedByPerson,
          modelPolicyOrigin,
          id: runId,
          threadId: command.threadId,
          ordinal,
          providerInstanceId: modelSelection.instanceId,
          modelSelection,
          providerThreadId: queuedProviderThread.id,
          userMessageId: command.messageId,
          rootNodeId,
          activeAttemptId: attemptId,
          status: "queued",
          ...(steerTargetRunId === undefined ? {} : { steerTargetRunId }),
          ...(declinedProviderTurnId === undefined ? {} : { declinedProviderTurnId }),
          // A waiting Steer or notice may still join a running Turn, which adds no task. It
          // records its delegated follow-up only once it starts a Run of its own.
          ...(projection.thread.lineage.relationshipToParent === "subagent" &&
          (steerTargetRunId !== undefined
            ? command.scheduledTaskId === undefined &&
              command.notification === undefined &&
              command.restartContinuationOfRunId === undefined &&
              (command.createdBy === "user" ||
                (command.creationSource === "mcp" &&
                  command.senderThreadId === projection.thread.lineage.parentThreadId))
            : notice && canRecordSubagentFollowup(command))
            ? {
                deferredDelegatedFollowup: {
                  commandId: command.commandId,
                  senderRunId: command.createdBy === "agent" ? (command.senderRunId ?? null) : null,
                },
              }
            : {}),
          ...(command.interactionMode === undefined ? {} : { interactionMode }),
          ...(steerTargetRunId === undefined &&
          (worktreeMissingRun !== undefined || hasHeldQueue(projection.runs))
            ? { queueHeld: true }
            : {}),
          queuePosition:
            Math.max(
              0,
              ...projection.runs
                .filter((candidate) => candidate.status === "queued")
                .map((candidate) => candidate.queuePosition ?? candidate.ordinal),
            ) + 1,
          requestedAt: now,
          startedAt: null,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
          ...(command.sourcePlanRef === undefined ? {} : { sourcePlanRef: command.sourcePlanRef }),
          ...(command.nativeInput === undefined ? {} : { nativeInput: command.nativeInput }),
          ...(continuationOfRunId === undefined ? {} : { continuationOfRunId }),
          ...(command.restartContinuationOfRunId === undefined
            ? {}
            : { restartContinuationOfRunId: command.restartContinuationOfRunId }),
          ...(continuedTaskId === undefined ? {} : { delegatedTaskId: continuedTaskId }),
        };
        const attempt: OrchestrationV2RunAttempt = {
          id: attemptId,
          runId,
          attemptOrdinal: 1,
          rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          providerThreadId: queuedProviderThread.id,
          providerTurnId: null,
          reason: "initial",
          status: "pending",
          startedAt: null,
          completedAt: null,
        };
        const rootNode: OrchestrationV2ExecutionNode = {
          id: rootNodeId,
          threadId: command.threadId,
          runId,
          parentNodeId: null,
          rootNodeId,
          kind: "root_turn",
          status: "pending",
          countsForRun: true,
          providerThreadId: queuedProviderThread.id,
          providerTurnId: null,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: checkpointScope?.id ?? null,
          startedAt: null,
          completedAt: null,
        };
        const message: OrchestrationV2ConversationMessage = {
          createdBy: command.createdBy,
          creationSource: command.creationSource,
          ...(command.scheduledTaskId === undefined
            ? {}
            : { scheduledTaskId: command.scheduledTaskId }),
          ...(command.senderThreadId === undefined
            ? {}
            : { senderThreadId: command.senderThreadId }),
          ...(command.respondedBy === undefined ? {} : { respondedBy: command.respondedBy }),
          id: command.messageId,
          ...(delivery === undefined ? {} : { delivery }),
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          role: "user",
          text: dispatchText,
          ...(command.skillInvocations === undefined
            ? {}
            : { skillInvocations: command.skillInvocations }),
          ...(command.questionReplies === undefined
            ? {}
            : { questionReplies: command.questionReplies }),
          ...(command.context ? { context: command.context } : {}),
          attachments: command.attachments,
          streaming: false,
          createdAt: now,
          updatedAt: now,
          ...(delegatedCompletion === undefined ? {} : { delegatedCompletion }),
          ...(command.notification === undefined ? {} : { notification: command.notification }),
          ...(command.delegatedQuestion === undefined
            ? {}
            : { delegatedQuestion: command.delegatedQuestion }),
        };
        const emitEvent = emit(events, command);
        if (targetProviderThread === undefined) {
          yield* emitEvent({
            type: "provider-thread.updated",
            threadId: command.threadId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: queuedProviderThread,
          });
        }
        yield* emitEvent({
          type: "run.created",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: run,
        });
        yield* completeSourcePlan(now);
        yield* emitEvent({
          type: "run-attempt.created",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: attempt,
        });
        yield* emitEvent({
          type: "node.updated",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: rootNode,
        });
        if (checkpointScope !== null) {
          yield* emitEvent({
            type: "checkpoint-scope.created",
            threadId: command.threadId,
            runId,
            nodeId: rootNodeId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: yield* checkpointService.ensureScope(checkpointScope).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestratorDispatchError({
                    commandId: command.commandId,
                    commandType: command.type,
                    cause,
                  }),
              ),
            ),
          });
        }
        yield* emitEvent({
          type: "message.updated",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: message,
        });
        const existingItem = projection.turnItems.find(
          (item) => item.type === "user_message" && item.messageId === command.messageId,
        );
        // The persisted steer is already part of its target's transcript. Promotion and a fresh
        // start both update this same user item, with the original client identity.
        if (steerTargetRunId !== undefined) {
          yield* Ref.update(effects, (existing) => [
            ...existing,
            steerExpiry(
              command,
              runId,
              Math.min(
                DateTime.toEpochMillis(now),
                command.steerSubmittedAtMs ?? DateTime.toEpochMillis(now),
              ),
            ),
          ]);
          yield* emitEvent({
            type: "turn-item.updated",
            threadId: command.threadId,
            runId: steerTargetRunId,
            occurredAt: now,
            payload: {
              type: "user_message",
              id: existingItem?.id ?? idAllocator.derive.userTurnItem({ messageId: message.id }),
              threadId: command.threadId,
              runId: steerTargetRunId,
              nodeId: queueBehindRun.rootNodeId,
              providerThreadId: queueBehindRun.providerThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal:
                existingItem?.runId === steerTargetRunId
                  ? existingItem.ordinal
                  : yield* nextTurnItemOrdinal(projection),
              status: "completed",
              title: null,
              messageId: message.id,
              text: message.text,
              attachments: message.attachments,
              ...(message.context ? { context: message.context } : {}),
              createdBy: message.createdBy,
              creationSource: message.creationSource,
              ...(message.scheduledTaskId === undefined
                ? {}
                : { scheduledTaskId: message.scheduledTaskId }),
              ...(message.senderThreadId === undefined
                ? {}
                : { senderThreadId: message.senderThreadId }),
              ...(message.respondedBy === undefined ? {} : { respondedBy: message.respondedBy }),
              ...(message.questionReplies === undefined
                ? {}
                : { questionReplies: message.questionReplies }),
              inputIntent: "pending_steer",
              delivery: "pending",
              startedAt: existingItem?.startedAt ?? now,
              completedAt: now,
              updatedAt: now,
            },
          });
          return;
        }
        if (existingItem?.type === "user_message") {
          yield* emitEvent({
            type: "turn-item.updated",
            threadId: command.threadId,
            runId,
            nodeId: rootNodeId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: {
              ...existingItem,
              runId,
              nodeId: rootNodeId,
              providerThreadId: queuedProviderThread.id,
              providerTurnId: null,
              inputIntent: "queued_turn",
              updatedAt: now,
            },
          });
        }
        return;
      }
      const pendingForkTransfer = pendingForkTransferForThread(projection);
      const isProviderSwitch =
        activeProviderThread !== undefined &&
        activeProviderThread.providerInstanceId !== modelSelection.instanceId;
      const pendingMergeBackSourceThreadIds = new Set(
        pendingMergeBackTransfers.map((transfer) => transfer.sourceThreadId),
      );
      if (pendingMergeBackSourceThreadIds.size > 1) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} has pending merge-back transfers from multiple forks.`,
        });
      }
      const pendingMergeBackTransfer = latestContextTransfer(pendingMergeBackTransfers);
      const supersededMergeBackTransfers = pendingMergeBackTransfers.filter(
        (transfer) => transfer.id !== pendingMergeBackTransfer?.id,
      );
      const now = yield* DateTime.now;
      if (projection.thread.interactionMode !== interactionMode) {
        const thread = { ...projection.thread, interactionMode, updatedAt: now };
        yield* emit(
          events,
          command,
        )({
          type: "thread.interaction-mode-updated",
          threadId: command.threadId,
          providerInstanceId: thread.providerInstanceId,
          occurredAt: now,
          payload: thread,
        });
        projection = { ...projection, thread };
      }
      if (
        !modelSelectionsEqual(projection.thread.modelSelection, modelSelection) ||
        projection.thread.providerInstanceId !== modelSelection.instanceId
      ) {
        yield* emit(
          events,
          command,
        )({
          type:
            projection.thread.providerInstanceId === modelSelection.instanceId
              ? "thread.model-selection-updated"
              : "thread.provider-switched",
          threadId: command.threadId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: {
            ...projection.thread,
            providerInstanceId: modelSelection.instanceId,
            modelSelection,
            updatedAt: now,
          },
        });
      }
      const ordinal = nextRunOrdinal(projection);
      const runId = idAllocator.derive.run({ threadId: command.threadId, ordinal });
      const latestCompletedRun = projection.runs.findLast((run) => run.status === "completed");
      const latestHandoffRun = projection.runs.findLast(isHandoffSourceRun);
      const promoted = projection.thread.promotedSideChatContext !== undefined;
      const needsCapturedPrefix =
        projection.thread.capturedContext &&
        activeProviderThread === undefined &&
        pendingForkTransfer === undefined &&
        (!promoted || latestHandoffRun === undefined);
      const legacyImportHistory = needsCapturedPrefix
        ? capturedSideChatForHandoff(
            yield* projectionStore
              .getSideChatContext(command.threadId)
              .pipe(mapDispatchError(command)),
            promoted,
          )
        : hasImportedThreadHistory(projection.thread.historyOrigin) &&
            latestCompletedRun === undefined
          ? yield* readHandoffHistory(command.threadId, {
              scope: "local",
              runIds: [],
              includeImported: true,
              includeConversationSummary: true,
            })
          : null;
      // Account overlays share native history. Selection commands may already
      // have updated the app thread, so classify against the native thread's owner.
      const switchPlan = isProviderSwitch
        ? yield* providerSwitchService
            .plan({
              projection: {
                ...projection,
                thread: {
                  ...projection.thread,
                  modelSelection: {
                    ...projection.thread.modelSelection,
                    instanceId: activeProviderThread.providerInstanceId,
                  },
                },
              },
              targetModelSelection: modelSelection,
            })
            .pipe(mapDispatchError(command))
        : null;
      const canResumeAcrossInstances =
        isProviderSwitch &&
        activeProviderThread.nativeThreadRef !== null &&
        switchPlan?.transition.type === "restart_and_resume";

      if (
        pendingForkTransfer === undefined &&
        pendingMergeBackTransfer === undefined &&
        !isProviderSwitch &&
        (latestHandoffRun === undefined ||
          (activeProviderThread?.lastRunOrdinal ?? 0) >= latestHandoffRun.ordinal)
      ) {
        const adapter = yield* providerAdapters.get(modelSelection.instanceId).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorProviderAdapterError({
                commandId: command.commandId,
                providerInstanceId: modelSelection.instanceId,
                cause,
              }),
          ),
        );
        const providerSessionId =
          activeProviderThread?.providerSessionId ??
          (yield* mapDispatchError(command)(
            providerSessionIdFor({
              adapter,
              providerInstanceId: modelSelection.instanceId,
              threadId: command.threadId,
            }),
          ));
        const providerThreadId =
          activeProviderThread?.id ??
          idAllocator.derive.providerThread({
            driver: adapter.driver,
            nativeThreadId: `pending:${runId}`,
          });
        const legacyImportHandoff =
          (projection.thread.capturedContext !== undefined &&
            (legacyImportHistory?.sourceItemCount ?? 0) > 0) ||
          shouldPrepareLegacyImportHandoff({
            historyOrigin: projection.thread.historyOrigin,
            hasCompletedRun: latestCompletedRun !== undefined,
            legacyImportItemCount: legacyImportHistory?.sourceItemCount ?? 0,
          })
            ? yield* contextHandoffService
                .prepareLegacyImport({
                  threadId: command.threadId,
                  targetRunId: runId,
                  toProviderThreadId: providerThreadId,
                  toProviderInstanceId: modelSelection.instanceId,
                  items: [],
                  preparedHistory: legacyImportHistory!,
                  createdAt: now,
                })
                .pipe(mapDispatchError(command))
            : null;
        const providerThread: OrchestrationV2ProviderThread =
          activeProviderThread === undefined
            ? {
                id: providerThreadId,
                driver: adapter.driver,
                providerInstanceId: modelSelection.instanceId,
                providerSessionId,
                appThreadId: command.threadId,
                ownerNodeId: null,
                nativeThreadRef: null,
                nativeConversationHeadRef: null,
                status: "not_loaded",
                firstRunOrdinal: ordinal,
                lastRunOrdinal: ordinal,
                handoffIds: legacyImportHandoff === null ? [] : [legacyImportHandoff.id],
                forkedFrom: null,
                createdAt: now,
                updatedAt: now,
              }
            : {
                ...activeProviderThread,
                providerSessionId,
                lastRunOrdinal: ordinal,
                handoffIds: appendContextHandoffId(
                  activeProviderThread.handoffIds,
                  legacyImportHandoff?.id ?? null,
                ),
                updatedAt: now,
              };
        const attemptId = idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 });
        const rootNodeId = idAllocator.derive.rootNode({ runId });
        const checkpointScope =
          dispatchMode.type === "defer_start"
            ? null
            : yield* runtimePolicy
                .resolve({
                  thread: projection.thread,
                  modelSelection,
                })
                .pipe(
                  mapDispatchError(command),
                  Effect.flatMap((resolvedRuntimePolicy) =>
                    checkpointService.prepareRootRunScope({
                      threadId: command.threadId,
                      runId,
                      rootNodeId,
                      providerThreadId,
                      cwd:
                        resolvedRuntimePolicy.cwd ??
                        projection.thread.worktreePath ??
                        process.cwd(),
                      createdAt: now,
                    }),
                  ),
                  mapDispatchError(command),
                );
        const run: OrchestrationV2Run = {
          startedByPerson,
          modelPolicyOrigin,
          id: runId,
          threadId: command.threadId,
          ordinal,
          providerInstanceId: modelSelection.instanceId,
          modelSelection,
          providerThreadId,
          userMessageId: command.messageId,
          rootNodeId,
          activeAttemptId: attemptId,
          status: dispatchMode.type === "defer_start" ? "preparing" : "starting",
          ...(command.interactionMode === undefined ? {} : { interactionMode }),
          queuePosition: null,
          requestedAt: now,
          startedAt: null,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: legacyImportHandoff?.id ?? null,
          ...(command.sourcePlanRef === undefined ? {} : { sourcePlanRef: command.sourcePlanRef }),
          ...(command.nativeInput === undefined ? {} : { nativeInput: command.nativeInput }),
          ...(continuationOfRunId === undefined ? {} : { continuationOfRunId }),
          ...(command.restartContinuationOfRunId === undefined
            ? {}
            : { restartContinuationOfRunId: command.restartContinuationOfRunId }),
          ...(dispatchMode.type === "defer_start" && dispatchMode.workspaceStrategy !== undefined
            ? { workspacePreparation: dispatchMode.workspaceStrategy }
            : {}),
          ...(continuedTaskId === undefined ? {} : { delegatedTaskId: continuedTaskId }),
          ...wakeWorkStartedAt(projection.runs, command),
        };
        const attempt: OrchestrationV2RunAttempt = {
          id: attemptId,
          runId,
          attemptOrdinal: 1,
          rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          providerThreadId,
          providerTurnId: null,
          reason: "initial",
          status: "pending",
          startedAt: null,
          completedAt: null,
        };
        const rootNode: OrchestrationV2ExecutionNode = {
          id: rootNodeId,
          threadId: command.threadId,
          runId,
          parentNodeId: null,
          rootNodeId,
          kind: "root_turn",
          status: "pending",
          countsForRun: true,
          providerThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: checkpointScope?.id ?? null,
          startedAt: null,
          completedAt: null,
        };
        const message: OrchestrationV2ConversationMessage = {
          createdBy: command.createdBy,
          creationSource: command.creationSource,
          ...(command.scheduledTaskId === undefined
            ? {}
            : { scheduledTaskId: command.scheduledTaskId }),
          ...(command.senderThreadId === undefined
            ? {}
            : { senderThreadId: command.senderThreadId }),
          ...(command.respondedBy === undefined ? {} : { respondedBy: command.respondedBy }),
          id: command.messageId,
          ...(delivery === undefined ? {} : { delivery }),
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          role: "user",
          text: dispatchText,
          ...(command.skillInvocations === undefined
            ? {}
            : { skillInvocations: command.skillInvocations }),
          ...(command.questionReplies === undefined
            ? {}
            : { questionReplies: command.questionReplies }),
          ...(command.context ? { context: command.context } : {}),
          attachments: command.attachments,
          streaming: false,
          createdAt: now,
          updatedAt: now,
          ...(delegatedCompletion === undefined ? {} : { delegatedCompletion }),
          ...(command.notification === undefined ? {} : { notification: command.notification }),
          ...(command.delegatedQuestion === undefined
            ? {}
            : { delegatedQuestion: command.delegatedQuestion }),
        };
        const turnItem: OrchestrationV2TurnItem = {
          createdBy: command.createdBy,
          creationSource: command.creationSource,
          ...(command.scheduledTaskId === undefined
            ? {}
            : { scheduledTaskId: command.scheduledTaskId }),
          ...(command.senderThreadId === undefined
            ? {}
            : { senderThreadId: command.senderThreadId }),
          ...(command.respondedBy === undefined ? {} : { respondedBy: command.respondedBy }),
          id: idAllocator.derive.userTurnItem({ messageId: command.messageId }),
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: yield* nextTurnItemOrdinal(projection),
          status: "completed",
          title: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "user_message",
          messageId: command.messageId,
          ...(delivery === undefined ? {} : { delivery }),
          inputIntent: "turn_start",
          text: dispatchText,
          ...(command.questionReplies === undefined
            ? {}
            : { questionReplies: command.questionReplies }),
          ...(command.context ? { context: command.context } : {}),
          attachments: command.attachments,
        };
        const preparationTurnItem: OrchestrationV2TurnItem | null =
          dispatchMode.type === "defer_start"
            ? {
                id: idAllocator.derive.turnItemFromProviderItem({
                  driver: adapter.driver,
                  nativeItemId: `workspace-preparation:${runId}`,
                }),
                threadId: command.threadId,
                runId,
                nodeId: rootNodeId,
                providerThreadId,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: turnItem.ordinal + 1,
                status: "running",
                title: WORKSPACE_PREPARATION_INPUT,
                noticeCode: "workspace",
                startedAt: now,
                completedAt: null,
                updatedAt: now,
                type: "command_execution",
                input: WORKSPACE_PREPARATION_INPUT,
              }
            : null;
        const emitEvent = emit(events, command);
        yield* emitEvent({
          type: "provider-thread.updated",
          threadId: command.threadId,
          driver: adapter.driver,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: providerThread,
        });
        if (legacyImportHandoff !== null) {
          yield* emitEvent({
            type: "context-handoff.updated",
            threadId: command.threadId,
            runId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: legacyImportHandoff,
          });
        }
        yield* emitEvent({
          type: "run.created",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: run,
        });
        yield* completeSourcePlan(now);
        yield* emitEvent({
          type: "run-attempt.created",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: attempt,
        });
        yield* emitEvent({
          type: "node.updated",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: rootNode,
        });
        if (checkpointScope !== null) {
          yield* emitEvent({
            type: "checkpoint-scope.created",
            threadId: command.threadId,
            runId,
            nodeId: rootNodeId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: checkpointScope,
          });
        }
        yield* emitEvent({
          type: "message.updated",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: message,
        });
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: yield* makeNotificationTurnItem(turnItem, message, projection.subagents),
        });
        yield* Effect.forEach(
          yield* continuedStepsEvents(
            run,
            message,
            (preparationTurnItem ?? turnItem).ordinal + 1,
            now,
          ),
          emitEvent,
          { discard: true },
        );
        if (preparationTurnItem !== null) {
          yield* emitEvent({
            type: "turn-item.updated",
            threadId: command.threadId,
            runId,
            nodeId: rootNodeId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: preparationTurnItem,
          });
        }
        const pendingEffect = {
          id: `effect:${command.commandId}:provider-turn.start:${runId}`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: { type: "provider-turn.start", runId },
        } satisfies PendingOrchestrationEffectV2;
        if (dispatchMode.type !== "defer_start") {
          yield* Ref.update(effects, (existing) => [...existing, pendingEffect]);
        }
        return;
      }
      const sourceProjection =
        pendingForkTransfer === undefined
          ? null
          : yield* projectionStore
              .getMessageDispatchProjection({
                threadId: pendingForkTransfer.sourceThreadId,
                runIds:
                  pendingForkTransfer.sourcePoint.runId === undefined
                    ? []
                    : [pendingForkTransfer.sourcePoint.runId],
                taskIds: [],
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestratorProjectionError({
                      threadId: pendingForkTransfer.sourceThreadId,
                      cause,
                    }),
                ),
              );
      const sourceRun =
        pendingForkTransfer?.sourcePoint.runId === undefined || sourceProjection === null
          ? null
          : (sourceProjection.runs.find(
              (candidate) => candidate.id === pendingForkTransfer.sourcePoint.runId,
            ) ?? null);
      const sourceProviderThread =
        sourceProjection === null || sourceRun === null
          ? undefined
          : providerThreadForRun(sourceProjection, sourceRun);
      const sourceProviderTurnId =
        sourceProjection === null || sourceRun === null || sourceRun.activeAttemptId === null
          ? undefined
          : (latestProviderTurnForAttempt(sourceProjection.providerTurns, sourceRun.activeAttemptId)
              ?.id ??
            sourceProjection.attempts.find(
              (candidate) => candidate.id === sourceRun.activeAttemptId,
            )?.providerTurnId ??
            undefined);
      if (pendingForkTransfer !== undefined) {
        if (sourceRun === null) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Pending fork transfer ${pendingForkTransfer.id} has no resolvable source Run.`,
          });
        }
        if (pendingForkTransfer.sourceProviderInstanceId === null) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Pending fork transfer ${pendingForkTransfer.id} has no source provider.`,
          });
        }
      }

      const adapter = yield* providerAdapters.get(modelSelection.instanceId).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorProviderAdapterError({
              commandId: command.commandId,
              providerInstanceId: modelSelection.instanceId,
              cause,
            }),
        ),
      );
      const targetProviderThread =
        isProviderSwitch && !canResumeAcrossInstances
          ? rootProviderThreadsForProvider(projection, modelSelection.instanceId)[0]
          : activeProviderThread;
      const providerSessionId =
        (canResumeAcrossInstances ? undefined : targetProviderThread?.providerSessionId) ??
        (yield* mapDispatchError(command)(
          providerSessionIdFor({
            adapter,
            providerInstanceId: modelSelection.instanceId,
            threadId: command.threadId,
          }),
        ));
      const existingProviderSession = projection.providerSessions.find(
        (candidate) => candidate.id === providerSessionId,
      );
      const resolvedRuntimePolicy = yield* runtimePolicy
        .resolve({ thread: projection.thread, modelSelection })
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorDispatchError({
                commandId: command.commandId,
                commandType: command.type,
                cause,
              }),
          ),
        );

      const capabilities = yield* adapter.getCapabilities().pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorProviderAdapterError({
              commandId: command.commandId,
              providerInstanceId: modelSelection.instanceId,
              cause,
            }),
        ),
      );
      const nativeForkBoundary =
        pendingForkTransfer === undefined || sourceRun === null
          ? null
          : yield* projectionStore
              .getNativeForkBoundary(pendingForkTransfer.sourceThreadId, sourceRun.id)
              .pipe(mapDispatchError(command));
      const forkExecution =
        pendingForkTransfer === undefined || sourceRun === null
          ? null
          : yield* enforceCommandPolicy(command)(
              commandPolicy.decideForkExecution({
                commandId: command.commandId,
                threadId: command.threadId,
                providerInstanceId: modelSelection.instanceId,
                capabilities,
                sameProvider:
                  pendingForkTransfer.sourceProviderInstanceId === modelSelection.instanceId,
                hasStrongNativeSource:
                  nativeForkBoundary?.nativeIncarnationMatches !== false &&
                  sourceProviderThread?.nativeThreadRef?.strength === "strong",
                sourceRunStatus: sourceRun.status,
                fromSpecificTurn: sourceRun !== null,
              }),
            );
      const canResolveForkNatively = forkExecution === "native_fork";
      const requiresPortableFork = forkExecution === "portable_context";

      if (canResolveForkNatively) {
        yield* enforceCommandPolicy(command)(
          commandPolicy.ensureNativeFork({
            commandId: command.commandId,
            threadId: command.threadId,
            providerInstanceId: modelSelection.instanceId,
            capabilities,
            fromSpecificTurn: sourceRun !== null,
          }),
        );
      }

      const ensuredProviderThread: OrchestrationV2ProviderThread =
        targetProviderThread === undefined
          ? {
              id: idAllocator.derive.providerThread({
                driver: adapter.driver,
                nativeThreadId: `pending:${runId}`,
              }),
              driver: adapter.driver,
              providerInstanceId: modelSelection.instanceId,
              providerSessionId,
              appThreadId: command.threadId,
              ownerNodeId: null,
              nativeThreadRef: null,
              nativeConversationHeadRef: null,
              status: "not_loaded",
              firstRunOrdinal: ordinal,
              lastRunOrdinal: ordinal,
              handoffIds: [],
              forkedFrom:
                canResolveForkNatively && sourceProviderThread !== undefined
                  ? {
                      providerThreadId: sourceProviderThread.id,
                      ...(sourceProviderTurnId === undefined
                        ? {}
                        : { providerTurnId: sourceProviderTurnId }),
                    }
                  : null,
              createdAt: now,
              updatedAt: now,
            }
          : {
              ...targetProviderThread,
              providerInstanceId: modelSelection.instanceId,
              providerSessionId,
              updatedAt: now,
            };
      const portableForkHistory =
        !requiresPortableFork || sourceProjection === null || sourceRun === null
          ? null
          : ((projection.thread.capturedContext
              ? yield* projectionStore
                  .getSideChatContext(command.threadId)
                  .pipe(mapDispatchError(command))
              : null) ??
            (yield* readHandoffHistory(sourceProjection.thread.id, {
              scope: "conversation",
              runOrdinalTo: sourceRun.ordinal,
              asOfRunOrdinalTo: true,
              historyRevision:
                projection.thread.forkedFrom?.type === "run"
                  ? projection.thread.forkedFrom.sourceHistoryRevision
                  : undefined,
              includeImported: hasImportedThreadHistory(sourceProjection.thread.historyOrigin),
            })));
      const portableForkHandoff =
        !requiresPortableFork ||
        pendingForkTransfer === undefined ||
        sourceProjection === null ||
        sourceRun === null
          ? null
          : yield* contextHandoffService
              .prepareProviderHandoff({
                threadId: command.threadId,
                targetRunId: runId,
                transferId: pendingForkTransfer.id,
                fromProviderThreadIds:
                  sourceProviderThread === undefined ? [] : [sourceProviderThread.id],
                toProviderThreadId: ensuredProviderThread.id,
                fromProviderInstanceId: sourceRun.providerInstanceId,
                toProviderInstanceId: modelSelection.instanceId,
                coveredRunOrdinals: portableForkHistory!.coveredRunOrdinals,
                strategy: "full_thread_summary",
                items: [],
                preparedHistory: portableForkHistory!,
                createdAt: now,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestratorDispatchError({
                      commandId: command.commandId,
                      commandType: command.type,
                      cause,
                    }),
                ),
              );
      // Rewind can leave a provider row whose native conversation has been retired.
      const needsFullContext =
        ensuredProviderThread.nativeThreadRef === null ||
        (isProviderSwitch && pendingMergeBackTransfer !== undefined);
      const targetLastCompletedRun =
        targetProviderThread === undefined
          ? null
          : yield* projectionStore
              .getLastDeliveredRun(command.threadId, targetProviderThread.id)
              .pipe(mapDispatchError(command));
      const providerSwitchHistory =
        canResumeAcrossInstances ||
        latestHandoffRun === undefined ||
        (!needsFullContext &&
          !isProviderSwitch &&
          (targetLastCompletedRun?.ordinal ?? 0) >= latestHandoffRun.ordinal)
          ? null
          : yield* readHandoffHistory(command.threadId, {
              scope: "conversation",
              runOrdinalFrom: (needsFullContext ? 0 : (targetLastCompletedRun?.ordinal ?? 0)) + 1,
              runOrdinalTo: latestHandoffRun.ordinal,
              runStatuses: ["completed", "failed", "interrupted"],
              includeImported:
                latestCompletedRun !== undefined &&
                needsFullContext &&
                hasImportedThreadHistory(projection.thread.historyOrigin),
            });
      const providerSwitchTransferId =
        providerSwitchHistory === null ||
        providerSwitchHistory.sourceRunCount === 0 ||
        latestHandoffRun === undefined
          ? null
          : yield* mapDispatchError(command)(
              idAllocator.allocate.contextTransfer({
                sourceThreadId: command.threadId,
                targetThreadId: command.threadId,
                type: "provider_handoff",
              }),
            );
      if (providerSwitchTransferId !== null) {
        yield* enforceCommandPolicy(command)(
          commandPolicy.ensureContextHandoff({
            commandId: command.commandId,
            threadId: command.threadId,
            providerInstanceId: modelSelection.instanceId,
            capabilities,
            strategy: needsFullContext ? "full_thread_summary" : "delta_context",
          }),
        );
      }
      const providerSwitchHandoff =
        providerSwitchTransferId === null || latestHandoffRun === undefined
          ? null
          : yield* contextHandoffService
              .prepareProviderHandoff({
                threadId: command.threadId,
                targetRunId: runId,
                transferId: providerSwitchTransferId,
                fromProviderThreadIds: providerSwitchHistory!.fromProviderThreadIds,
                toProviderThreadId: ensuredProviderThread.id,
                fromProviderInstanceId: latestHandoffRun.providerInstanceId,
                toProviderInstanceId: modelSelection.instanceId,
                coveredRunOrdinals: providerSwitchHistory!.coveredRunOrdinals,
                strategy: needsFullContext ? "full_thread_summary" : "delta_since_target_last_seen",
                items: [],
                preparedHistory: providerSwitchHistory!,
                createdAt: now,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestratorDispatchError({
                      commandId: command.commandId,
                      commandType: command.type,
                      cause,
                    }),
                ),
              );
      const legacyImportRecoveryHandoff =
        (isProviderSwitch || needsFullContext) &&
        !canResumeAcrossInstances &&
        latestCompletedRun === undefined &&
        (legacyImportHistory?.sourceItemCount ?? 0) > 0
          ? yield* contextHandoffService
              .prepareLegacyImport({
                threadId: command.threadId,
                targetRunId: runId,
                toProviderThreadId: ensuredProviderThread.id,
                toProviderInstanceId: modelSelection.instanceId,
                items: [],
                preparedHistory: legacyImportHistory!,
                createdAt: now,
              })
              .pipe(mapDispatchError(command))
          : null;
      const providerThread: OrchestrationV2ProviderThread = {
        ...ensuredProviderThread,
        status: "active",
        firstRunOrdinal: ensuredProviderThread.firstRunOrdinal ?? ordinal,
        lastRunOrdinal: ordinal,
        handoffIds: [
          ...ensuredProviderThread.handoffIds,
          ...[portableForkHandoff, providerSwitchHandoff, legacyImportRecoveryHandoff].flatMap(
            (handoff) => (handoff === null ? [] : [handoff.id]),
          ),
        ],
        updatedAt: now,
      };

      const attemptId = idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 });
      const rootNodeId = idAllocator.derive.rootNode({ runId });
      const emitEvent = emit(events, command);
      const mergeBackSourceProjection =
        pendingMergeBackTransfer === undefined
          ? null
          : yield* projectionStore
              .getMessageDispatchProjection({
                threadId: pendingMergeBackTransfer.sourceThreadId,
                runIds:
                  pendingMergeBackTransfer.sourcePoint.runId === undefined
                    ? []
                    : [pendingMergeBackTransfer.sourcePoint.runId],
                taskIds: [],
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestratorProjectionError({
                      threadId: pendingMergeBackTransfer.sourceThreadId,
                      cause,
                    }),
                ),
              );
      const mergeBackSourceRun =
        pendingMergeBackTransfer?.sourcePoint.runId === undefined ||
        mergeBackSourceProjection === null
          ? null
          : (mergeBackSourceProjection.runs.find(
              (candidate) => candidate.id === pendingMergeBackTransfer.sourcePoint.runId,
            ) ?? null);
      if (pendingMergeBackTransfer !== undefined && mergeBackSourceRun === null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Pending merge-back transfer ${pendingMergeBackTransfer.id} has no resolvable source run.`,
        });
      }
      const mergeBackSourceProviderThread =
        mergeBackSourceProjection === null || mergeBackSourceRun === null
          ? undefined
          : providerThreadForRun(mergeBackSourceProjection, mergeBackSourceRun);
      if (pendingMergeBackTransfer !== undefined && mergeBackSourceProviderThread === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Pending merge-back transfer ${pendingMergeBackTransfer.id} has no resolvable source provider thread.`,
        });
      }
      if (pendingMergeBackTransfer !== undefined) {
        yield* enforceCommandPolicy(command)(
          commandPolicy.ensureContextHandoff({
            commandId: command.commandId,
            threadId: command.threadId,
            providerInstanceId: modelSelection.instanceId,
            capabilities,
            strategy: "fork_delta_context",
          }),
        );
      }
      const mergeBackHistory =
        mergeBackSourceProjection === null || mergeBackSourceRun === null
          ? null
          : yield* readHandoffHistory(mergeBackSourceProjection.thread.id, {
              scope: "local",
              runOrdinalTo: mergeBackSourceRun.ordinal,
              asOfRunOrdinalTo: true,
              includeSummary: true,
            });
      const mergeBackHandoff =
        pendingMergeBackTransfer === undefined ||
        mergeBackSourceProjection === null ||
        mergeBackSourceRun === null ||
        mergeBackSourceProviderThread === undefined
          ? null
          : yield* contextHandoffService
              .prepareForkDelta({
                sourceThreadId: pendingMergeBackTransfer.sourceThreadId,
                targetThreadId: command.threadId,
                targetRunId: runId,
                transferId: pendingMergeBackTransfer.id,
                fromProviderThreadIds: [mergeBackSourceProviderThread.id],
                toProviderThreadId: providerThread.id,
                fromProviderInstanceId: mergeBackSourceRun.providerInstanceId,
                toProviderInstanceId: modelSelection.instanceId,
                coveredRunOrdinals: mergeBackHistory!.coveredRunOrdinals,
                deltaItems: [],
                preparedHistory: mergeBackHistory!,
                createdAt: now,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestratorDispatchError({
                      commandId: command.commandId,
                      commandType: command.type,
                      cause,
                    }),
                ),
              );
      const checkpointScope = yield* checkpointService
        .prepareRootRunScope({
          threadId: command.threadId,
          runId,
          rootNodeId,
          providerThreadId: providerThread.id,
          cwd:
            resolvedRuntimePolicy.cwd ??
            existingProviderSession?.cwd ??
            projection.thread.worktreePath ??
            process.cwd(),
          createdAt: now,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorDispatchError({
                commandId: command.commandId,
                commandType: command.type,
                cause,
              }),
          ),
        );
      const run: OrchestrationV2Run = {
        startedByPerson,
        modelPolicyOrigin,
        id: runId,
        threadId: command.threadId,
        ordinal,
        providerInstanceId: modelSelection.instanceId,
        modelSelection,
        providerThreadId: providerThread.id,
        userMessageId: command.messageId,
        rootNodeId,
        activeAttemptId: attemptId,
        status: "starting",
        ...(command.interactionMode === undefined ? {} : { interactionMode }),
        queuePosition: null,
        requestedAt: now,
        startedAt: null,
        completedAt: null,
        checkpointId: null,
        contextHandoffId:
          portableForkHandoff?.id ??
          providerSwitchHandoff?.id ??
          mergeBackHandoff?.id ??
          legacyImportRecoveryHandoff?.id ??
          null,
        ...(command.sourcePlanRef === undefined ? {} : { sourcePlanRef: command.sourcePlanRef }),
        ...(command.nativeInput === undefined ? {} : { nativeInput: command.nativeInput }),
        ...(continuationOfRunId === undefined ? {} : { continuationOfRunId }),
        ...(command.restartContinuationOfRunId === undefined
          ? {}
          : { restartContinuationOfRunId: command.restartContinuationOfRunId }),
        ...(continuedTaskId === undefined ? {} : { delegatedTaskId: continuedTaskId }),
        ...wakeWorkStartedAt(projection.runs, command),
      };
      const attempt: OrchestrationV2RunAttempt = {
        id: attemptId,
        runId,
        attemptOrdinal: 1,
        rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        providerThreadId: providerThread.id,
        providerTurnId: null,
        reason: "initial",
        status: "pending",
        startedAt: null,
        completedAt: null,
      };
      const rootNode: OrchestrationV2ExecutionNode = {
        id: rootNodeId,
        threadId: command.threadId,
        runId,
        parentNodeId: null,
        rootNodeId,
        kind: "root_turn",
        status: "pending",
        countsForRun: true,
        providerThreadId: providerThread.id,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId: checkpointScope.id,
        startedAt: null,
        completedAt: null,
      };
      const message: OrchestrationV2ConversationMessage = {
        createdBy: command.createdBy,
        creationSource: command.creationSource,
        ...(command.scheduledTaskId === undefined
          ? {}
          : { scheduledTaskId: command.scheduledTaskId }),
        ...(command.senderThreadId === undefined ? {} : { senderThreadId: command.senderThreadId }),
        ...(command.respondedBy === undefined ? {} : { respondedBy: command.respondedBy }),
        id: command.messageId,
        ...(delivery === undefined ? {} : { delivery }),
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        role: "user",
        text: dispatchText,
        ...(command.skillInvocations === undefined
          ? {}
          : { skillInvocations: command.skillInvocations }),
        ...(command.questionReplies === undefined
          ? {}
          : { questionReplies: command.questionReplies }),
        ...(command.context ? { context: command.context } : {}),
        attachments: command.attachments,
        streaming: false,
        createdAt: now,
        updatedAt: now,
        ...(delegatedCompletion === undefined ? {} : { delegatedCompletion }),
        ...(command.notification === undefined ? {} : { notification: command.notification }),
        ...(command.delegatedQuestion === undefined
          ? {}
          : { delegatedQuestion: command.delegatedQuestion }),
      };
      const turnItem: OrchestrationV2TurnItem = {
        createdBy: command.createdBy,
        creationSource: command.creationSource,
        ...(command.scheduledTaskId === undefined
          ? {}
          : { scheduledTaskId: command.scheduledTaskId }),
        ...(command.senderThreadId === undefined ? {} : { senderThreadId: command.senderThreadId }),
        ...(command.respondedBy === undefined ? {} : { respondedBy: command.respondedBy }),
        id: idAllocator.derive.userTurnItem({ messageId: command.messageId }),
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerThreadId: providerThread.id,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: ordinal * 100,
        status: "completed",
        title: null,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "user_message",
        messageId: command.messageId,
        ...(delivery === undefined ? {} : { delivery }),
        inputIntent: "turn_start",
        text: dispatchText,
        ...(command.questionReplies === undefined
          ? {}
          : { questionReplies: command.questionReplies }),
        ...(command.context ? { context: command.context } : {}),
        attachments: command.attachments,
      };
      const activeHandoff = portableForkHandoff ?? mergeBackHandoff ?? providerSwitchHandoff;
      const handoffSourceRuns =
        portableForkHandoff !== null
          ? sourceRun === null
            ? []
            : [sourceRun]
          : providerSwitchHandoff === null
            ? mergeBackSourceRun === null
              ? []
              : [mergeBackSourceRun]
            : (providerSwitchHistory?.sourceSelections ?? []);
      const handoffFromModelSelections = Array.from(
        new Map(
          handoffSourceRuns.map((run) => [
            `${run.modelSelection.instanceId}\0${run.modelSelection.model}`,
            run.modelSelection,
          ]),
        ).values(),
      );
      const handoffTurnItem: OrchestrationV2TurnItem | null =
        activeHandoff === null
          ? null
          : {
              id: idAllocator.derive.runSignalTurnItem({
                runId,
                signal: `context-handoff:${activeHandoff.id}`,
              }),
              threadId: command.threadId,
              runId,
              nodeId: rootNodeId,
              providerThreadId: providerThread.id,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: ordinal * 100 - 1,
              status: "completed",
              title:
                portableForkHandoff !== null
                  ? "Fork context"
                  : providerSwitchHandoff !== null
                    ? "Provider handoff"
                    : "Merge-back context",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "handoff",
              contextHandoffId: activeHandoff.id,
              fromProviderThreadIds: activeHandoff.fromProviderThreadIds,
              toProviderThreadId: activeHandoff.toProviderThreadId,
              fromProviderInstanceIds: Array.from(
                new Set(handoffSourceRuns.map((run) => run.providerInstanceId)),
              ),
              toProviderInstanceId: modelSelection.instanceId,
              fromModelSelections: handoffFromModelSelections,
              toModel: modelSelection.model,
              strategy: activeHandoff.strategy,
              summary: activeHandoff.summaryText,
            };
      const nativeForkResolution: OrchestrationV2ContextTransferResolution | null =
        !canResolveForkNatively || providerThread.nativeThreadRef === null
          ? null
          : {
              strategy: "native_fork",
              providerThreadRef: providerThread.nativeThreadRef,
            };
      const portableForkResolution: OrchestrationV2ContextTransferResolution | null =
        pendingForkTransfer === undefined || portableForkHandoff === null
          ? null
          : {
              strategy: "portable_context",
              contextHandoffId: portableForkHandoff.id,
            };
      const mergeBackResolution: OrchestrationV2ContextTransferResolution | null =
        pendingMergeBackTransfer === undefined || mergeBackHandoff === null
          ? null
          : {
              strategy: "fork_delta_context",
              contextHandoffId: mergeBackHandoff.id,
            };

      if (pendingForkTransfer !== undefined && canResolveForkNatively) {
        yield* emitEvent({
          type: "context-transfer.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: {
            ...pendingForkTransfer,
            targetProviderInstanceId: modelSelection.instanceId,
            targetRunId: runId,
            status: "pending",
            resolution: null,
            error: null,
            updatedAt: now,
          },
        });
      }
      if (pendingForkTransfer !== undefined && portableForkResolution !== null) {
        yield* emitEvent({
          type: "context-transfer.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: {
            ...pendingForkTransfer,
            targetProviderInstanceId: modelSelection.instanceId,
            targetRunId: runId,
            status: "resolved_portable",
            resolution: portableForkResolution,
            error: null,
            updatedAt: now,
          },
        });
      }
      yield* emitEvent({
        type: "provider-thread.updated",
        threadId: command.threadId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: providerThread,
      });
      if (portableForkHandoff !== null) {
        yield* emitEvent({
          type: "context-handoff.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: portableForkHandoff,
        });
      }
      if (legacyImportRecoveryHandoff !== null) {
        yield* emitEvent({
          type: "context-handoff.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: legacyImportRecoveryHandoff,
        });
      }
      if (
        providerSwitchTransferId !== null &&
        providerSwitchHandoff !== null &&
        latestHandoffRun !== undefined
      ) {
        const transfer: OrchestrationV2ContextTransfer = {
          id: providerSwitchTransferId,
          type: "provider_handoff",
          sourceThreadId: command.threadId,
          targetThreadId: command.threadId,
          sourcePoint: contextSourcePointForRun(projection, latestHandoffRun),
          basePoint:
            needsFullContext || targetLastCompletedRun === null
              ? null
              : contextSourcePointForRun(projection, targetLastCompletedRun),
          sourceProviderInstanceId: latestHandoffRun.providerInstanceId,
          targetProviderInstanceId: modelSelection.instanceId,
          targetRunId: runId,
          status: "consumed",
          resolution: {
            strategy:
              providerSwitchHandoff.strategy === "full_thread_summary"
                ? "portable_context"
                : "delta_context",
            contextHandoffId: providerSwitchHandoff.id,
          },
          createdBy: command.createdBy,
          error: null,
          createdAt: now,
          updatedAt: now,
          consumedAt: now,
        };
        yield* emitEvent({
          type: "context-transfer.created",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: transfer,
        });
        yield* emitEvent({
          type: "context-handoff.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: providerSwitchHandoff,
        });
      }
      if (mergeBackHandoff !== null) {
        yield* emitEvent({
          type: "context-handoff.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: mergeBackHandoff,
        });
      }
      for (const supersededTransfer of supersededMergeBackTransfers) {
        yield* emitEvent({
          type: "context-transfer.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: {
            ...supersededTransfer,
            status: "superseded",
            error:
              pendingMergeBackTransfer === undefined
                ? "Superseded while consuming merge-back transfer."
                : `Superseded by merge-back transfer ${pendingMergeBackTransfer.id}.`,
            updatedAt: now,
          },
        });
      }
      if (pendingMergeBackTransfer !== undefined && mergeBackResolution !== null) {
        yield* emitEvent({
          type: "context-transfer.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: {
            ...pendingMergeBackTransfer,
            targetProviderInstanceId: modelSelection.instanceId,
            targetRunId: runId,
            status: "consumed",
            resolution: mergeBackResolution,
            error: null,
            updatedAt: now,
            consumedAt: now,
          },
        });
      }
      yield* emitEvent({
        type: "run.created",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: run,
      });
      yield* completeSourcePlan(now);
      yield* emitEvent({
        type: "run-attempt.created",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: attempt,
      });
      yield* emitEvent({
        type: "node.updated",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: rootNode,
      });
      yield* emitEvent({
        type: "checkpoint-scope.created",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: yield* checkpointService.ensureScope(checkpointScope).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorDispatchError({
                commandId: command.commandId,
                commandType: command.type,
                cause,
              }),
          ),
        ),
      });
      if (handoffTurnItem !== null) {
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: handoffTurnItem,
        });
      }
      yield* emitEvent({
        type: "message.updated",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: message,
      });
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: yield* makeNotificationTurnItem(turnItem, message, projection.subagents),
      });
      yield* Effect.forEach(
        yield* continuedStepsEvents(run, message, turnItem.ordinal + 1, now),
        emitEvent,
        { discard: true },
      );
      const forkResolution = nativeForkResolution ?? portableForkResolution;
      if (pendingForkTransfer !== undefined && forkResolution !== null) {
        yield* emitEvent({
          type: "context-transfer.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: {
            ...pendingForkTransfer,
            targetProviderInstanceId: modelSelection.instanceId,
            targetRunId: runId,
            status: "consumed",
            resolution: forkResolution,
            error: null,
            updatedAt: now,
            consumedAt: now,
          },
        });
      }

      const releaseSessionIds = switchPlan?.releaseProviderSessionIds ?? [];
      // Message intake only reads selected native threads and can include historical session IDs.
      // Read the chat's current bindings and every native thread they may still be running.
      const { providerSessions: boundSessions, providerThreads } =
        releaseSessionIds.length === 0
          ? { providerSessions: [], providerThreads: [] }
          : yield* projectionStore
              .getThreadRecords(command.threadId, ["providerSessions", "providerThreads"])
              .pipe(mapDispatchError(command));
      const detachReason = canResumeAcrossInstances
        ? "Provider account changed; continuing the native thread."
        : "Provider instance changed.";
      for (const session of boundSessions) {
        if (
          !releaseSessionIds.includes(session.id) ||
          session.status === "stopped" ||
          session.status === "error"
        ) {
          continue;
        }
        // A handoff can leave background work running. An account switch replaces the session.
        if (
          switchPlan?.transition.type === "create_with_handoff" &&
          (yield* sessionHasBackgroundWork(session, providerThreads))
        ) {
          continue;
        }
        yield* emitEvent({
          type: "provider-session.detached",
          threadId: command.threadId,
          driver: session.driver,
          providerInstanceId: session.providerInstanceId,
          occurredAt: now,
          payload: {
            providerSessionId: session.id,
            detachedAt: now,
            reason: detachReason,
          },
        });
        yield* Ref.update(effects, (existing) => [
          ...existing,
          {
            id: `effect:${command.commandId}:provider-session.detach:${session.id}`,
            commandId: command.commandId,
            threadId: command.threadId,
            request: {
              type: "provider-session.detach",
              providerSessionId: session.id,
              detail: detachReason,
            },
          } satisfies PendingOrchestrationEffectV2,
        ]);
      }
      const pendingEffect = {
        id: `effect:${command.commandId}:provider-turn.start:${runId}`,
        commandId: command.commandId,
        threadId: command.threadId,
        request: { type: "provider-turn.start", runId },
      } satisfies PendingOrchestrationEffectV2;
      yield* Ref.update(effects, (existing) => [...existing, pendingEffect]);
    });

  const dispatchDelegatedTaskRequest = Effect.fn("orchestrationV2.dispatch.delegatedTaskRequest")(
    function* (
      submitted: Extract<OrchestrationV2Command, { readonly type: "delegated_task.request" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
      effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    ) {
      const parentRecords = yield* projectionStore
        .getThreadRecords(submitted.parentThreadId, ["runs"], { runIds: [submitted.parentRunId] })
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorProjectionError({
                threadId: submitted.parentThreadId,
                cause,
              }),
          ),
        );
      const parentRun = parentRecords.runs.find(
        (candidate) => candidate.id === submitted.parentRunId,
      );
      if (
        parentRun === undefined ||
        ["cancelled", "interrupted", "rolled_back"].includes(parentRun.status)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: submitted.commandId,
          commandType: submitted.type,
          cause: `Parent run ${submitted.parentRunId} is unavailable for delegation.`,
        });
      }
      if (yield* stopReachedRun(submitted, submitted.parentThreadId, parentRun.id)) {
        return yield* new OrchestratorDispatchError({
          commandId: submitted.commandId,
          commandType: submitted.type,
          cause: `Parent run ${submitted.parentRunId} is stopping.`,
        });
      }
      const parentProjection = {
        ...parentRecords,
        ...(yield* projectionStore
          .getThreadRecords(
            submitted.parentThreadId,
            ["nodes", "providerThreads", "providerTurns", "attempts"],
            {
              nodeIds: [submitted.parentNodeId],
              providerThreadIds:
                parentRun.providerThreadId === null ? [] : [parentRun.providerThreadId],
              attemptIds: parentRun.activeAttemptId === null ? [] : [parentRun.activeAttemptId],
              providerTurnAttemptIds:
                parentRun.activeAttemptId === null ? [] : [parentRun.activeAttemptId],
            },
          )
          .pipe(
            Effect.mapError(
              (cause) =>
                new OrchestratorProjectionError({ threadId: submitted.parentThreadId, cause }),
            ),
          )),
      };
      const parentNode = parentProjection.nodes.find(
        (candidate) => candidate.id === submitted.parentNodeId,
      );
      if (
        parentNode === undefined ||
        parentNode.runId !== parentRun.id ||
        parentRun.rootNodeId === null
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: submitted.commandId,
          commandType: submitted.type,
          cause: `Parent node ${submitted.parentNodeId} is not part of active run ${parentRun.id}.`,
        });
      }

      // One check covers the task everywhere it is kept: the card, the new chat and its first message.
      const guarded = requiresRuntimeMessageAdmission(submitted)
        ? yield* guardWords(submitted, {
            rootThreadId: parentRecords.thread.lineage.rootThreadId,
            from: "agent",
            rewritable: true,
            content: {
              text: submitted.task,
              attachments: [],
              answers: submitted.title === undefined ? [] : [submitted.title],
            },
          })
        : undefined;
      const command =
        guarded === undefined
          ? submitted
          : {
              ...submitted,
              task: guarded.content.text.trim(),
              title: guarded.content.answers?.[0]?.trim() || undefined,
            };
      if (command.task === "")
        return yield* unadmitted(submitted)({
          message: "Nodex did not send this task: the person's Mods left none of its words.",
        });

      const targetAdapter = yield* providerAdapters.get(command.modelSelection.instanceId).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorProviderAdapterError({
              commandId: command.commandId,
              providerInstanceId: command.modelSelection.instanceId,
              cause,
            }),
        ),
      );

      const now = command.createdAt ?? (yield* DateTime.now);
      const taskNodeId = idAllocator.derive.delegatedTaskNode({
        commandId: command.commandId,
      });
      const childThreadId = idAllocator.derive.delegatedTaskThread({
        commandId: command.commandId,
      });
      const childMessageId = idAllocator.derive.delegatedTaskMessage({
        commandId: command.commandId,
      });
      const taskTurnItemId = idAllocator.derive.delegatedTaskTurnItem({
        commandId: command.commandId,
      });
      const taskTitle = subagentThreadTitle({
        parentTitle: parentProjection.thread.title,
        prompt: command.task,
        ...(command.title === undefined ? {} : { title: command.title }),
        ordinal: 1,
      });
      const childThread: OrchestrationV2AppThread = {
        ...makeSubagentChildThread({
          parentThread: parentProjection.thread,
          childThreadId,
          parentNodeId: taskNodeId,
          activeProviderThreadId: null,
          providerInstanceId: command.modelSelection.instanceId,
          modelSelection: command.modelSelection,
          title: taskTitle,
          now,
          createdBy: command.createdBy,
          creationSource: command.creationSource,
        }),
        runtimeMode: command.runtimeMode,
        interactionMode: command.interactionMode,
        ...(command.mayDelegate === false ? { mayDelegate: false } : {}),
      };
      const task: OrchestrationV2Subagent = {
        id: taskNodeId,
        threadId: command.parentThreadId,
        runId: parentRun.id,
        parentNodeId: command.parentNodeId,
        origin: "app_owned",
        createdBy: command.createdBy,
        driver: targetAdapter.driver,
        providerInstanceId: command.modelSelection.instanceId,
        providerThreadId: null,
        childThreadId,
        nativeTaskRef: null,
        prompt: command.task,
        title: command.title ?? null,
        model: command.modelSelection.model,
        // What the task was given, options included, as a follow-up's task records it.
        modelSelection: command.modelSelection,
        ...(command.completionWake === undefined ? {} : { completionWake: command.completionWake }),
        status: "running",
        result: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      };
      const taskNode: OrchestrationV2ExecutionNode = {
        id: taskNodeId,
        threadId: command.parentThreadId,
        runId: parentRun.id,
        parentNodeId: command.parentNodeId,
        rootNodeId: parentRun.rootNodeId,
        kind: "subagent",
        status: "running",
        countsForRun: false,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId: null,
        startedAt: now,
        completedAt: null,
      };
      const parentProviderTurn = providerTurnForRun(parentProjection, parentRun);
      const taskTurnItem: OrchestrationV2TurnItem = {
        id: taskTurnItemId,
        threadId: command.parentThreadId,
        runId: parentRun.id,
        nodeId: taskNodeId,
        providerThreadId: parentRun.providerThreadId,
        providerTurnId: parentProviderTurn?.id ?? null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: yield* nextTurnItemOrdinal(parentProjection),
        status: "running",
        title: command.title ?? taskTitle,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
        type: "subagent",
        subagentId: taskNodeId,
        origin: "app_owned",
        driver: targetAdapter.driver,
        providerInstanceId: command.modelSelection.instanceId,
        childThreadId,
        prompt: command.task,
        result: null,
      };
      const emitEvent = emit(events, command);

      yield* emitEvent({
        type: "thread.created",
        threadId: childThreadId,
        driver: targetAdapter.driver,
        providerInstanceId: command.modelSelection.instanceId,
        occurredAt: now,
        payload: childThread,
      });
      yield* emitEvent({
        type: "node.updated",
        threadId: command.parentThreadId,
        runId: parentRun.id,
        nodeId: taskNodeId,
        driver: targetAdapter.driver,
        providerInstanceId: command.modelSelection.instanceId,
        occurredAt: now,
        payload: taskNode,
      });
      yield* emitEvent({
        type: "subagent.updated",
        threadId: command.parentThreadId,
        runId: parentRun.id,
        nodeId: taskNodeId,
        driver: targetAdapter.driver,
        providerInstanceId: command.modelSelection.instanceId,
        occurredAt: now,
        payload: task,
      });
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.parentThreadId,
        runId: parentRun.id,
        nodeId: taskNodeId,
        driver: targetAdapter.driver,
        providerInstanceId: command.modelSelection.instanceId,
        occurredAt: now,
        payload: taskTurnItem,
      });

      const childMessageCommand = {
        type: "message.dispatch",
        createdBy: command.createdBy,
        creationSource: command.creationSource,
        commandId: command.commandId,
        threadId: childThreadId,
        senderThreadId: command.parentThreadId,
        senderRunId: command.parentRunId,
        messageId: childMessageId,
        text: command.task,
        attachments: [],
        modelSelection: command.modelSelection,
        dispatchMode: { type: "start_immediately" },
        ...(guarded === undefined ? {} : { guarded: { mods: guarded.mods } }),
      } satisfies Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;
      yield* dispatchMessage(childMessageCommand, events, effects);

      const childProjection = yield* getProjectionWithPendingEvents(childThreadId, events);
      const childRun = childProjection.runs[0];
      if (childRun === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Delegated child thread ${childThreadId} did not create a run.`,
        });
      }
      yield* emitEvent({
        type: "run.updated",
        threadId: childThreadId,
        runId: childRun.id,
        occurredAt: now,
        payload: { ...childRun, delegatedTaskId: taskNodeId },
      });
      const spawnTransferId = yield* mapDispatchError(command)(
        idAllocator.allocate.contextTransfer({
          sourceThreadId: command.parentThreadId,
          targetThreadId: childThreadId,
          type: "subagent_spawn",
        }),
      );
      const spawnTransfer: OrchestrationV2ContextTransfer = {
        id: spawnTransferId,
        type: "subagent_spawn",
        sourceThreadId: command.parentThreadId,
        targetThreadId: childThreadId,
        sourcePoint: {
          ...contextSourcePointForRun(parentProjection, parentRun),
          turnItemId: taskTurnItemId,
        },
        basePoint: null,
        sourceProviderInstanceId: parentRun.providerInstanceId,
        targetProviderInstanceId: command.modelSelection.instanceId,
        targetRunId: childRun.id,
        status: "consumed",
        resolution: null,
        createdBy: command.createdBy,
        error: null,
        createdAt: now,
        updatedAt: now,
        consumedAt: now,
      };
      yield* emitEvent({
        type: "context-transfer.created",
        threadId: childThreadId,
        runId: childRun.id,
        providerInstanceId: command.modelSelection.instanceId,
        occurredAt: now,
        payload: spawnTransfer,
      });
    },
  );

  // Provider wakes for these kinds start their own reporting turn, even if the
  // original task's reply is still running when the wake is queued.
  const backgroundFollowupNotification = (
    command: Extract<OrchestrationV2Command, { type: "message.dispatch" }>,
  ) => {
    const notification = command.notification;
    switch (notification?.source.kind) {
      case "command":
      case "subagent":
      case "background_task":
        return notification;
      default:
        return undefined;
    }
  };

  const canRecordSubagentFollowup = (
    command: Extract<OrchestrationV2Command, { type: "message.dispatch" }>,
  ) =>
    command.scheduledTaskId === undefined &&
    command.restartContinuationOfRunId === undefined &&
    command.delegatedCompletion === undefined &&
    (command.notification === undefined
      ? command.createdBy === "user" || command.creationSource === "mcp"
      : backgroundFollowupNotification(command) !== undefined);

  // Every Run that a follow-up starts in a delegated child conversation is
  // carried by a task of its own, whether the earlier task is still running,
  // queued behind other work, or already settled. The task owns that Run's
  // result, acknowledgment, Stop, and recovery, so no result is replaced and no
  // Run is left without a task to wake the parent. A message steered into a
  // running Run adds no Run and therefore no task.
  const recordSubagentFollowup = Effect.fnUntraced(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    if (!canRecordSubagentFollowup(command)) return;
    const background = backgroundFollowupNotification(command);
    const pending = yield* Ref.get(events);
    const message = pending
      .flatMap((event) =>
        event.type === "message.updated" && event.payload.id === command.messageId
          ? [event.payload]
          : [],
      )
      .at(-1);
    if (message?.runId == null) return;
    const child = yield* projectionStore.getThread(command.threadId);
    const parentThreadId = child.lineage.parentThreadId;
    if (
      child.lineage.relationshipToParent !== "subagent" ||
      parentThreadId === null ||
      (background === undefined &&
        command.createdBy !== "user" &&
        command.senderThreadId !== parentThreadId)
    )
      return;
    const run =
      pending
        .flatMap((event) =>
          (event.type === "run.created" || event.type === "run.updated") &&
          event.payload.id === message.runId
            ? [event.payload]
            : [],
        )
        .at(-1) ??
      (yield* projectionStore.getThreadRecords(command.threadId, ["runs"], {
        runIds: [message.runId],
      })).runs.find((row) => row.id === message.runId);
    if (run === undefined || run.delegatedTaskId !== undefined) return;
    if (child.forkedFrom?.type !== "node") return;
    // Person, background and Session-only follow-ups use the original delegator.
    const {
      subagents: [original],
    } = yield* projectionStore
      .getThreadRecords(parentThreadId, ["subagents"], { subagentIds: [child.forkedFrom.nodeId] })
      .pipe(mapDispatchError(command));
    if (
      original?.origin !== "app_owned" ||
      original.threadId !== parentThreadId ||
      original.childThreadId !== child.id
    )
      return;
    const ownerRunId =
      command.createdBy === "agent" && background === undefined
        ? (command.senderRunId ?? original.runId)
        : original.runId;
    if (ownerRunId === null) return;
    const parent = yield* projectionStore
      .getHostToolAuthorityContext(parentThreadId, ownerRunId)
      .pipe(mapDispatchError(command));
    const owner = parent.runs[0];
    if (owner === undefined || owner.rootNodeId === null) return;
    const now = message.createdAt;
    const adapter = yield* providerAdapters.get(run.providerInstanceId);
    const taskId = idAllocator.derive.delegatedTaskNode({ commandId: command.commandId });
    const prompt =
      background === undefined
        ? command.text
        : [background.summary, background.detail].filter(Boolean).join("\n");
    const task: OrchestrationV2Subagent = {
      threadId: parentThreadId,
      origin: "app_owned",
      childThreadId: child.id,
      nativeTaskRef: null,
      createdBy: command.createdBy,
      driver: adapter.driver,
      id: taskId,
      runId: owner.id,
      parentNodeId: owner.rootNodeId,
      providerInstanceId: run.providerInstanceId,
      providerThreadId: run.providerThreadId,
      model: run.modelSelection.model,
      modelSelection: run.modelSelection,
      prompt,
      title: child.title,
      completionWake: "always",
      completionDelivery: { state: "pending", observedByRunId: null },
      status: run.status === "queued" ? "pending" : "running",
      progress: undefined,
      result: null,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
    };
    const node: OrchestrationV2ExecutionNode = {
      id: taskId,
      threadId: parentThreadId,
      runId: owner.id,
      parentNodeId: owner.rootNodeId,
      rootNodeId: owner.rootNodeId,
      kind: "subagent",
      status: task.status,
      countsForRun: false,
      providerThreadId: run.providerThreadId,
      providerTurnId: null,
      nativeItemRef: null,
      runtimeRequestId: null,
      checkpointScopeId: null,
      startedAt: now,
      completedAt: null,
    };
    const turnItem: OrchestrationV2TurnItem = {
      id: idAllocator.derive.delegatedTaskTurnItem({ commandId: command.commandId }),
      threadId: parentThreadId,
      runId: owner.id,
      nodeId: taskId,
      providerThreadId: owner.providerThreadId,
      providerTurnId: parent.providerTurns[0]?.id ?? null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: yield* nextTurnItemOrdinal(parent),
      status: task.status,
      title: child.title,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
      type: "subagent",
      subagentId: taskId,
      origin: "app_owned",
      driver: task.driver,
      providerInstanceId: task.providerInstanceId,
      childThreadId: child.id,
      prompt,
      result: null,
    };
    const emitEvent = emit(events, command);
    yield* emitEvent({
      type: "run.updated",
      threadId: child.id,
      runId: run.id,
      occurredAt: now,
      payload: { ...run, delegatedTaskId: taskId },
    });
    yield* emitEvent({
      type: "node.updated",
      threadId: parentThreadId,
      runId: owner.id,
      nodeId: taskId,
      occurredAt: now,
      payload: node,
    });
    yield* emitEvent({
      type: "subagent.updated",
      threadId: parentThreadId,
      runId: owner.id,
      nodeId: taskId,
      occurredAt: now,
      payload: task,
    });
    yield* Effect.forEach(
      yield* taskStepEvents(parentThreadId, task, now, command.createdBy === "agent"),
      emitEvent,
      { discard: true },
    );
    yield* emitEvent({
      type: "turn-item.updated",
      threadId: parentThreadId,
      runId: owner.id,
      nodeId: taskId,
      occurredAt: now,
      payload: turnItem,
    });
  });

  // Rewrites a delegated task's completionWake after creation. The wait path
  // uses this when its blocking window ends without a terminal (timeout), so
  // a child that later terminalizes mid-parent-turn still wakes the parent.
  // Runs under the parent thread's dispatch lock, which is also what finalize
  // takes for its parent-side writes, so the two never interleave on this row.
  const dispatchDelegatedTaskWakePolicy = Effect.fn(
    "orchestrationV2.dispatch.delegatedTaskWakePolicy",
  )(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "delegated_task.wake-policy" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const mapParentError = Effect.mapError(
      (cause: ProjectionStoreV2Error) =>
        new OrchestratorProjectionError({ threadId: command.parentThreadId, cause }),
    );
    // Wait timeouts dispatch this per task, so it reads only the addressed task and its Run.
    const taskRecords = yield* projectionStore
      .getThreadRecords(command.parentThreadId, ["subagents"], { subagentIds: [command.taskId] })
      .pipe(mapParentError);
    const task = taskRecords.subagents.find(
      (candidate) => candidate.id === command.taskId && candidate.origin === "app_owned",
    );
    // No-op commands reject with a descriptive cause, matching the thread
    // mutation handlers ("already archived", "not archived").
    if (task === undefined) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Delegated task ${command.taskId} is not an app-owned task of thread ${command.parentThreadId}.`,
      });
    }
    if (task.completionWake === command.completionWake) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Delegated task ${command.taskId} already wakes the parent with completionWake ${command.completionWake}.`,
      });
    }
    const now = yield* DateTime.now;
    const emitEvent = emit(events, command);
    const updatedTask: OrchestrationV2Subagent = {
      ...task,
      completionWake: command.completionWake,
      updatedAt: now,
    };
    // A non-terminal task needs no offer here: finalize reads the upgraded
    // policy when the child terminalizes. Both writers hold this parent lock,
    // so a terminal task means finalize already committed the terminal row and
    // already made its offer decision under the pre-upgrade policy: under
    // settled_only it offered iff the spawning run was not live. Plan a
    // delivery only when that run is live now, which is precisely the case
    // where finalize skipped. The mailbox steers a capable active session or
    // queues behind that run. When that run is not live, finalize already
    // offered and a second offer would wake the parent twice. (If the parent settled in between,
    // this skips a wake that finalize also skipped; a missed wake is cheaper
    // than a duplicate one, and the result is already in the projection.)
    const parentRun =
      task.runId === null || !isTerminalDelegatedTaskStatus(task.status)
        ? undefined
        : (yield* projectionStore
            .getThreadRecords(command.parentThreadId, ["runs"], { runIds: [task.runId] })
            .pipe(mapParentError)).runs[0];
    const completionPlan =
      command.completionWake === "always" &&
      isTerminalDelegatedTaskStatus(task.status) &&
      parentRun !== undefined &&
      hasLiveRun({ runs: [parentRun] })
        ? yield* planDelegatedCompletionDelivery({
            parentProjection: {
              thread: taskRecords.thread,
              subagents: (yield* projectionStore
                .getThreadRecords(command.parentThreadId, ["subagents"], {
                  subagentRunIds: [parentRun.id],
                })
                .pipe(mapParentError)).subagents,
              ...(yield* readCompletionDeliveryRecords(command.parentThreadId, parentRun).pipe(
                mapParentError,
              )),
            },
            parentRun,
            task: updatedTask,
            updatedTask,
            now,
          })
        : undefined;
    yield* emitEvent({
      type: "subagent.updated",
      threadId: command.parentThreadId,
      ...(task.runId === null ? {} : { runId: task.runId }),
      nodeId: task.id,
      driver: task.driver,
      providerInstanceId: task.providerInstanceId,
      occurredAt: now,
      payload: completionPlan?.task ?? updatedTask,
    });
    if (completionPlan === undefined) {
      return;
    }
    if (completionPlan.parentRun !== undefined) {
      yield* emitEvent({
        type: "run.updated",
        threadId: command.parentThreadId,
        runId: completionPlan.parentRun.id,
        ...(completionPlan.parentRun.rootNodeId === null
          ? {}
          : { nodeId: completionPlan.parentRun.rootNodeId }),
        providerInstanceId: completionPlan.parentRun.providerInstanceId,
        occurredAt: now,
        payload: completionPlan.parentRun,
      });
    }
    if (completionPlan.message !== undefined) {
      yield* emitEvent({
        type: "message.updated",
        threadId: command.parentThreadId,
        ...(completionPlan.message.runId === null ? {} : { runId: completionPlan.message.runId }),
        ...(completionPlan.message.nodeId === null
          ? {}
          : { nodeId: completionPlan.message.nodeId }),
        providerInstanceId:
          completionPlan.parentRun?.providerInstanceId ?? taskRecords.thread.providerInstanceId,
        occurredAt: now,
        payload: completionPlan.message,
      });
    }
  });

  const dispatchCreatedThreadRecord = Effect.fn("orchestrationV2.dispatch.createdThreadRecord")(
    function* (
      command: Extract<OrchestrationV2Command, { readonly type: "thread.created.record" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    ) {
      const parentProjection = yield* projectionStore
        .getMessageDispatchProjection({
          threadId: command.parentThreadId,
          runIds: [command.parentRunId],
          taskIds: [],
        })
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.parentThreadId, cause }),
          ),
        );
      const targetProjection = yield* projectionStore
        .getThreadRecords(command.targetThreadId, ["runs"], {
          runIds: command.targetRunId === null ? [] : [command.targetRunId],
        })
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.targetThreadId, cause }),
          ),
        );
      const parentRun = parentProjection.runs.find(
        (candidate) => candidate.id === command.parentRunId,
      );
      const parentNode = parentProjection.nodes.find(
        (candidate) => candidate.id === command.parentNodeId,
      );
      if (
        parentRun === undefined ||
        parentNode === undefined ||
        parentNode.runId !== command.parentRunId ||
        parentRun.rootNodeId !== command.parentNodeId
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Parent node ${command.parentNodeId} is not the root of run ${command.parentRunId}.`,
        });
      }
      if (
        command.targetRunId !== null &&
        !targetProjection.runs.some((candidate) => candidate.id === command.targetRunId)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Target run ${command.targetRunId} does not belong to thread ${command.targetThreadId}.`,
        });
      }

      const now = yield* DateTime.now;
      const parentProviderTurn = providerTurnForRun(parentProjection, parentRun);
      const turnItem: OrchestrationV2TurnItem = {
        id: idAllocator.derive.createdThreadTurnItem({ commandId: command.commandId }),
        threadId: command.parentThreadId,
        runId: command.parentRunId,
        nodeId: command.parentNodeId,
        providerThreadId: parentRun.providerThreadId,
        providerTurnId: parentProviderTurn?.id ?? null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: yield* nextTurnItemOrdinal(parentProjection),
        status: "completed",
        title: targetProjection.thread.title,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "thread_created",
        targetThreadId: command.targetThreadId,
        targetRunId: command.targetRunId,
        targetProviderInstanceId: targetProjection.thread.modelSelection.instanceId,
        targetModel: targetProjection.thread.modelSelection.model,
      };

      yield* emit(
        events,
        command,
      )({
        type: "turn-item.updated",
        threadId: command.parentThreadId,
        runId: command.parentRunId,
        nodeId: command.parentNodeId,
        providerInstanceId: parentRun.providerInstanceId,
        occurredAt: now,
        payload: turnItem,
      });
    },
  );

  /** Writes or moves along a Run's steps, which outlive the provider process that listed them. */
  const dispatchRunStepsUpdate = Effect.fn("orchestrationV2.dispatch.runStepsUpdate")(function* (
    command: Extract<OrchestrationV2InternalCommand, { readonly type: "run.steps.update" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const refuse = (cause: string) =>
      new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause,
      });
    const itemId = idAllocator.derive.runSignalTurnItem({ runId: command.runId, signal: "steps" });
    const projection = yield* projectionStore
      .getThreadRecords(command.threadId, ["runs", "turnItems"], {
        runIds: [command.runId],
        turnItemIds: [itemId],
      })
      .pipe(mapDispatchError(command));
    const run = projection.runs[0];
    if (run === undefined || run.rootNodeId === null || run.status === "rolled_back")
      return yield* refuse("Steps belong to a reply, and this one is no longer available.");

    const existing = projection.turnItems[0];
    const own = existing?.type === "todo_list" ? existing : undefined;
    const now = yield* DateTime.now;
    // A new list starts clean; only moving steps along reaches back to the last Run's.
    const earlier =
      own === undefined && command.change.steps === undefined
        ? leftOf((yield* keptSteps(command.threadId)).at(-1), now)
        : undefined;
    const previous = own ?? earlier?.list;
    const { subagents } = yield* projectionStore
      .getThreadRecords(command.threadId, ["subagents"], {})
      .pipe(mapDispatchError(command));
    const changed = applyStepsChange(previous, command.change, (task) => {
      const latest = subagents
        .filter(({ childThreadId }) => childThreadId === task.threadId)
        .toSorted(
          (left, right) =>
            DateTime.toEpochMillis(left.startedAt ?? left.updatedAt) -
            DateTime.toEpochMillis(right.startedAt ?? right.updatedAt),
        )
        .at(-1);
      return latest === undefined
        ? { task, status: "running" }
        : { task: { ...task, taskId: latest.id }, status: stepStatusOfTask(latest.status) };
    });
    if (Result.isFailure(changed)) return yield* refuse(changed.failure);

    const item = {
      ordinal: existing?.ordinal ?? (yield* nextTurnItemOrdinal(projection)),
      startedAt: existing?.startedAt ?? now,
      continuesRunId: own?.continuesRunId ?? earlier?.list.runId,
    };
    yield* Effect.forEach(
      [
        ...(earlier?.reopened ?? []),
        ...stepsEvents(run, withStepDurations(changed.success, previous, now), item, now),
      ],
      emit(events, command),
      { discard: true },
    );
  });

  /**
   * Records or updates the card for a secret an agent asked the user for. The
   * item carries the request and its status only; the value goes straight to
   * the server's secret store and never through orchestration.
   */
  const dispatchSecretRequestRecord = Effect.fn("orchestrationV2.dispatch.secretRequestRecord")(
    function* (
      command: Extract<OrchestrationV2InternalCommand, { readonly type: "secret_request.record" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    ) {
      const projection = yield* projectionStore
        .getThreadRecords(command.threadId, ["runs", "turnItems"], {
          runIds: command.runId === null ? [] : [command.runId],
          turnItemIds: [command.turnItemId],
          turnItemTypes: ["secret_request"],
          messageRoles: [],
        })
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
          ),
        );
      const run = projection.runs.find((candidate) => candidate.id === command.runId);
      if (
        (command.runId === null && command.nodeId !== null) ||
        (command.runId !== null && (run === undefined || run.rootNodeId !== command.nodeId))
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Node ${command.nodeId} is not the root of run ${command.runId}.`,
        });
      }
      const existing = projection.turnItems.find((item) => item.id === command.turnItemId);
      if (existing !== undefined && existing.type !== "secret_request") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Turn item ${command.turnItemId} is not a secret request.`,
        });
      }
      if (existing !== undefined && existing.runId !== command.runId) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Secret request ${command.turnItemId} belongs to another run.`,
        });
      }
      const providerTurnId =
        run?.activeAttemptId == null
          ? null
          : ((yield* projectionStore
              .getThreadRecords(command.threadId, ["providerTurns"], {
                providerTurnAttemptIds: [run.activeAttemptId],
              })
              .pipe(
                Effect.mapError(
                  (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
                ),
              )).providerTurns.at(-1)?.id ?? null);
      const now = yield* DateTime.now;
      // A request is answered once, and a retry finds its card as it was
      // asked: either one records the card unchanged.
      const unchanged =
        existing !== undefined &&
        (existing.secretStatus !== "pending" || command.secretStatus === "pending");
      const pending = command.secretStatus === "pending";
      const turnItem: OrchestrationV2TurnItem = unchanged
        ? existing
        : {
            id: command.turnItemId,
            threadId: command.threadId,
            runId: command.runId,
            nodeId: command.nodeId,
            providerThreadId: run?.providerThreadId ?? null,
            providerTurnId,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: existing?.ordinal ?? (yield* nextTurnItemOrdinal(projection)),
            status: pending
              ? "waiting"
              : command.secretStatus === "saved"
                ? "completed"
                : "cancelled",
            title: command.label,
            startedAt: existing?.startedAt ?? now,
            completedAt: pending ? null : now,
            updatedAt: now,
            type: "secret_request",
            label: command.label,
            reason: command.reason,
            ...(command.placeholder === undefined ? {} : { placeholder: command.placeholder }),
            secretStatus: command.secretStatus,
          };
      yield* emit(
        events,
        command,
      )({
        type: "turn-item.updated",
        threadId: command.threadId,
        ...(command.runId === null ? {} : { runId: command.runId }),
        ...(command.nodeId === null ? {} : { nodeId: command.nodeId }),
        providerInstanceId: run?.providerInstanceId ?? projection.thread.modelSelection.instanceId,
        occurredAt: now,
        payload: turnItem,
      });
    },
  );

  const requesterOrigin = Effect.fnUntraced(function* (
    responder?: import("@nodex/runtime-contracts").UserInputResponder,
  ) {
    const admission = yield* ExecutionHost.McpTurnAdmission;
    const caller = admission?.actor;
    const senderThreadId = caller?.threadId ?? responder?.senderThreadId;
    const senderRunId = caller?.runId ?? responder?.senderRunId;
    const sender = senderThreadId
      ? yield* projectionStore
          .getThreadRecords(senderThreadId, ["runs"], { runIds: senderRunId ? [senderRunId] : [] })
          .pipe(Effect.catch(() => Effect.succeed(undefined)))
      : undefined;
    const selection = senderRunId ? sender?.runs[0]?.modelSelection : sender?.thread.modelSelection;
    return yield* modelPolicy.origin(
      caller !== undefined || responder !== undefined,
      caller?.providerInstanceId ?? selection?.instanceId,
    );
  });

  /**
   * Shows given answers to Mods' guards and puts what they return in place. An offered choice is the
   * Agent's own words, and a secret answer is one the person gives on purpose.
   */
  const guardAnswers = Effect.fn("orchestrationV2.guardAnswers")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "runtime-request.respond" }>,
    questions: ReadonlyArray<OrchestrationV2UserInputQuestion>,
  ) {
    const mapAnswers = (map: (text: string) => string) =>
      Object.fromEntries(
        Object.entries(command.answers ?? {}).map(([id, answer]) => {
          const question = questions.find((candidate) => candidate.id === id);
          if (question?.isSecret) return [id, answer];
          const offered = new Set(
            question?.options.flatMap(({ label, value }) => [label, ...(value ? [value] : [])]),
          );
          return [id, mapStrings(answer, (text) => (offered.has(text) ? text : map(text)))];
        }),
      );
    const answers: string[] = [];
    mapAnswers((text) => {
      answers.push(text);
      return text;
    });
    const given = Object.values(command.attachmentsByQuestionId ?? {}).flat();
    if (!command.feedback && answers.length === 0 && given.length === 0)
      return { command, mods: undefined };
    const invocation = yield* ExecutionHost.MessageInvocation;
    const { content, mods } = yield* guardWords(command, {
      rootThreadId: yield* chatRootThreadId(command, command.threadId),
      from:
        command.respondedBy === undefined && invocation.senderThreadId === undefined
          ? "person"
          : "agent",
      without: command.withoutMods,
      rewritable: false,
      content: { text: command.feedback ?? "", attachments: given, answers },
    });
    let next = 0;
    const attachments = new Map(
      content.attachments.map((attachment) => [attachment.id, attachment]),
    );
    return {
      command: {
        ...command,
        ...(command.feedback === undefined ? {} : { feedback: content.text }),
        ...(command.answers === undefined
          ? {}
          : { answers: mapAnswers(() => content.answers?.[next++] ?? "") }),
        ...(command.attachmentsByQuestionId === undefined
          ? {}
          : {
              attachmentsByQuestionId: Object.fromEntries(
                Object.entries(command.attachmentsByQuestionId).map(([id, entries]) => [
                  id,
                  entries.flatMap((entry) => {
                    const checked = attachments.get(entry.id) as typeof entry | undefined;
                    return checked ? [checked] : [];
                  }),
                ]),
              ),
            }),
      },
      mods,
    };
  });

  const dispatchRuntimeRequestRespond = (
    submitted: Extract<OrchestrationV2Command, { readonly type: "runtime-request.respond" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) =>
    Effect.gen(function* () {
      const context = yield* projectionStore
        .getRuntimeResponseContext(submitted.threadId, submitted.requestId)
        .pipe(
          Effect.mapError(() => new OrchestratorProjectionError({ threadId: submitted.threadId })),
        );
      const modelPolicyOrigin = yield* requesterOrigin(submitted.respondedBy);
      const runtimeRequest = context.request;
      if (runtimeRequest === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: submitted.commandId,
          commandType: submitted.type,
          reason: "not_found",
          cause: `Runtime request ${submitted.requestId} was not found.`,
        });
      }
      const isApproval = Schema.is(ProviderRequestKind)(runtimeRequest.kind);
      if (
        ((submitted.requirePending || submitted.respondedBy !== undefined) &&
          runtimeRequest.kind !== "user_input") ||
        (runtimeRequest.kind !== "user_input" && !isApproval)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: submitted.commandId,
          commandType: submitted.type,
          reason: "not_found",
          cause: "This request does not accept this response.",
        });
      }
      const capability = runtimeRequest.responseCapability;
      const runtimeOwned = capability.type === "runtime";
      if (
        isApproval &&
        (submitted.decision === undefined || (capability.type !== "live" && !runtimeOwned))
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: submitted.commandId,
          commandType: submitted.type,
          reason: "unsupported",
          cause: "Approvals require a decision and an active execution source.",
        });
      }
      if (
        submitted.feedback !== undefined &&
        (!isApproval ||
          submitted.decision !== "decline" ||
          runtimeRequest.responseCapability.type !== "live" ||
          runtimeRequest.responseCapability.supportsFeedback !== true ||
          submitted.feedback.trim().length === 0)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: submitted.commandId,
          commandType: submitted.type,
          reason: "unsupported",
          cause: "Feedback requires a declined live approval that supports feedback.",
        });
      }
      const canReviseMessageAnswers =
        !submitted.requirePending &&
        runtimeRequest.responseCapability.type === "message" &&
        runtimeRequest.status === "resolved" &&
        runtimeRequest.decision !== "decline" &&
        runtimeRequest.decision !== "cancel";
      if (runtimeRequest.status !== "pending" && !canReviseMessageAnswers) {
        return yield* new OrchestratorDispatchError({
          commandId: submitted.commandId,
          commandType: submitted.type,
          reason: "not_pending",
          cause: `Runtime request ${submitted.requestId} is ${runtimeRequest.status}.`,
        });
      }
      if (runtimeRequest.responseCapability.type === "not_resumable") {
        return yield* new OrchestratorDispatchError({
          commandId: submitted.commandId,
          commandType: submitted.type,
          reason: "unsupported",
          cause: runtimeRequest.responseCapability.reason,
        });
      }
      const providerSessionId =
        runtimeRequest.responseCapability.type === "live"
          ? runtimeRequest.responseCapability.providerSessionId
          : null;
      const providerSession = context.session;
      if (
        providerSessionId !== null &&
        (providerSession === undefined ||
          providerSession.status === "stopped" ||
          providerSession.status === "error")
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: submitted.commandId,
          commandType: submitted.type,
          cause: `Provider session ${providerSessionId} was not found.`,
        });
      }

      const now = yield* DateTime.now;
      const approvalTurnItem = context.item;
      if (
        isApproval &&
        approvalTurnItem?.type === "approval_request" &&
        approvalTurnItem.options?.length &&
        !approvalTurnItem.options.some((option) => option.decision === submitted.decision)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: submitted.commandId,
          commandType: submitted.type,
          reason: "unsupported",
          cause: "This approval does not offer that decision.",
        });
      }
      const offeredChoices =
        isApproval && approvalTurnItem?.type === "approval_request"
          ? (approvalTurnItem.options?.filter((option) => option.decision === submitted.decision) ??
            [])
          : [];
      if (
        (submitted.optionId !== undefined &&
          !offeredChoices.some((option) => option.optionId === submitted.optionId)) ||
        (submitted.optionId === undefined && offeredChoices.length > 1)
      )
        return yield* new OrchestratorDispatchError({
          commandId: submitted.commandId,
          commandType: submitted.type,
          reason: "unsupported",
          cause: "Choose the exact approval scope.",
        });
      const { command, mods } = yield* guardAnswers(
        submitted,
        approvalTurnItem?.type === "user_input_request" ? approvalTurnItem.questions : [],
      );
      const messageResponse = runtimeRequest.responseCapability.type === "message";
      const cancelled = command.decision === "decline" || command.decision === "cancel";
      // A request can arrive before its card. Cancellation needs no answer fields.
      if (messageResponse && !cancelled && approvalTurnItem?.type !== "user_input_request") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "The question for this request was not found.",
        });
      }
      const previousAnswer =
        approvalTurnItem?.type === "user_input_request"
          ? approvalTurnItem.questionAnswer
          : undefined;
      let replies: Array<AsyncQuestionReply> = [];
      if (messageResponse && !cancelled && approvalTurnItem?.type === "user_input_request") {
        const batch = selectAsyncQuestionReplyBatch({
          questions: approvalTurnItem.questions,
          answers: command.answers,
          attachmentsByQuestionId: command.attachmentsByQuestionId,
          previous: previousAnswer,
        });
        if (batch.type === "unchanged") {
          if (command.requirePending)
            return yield* new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              reason: "not_pending",
              cause: "The user-input request was already answered.",
            });
          return;
        }
        if (batch.type === "invalid")
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: batch.message,
          });
        replies = batch.replies;
      }
      const answers = messageResponse
        ? {
            ...previousAnswer?.answers,
            ...Object.fromEntries(replies.map(({ questionId, answer }) => [questionId, answer])),
          }
        : command.answers;
      const fullyAnswered =
        !messageResponse ||
        cancelled ||
        (approvalTurnItem?.type === "user_input_request" &&
          approvalTurnItem.questions.every((question) => answers?.[question.id] !== undefined));
      const messageId =
        command.messageId ??
        idAllocator.derive.questionAnswerMessage({
          requestId: command.requestId,
          commandId: command.commandId,
        });
      const attachmentsByQuestionId = {
        ...previousAnswer?.attachmentsByQuestionId,
        ...Object.fromEntries(
          replies.map(({ questionId }) => [
            questionId,
            command.attachmentsByQuestionId?.[questionId] ?? [],
          ]),
        ),
      };
      const {
        respondedBy: _previousResponder,
        responseFingerprint: _previousFingerprint,
        ...requestState
      } = runtimeRequest;
      const resolvedRequest = {
        ...requestState,
        status: fullyAnswered ? ("resolved" as const) : ("pending" as const),
        resolvedAt: fullyAnswered ? now : null,
        ...(command.decision === undefined ? {} : { decision: command.decision }),
        ...(command.optionId === undefined ? {} : { optionId: command.optionId }),
        ...(command.feedback === undefined ? {} : { feedback: command.feedback }),
        ...(answers === undefined ? {} : { answers }),
        ...(command.respondedBy === undefined ? {} : { respondedBy: command.respondedBy }),
        ...(command.responseFingerprint === undefined
          ? {}
          : { responseFingerprint: command.responseFingerprint }),
      };
      const emitEvent = emit(events, command);
      if (capability.type === "runtime" && capability.chatGrant !== undefined) {
        const thread = yield* projectionStore
          .getThread(command.threadId)
          .pipe(mapDispatchError(command));
        if (thread.runtimeChatGrants?.modeRevision !== capability.chatGrant.modeRevision)
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            reason: "not_pending",
            cause: "The conversation's permission mode changed.",
          });
        if (command.decision === "acceptForSession") {
          const runtimeChatGrants = addRuntimeChatGrant(thread, capability.chatGrant.grant);
          if (runtimeChatGrants !== undefined)
            yield* emitEvent({
              type: "thread.runtime-chat-grant-added",
              threadId: command.threadId,
              occurredAt: now,
              payload: { ...thread, runtimeChatGrants },
            });
        }
      }
      const requestNode = context.node;
      const resolvedNodeStatus = cancelled
        ? ("cancelled" as const)
        : fullyAnswered
          ? ("completed" as const)
          : ("waiting" as const);
      yield* emitEvent({
        type: "runtime-request.updated",
        threadId: command.threadId,
        ...(requestNode?.runId == null ? {} : { runId: requestNode.runId }),
        nodeId: runtimeRequest.nodeId,
        ...(providerSession === undefined
          ? {}
          : {
              driver: providerSession.driver,
              providerInstanceId: providerSession.providerInstanceId,
            }),
        occurredAt: now,
        payload: resolvedRequest,
      });
      if (requestNode !== undefined) {
        yield* emitEvent({
          type: "node.updated",
          threadId: command.threadId,
          ...(requestNode.runId === null ? {} : { runId: requestNode.runId }),
          nodeId: requestNode.id,
          ...(providerSession === undefined
            ? {}
            : {
                driver: providerSession.driver,
                providerInstanceId: providerSession.providerInstanceId,
              }),
          occurredAt: now,
          payload: {
            ...requestNode,
            status: resolvedNodeStatus,
            completedAt: fullyAnswered ? now : null,
          },
        });
      }

      if (approvalTurnItem !== undefined) {
        const answeredItem =
          approvalTurnItem.type === "approval_request" && command.decision !== undefined
            ? {
                ...approvalTurnItem,
                decision: command.decision,
                ...(command.optionId === undefined ? {} : { optionId: command.optionId }),
                ...(command.feedback === undefined ? {} : { feedback: command.feedback }),
              }
            : approvalTurnItem;
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          ...(approvalTurnItem.runId === null ? {} : { runId: approvalTurnItem.runId }),
          ...(approvalTurnItem.nodeId === null ? {} : { nodeId: approvalTurnItem.nodeId }),
          ...(providerSession === undefined
            ? {}
            : {
                driver: providerSession.driver,
                providerInstanceId: providerSession.providerInstanceId,
              }),
          occurredAt: now,
          payload: {
            ...answeredItem,
            ...(approvalTurnItem.type === "user_input_request" && command.answers !== undefined
              ? {
                  questionAnswer: {
                    requestId: command.requestId,
                    ...(command.respondedBy ? { respondedBy: command.respondedBy } : {}),
                    ...(messageResponse
                      ? { messageIds: [...(previousAnswer?.messageIds ?? []), messageId] }
                      : {}),
                    answers: answers ?? {},
                    attachmentsByQuestionId: messageResponse
                      ? attachmentsByQuestionId
                      : (command.attachmentsByQuestionId ?? {}),
                    questionTextById: Object.fromEntries(
                      approvalTurnItem.questions.map((question) => [
                        question.id,
                        question.question,
                      ]),
                    ),
                  },
                }
              : {}),
            status: resolvedNodeStatus,
            completedAt: fullyAnswered ? now : null,
            updatedAt: now,
          },
        });
      }
      if (runtimeRequest.responseCapability.type === "message") {
        if (resolvedNodeStatus === "cancelled") return;
        let dispatchMode: Extract<
          OrchestrationV2Command,
          { type: "message.dispatch" }
        >["dispatchMode"] = {
          type: "queue_after_active",
        };
        const {
          run: activeRun,
          providerThread: activeProviderThread,
          providerTurn: activeProviderTurn,
        } = yield* projectionStore
          .getRunningTurnContext(command.threadId)
          .pipe(mapDispatchError(command));
        if (
          !command.queueAnswer &&
          activeRun &&
          activeProviderTurn &&
          activeProviderThread?.providerSessionId
        ) {
          const activeSession = yield* providerSessions
            .get(activeProviderThread.providerSessionId)
            .pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestratorDispatchError({
                    commandId: command.commandId,
                    commandType: command.type,
                    cause,
                  }),
              ),
            );
          if (
            Option.isSome(activeSession) &&
            activeSession.value.providerSession.capabilities.turns.supportsActiveSteering
          ) {
            dispatchMode = { type: "steer_active", targetRunId: activeRun.id };
          }
        }
        // The resolution and normal message dispatch share one event transaction.
        const replyCommand: Extract<OrchestrationV2Command, { type: "message.dispatch" }> = {
          type: "message.dispatch",
          commandId: command.commandId,
          threadId: command.threadId,
          messageId,
          text: questionRepliesText(replies),
          questionReplies: {
            ...(runtimeRequest.responseCapability.replyFormat === undefined
              ? {}
              : { replyFormat: runtimeRequest.responseCapability.replyFormat }),
            replies,
          },
          attachments: [
            ...new Map(
              replies.flatMap(({ questionId }) =>
                (command.attachmentsByQuestionId?.[questionId] ?? []).map(
                  (attachment) => [attachment.id, attachment] as const,
                ),
              ),
            ).values(),
          ],
          ...(command.respondedBy
            ? {
                createdBy: "agent" as const,
                creationSource: "mcp" as const,
                senderThreadId: command.respondedBy.senderThreadId,
                senderRunId: command.respondedBy.senderRunId,
                respondedBy: command.respondedBy,
              }
            : { createdBy: "user" as const, creationSource: "server" as const }),
          dispatchMode,
          // The message says what was hidden in the answers.
          guarded: { mods },
        };
        const admitted = yield* dispatchMessage(replyCommand, events, effects);
        return yield* recordStartedSubagentFollowup(admitted, events).pipe(
          mapDispatchError(command),
        );
      }
      if (providerSessionId === null && !runtimeOwned) return;
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:runtime-request.respond:${command.requestId}`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: {
            type: "runtime-request.respond",
            ...(!runtimeOwned && context.node?.runId
              ? {
                  runId: context.node.runId,
                  activationClass: command.respondedBy
                    ? ("continuation" as const)
                    : ("person" as const),
                }
              : {}),
            modelPolicyOrigin,
            ...(providerSessionId === null ? {} : { providerSessionId }),
            requestId: command.requestId,
            ...(command.decision === undefined ? {} : { decision: command.decision }),
            ...(command.optionId === undefined ? {} : { optionId: command.optionId }),
            ...(command.feedback === undefined ? {} : { feedback: command.feedback }),
            ...(command.answers === undefined ? {} : { answers: command.answers }),
          },
        } satisfies PendingOrchestrationEffectV2,
      ]);
      if (!isApproval || command.decision !== "cancel") return;
      const owningRunId = context.node?.runId ?? approvalTurnItem?.runId;
      if (owningRunId == null) return;
      const owner = yield* projectionStore
        .getThreadRecords(command.threadId, ["runs", "providerTurns", "providerThreads"])
        .pipe(mapDispatchError(command));
      const run = owner.runs.find((run) => run.id === owningRunId);
      if (!run || !isBlockingRun(run)) return;
      const providerThread = owner.providerThreads.find(
        (thread) => thread.id === run.providerThreadId,
      );
      if (capability.type === "runtime") {
        if (run.activeAttemptId !== capability.attemptId) return;
      } else if (providerThread?.providerSessionId !== providerSessionId) return;
      // A late answer may deny its old callback, but cannot stop a replacement native turn.
      if (
        runtimeRequest.providerTurnId !== null &&
        !owner.providerTurns.some(
          (turn) => turn.id === runtimeRequest.providerTurnId && turn.status === "running",
        )
      )
        return;
      yield* dispatchRunInterrupt(
        {
          type: "run.interrupt",
          commandId: command.commandId,
          threadId: command.threadId,
          runId: owningRunId,
          holdQueue: true,
          reason: "Execution approval declined and stopped",
        },
        events,
        effects,
      );
    });

  // Ordinary input enters the transcript through a command or the queue scheduler.
  // Both commit the same cancellation events alongside the admitted message, before
  // provider delivery. Panel and Inbox answers are server-created user messages.
  // Dismissal is a consequence of the person's message, never a condition for it: a
  // question that cannot be dismissed stays open and the message is still accepted.
  const messageQuestionDismissals = Effect.fnUntraced(function* (
    commandId: CommandId,
    message: OrchestrationV2ConversationMessage,
  ): Effect.fn.Return<readonly OrchestrationV2DomainEvent[]> {
    if (
      message.role !== "user" ||
      message.createdBy !== "user" ||
      (message.creationSource !== "web" && message.creationSource !== "mobile") ||
      message.senderThreadId !== undefined ||
      message.scheduledTaskId !== undefined ||
      message.delivery === "accepted" ||
      isRuntimeDeliveryMessage(message) ||
      isNativeMaintenanceCommand(message)
    )
      return [];
    const keepOpen = (cause: unknown, requestId?: RuntimeRequestId) =>
      Effect.logWarning("A question the person moved past stays open", {
        threadId: message.threadId,
        messageId: message.id,
        requestId,
        cause,
      });
    const questions = yield* projectionStore
      .getQuestionsBeforeMessage(message.threadId, message.createdAt)
      .pipe(Effect.catch((cause) => keepOpen(cause).pipe(Effect.as([]))));
    const dismissals: Array<OrchestrationV2DomainEvent> = [];
    for (const question of questions) {
      // Each question commits whole or not at all; one failure leaves its siblings unaffected.
      const events = yield* Ref.make<Array<OrchestrationV2DomainEvent>>([]);
      const effects = yield* Ref.make<Array<PendingOrchestrationEffectV2>>([]);
      const dismissed = yield* dispatchRuntimeRequestRespond(
        {
          type: "runtime-request.respond",
          commandId,
          ...question,
          decision: "cancel",
          requirePending: true,
        },
        events,
        effects,
      ).pipe(
        Effect.as(true),
        Effect.catch((cause) => keepOpen(cause, question.requestId).pipe(Effect.as(false))),
      );
      if (dismissed) dismissals.push(...(yield* Ref.get(events)));
    }
    return dismissals;
  });

  const dispatchThreadUserInputDismiss = (
    command: Extract<OrchestrationV2Command, { readonly type: "thread.user-input.dismiss" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) =>
    Effect.gen(function* () {
      const request = yield* projectionStore
        .getRuntimeRequest(command.threadId, command.requestId)
        .pipe(
          Effect.mapError(() => new OrchestratorProjectionError({ threadId: command.threadId })),
        );
      if (request === undefined || request.status !== "pending") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "This question has already been answered.",
        });
      }
      if (request.kind !== "user_input" || request.responseCapability.type !== "message") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "This question needs an answer. Answer it or stop the turn.",
        });
      }
      yield* dispatchRuntimeRequestRespond(
        {
          type: "runtime-request.respond",
          commandId: command.commandId,
          threadId: command.threadId,
          requestId: command.requestId,
          decision: "cancel",
          ...(command.respondedBy === undefined ? {} : { respondedBy: command.respondedBy }),
        },
        events,
        effects,
      );
    });

  const dispatchQueuedMessagePromoteToSteer = (
    command: Extract<OrchestrationV2Command, { readonly type: "queued-message.promote-to-steer" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    liveTurnId?: OrchestrationV2ProviderTurn["id"],
  ) =>
    Effect.gen(function* () {
      const projection = yield* projectionStore
        .getThreadRecords(
          command.threadId,
          [
            "runs",
            "nodes",
            "attempts",
            "messages",
            "providerThreads",
            "providerTurns",
            "providerSessions",
            "turnItems",
            "runtimeRequests",
            "subagents",
          ],
          { turnItemTypes: [], messageRoles: ["user"] },
        )
        .pipe(
          Effect.mapError(() => new OrchestratorProjectionError({ threadId: command.threadId })),
        );
      if (projection.thread.archivedAt !== null || projection.thread.deletedAt !== null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} is not active.`,
        });
      }
      const queuedRun = projection.runs.find((candidate) => candidate.id === command.queuedRunId);
      if (queuedRun === undefined || queuedRun.status !== "queued") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Queued run ${command.queuedRunId} is not queued.`,
        });
      }
      if (queuedRun.interactionMode !== undefined)
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "A queued Agent config must start a new Turn.",
        });
      const queuedRootNode =
        queuedRun.rootNodeId === null
          ? undefined
          : projection.nodes.find((candidate) => candidate.id === queuedRun.rootNodeId);
      const queuedAttempt =
        queuedRun.activeAttemptId === null
          ? undefined
          : projection.attempts.find((candidate) => candidate.id === queuedRun.activeAttemptId);
      const queuedMessage = projection.messages.find(
        (candidate) => candidate.id === queuedRun.userMessageId,
      );
      if (
        queuedRootNode === undefined ||
        queuedAttempt === undefined ||
        queuedMessage === undefined
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Queued run ${queuedRun.id} is missing message or execution state.`,
        });
      }
      // Nodex itself moves a waiting notice into the Turn that has just started; a person's
      // queue action cannot steer a Runtime delivery.
      const notice = liveTurnId !== undefined && joinsRunningReply(queuedMessage);
      if (isRuntimeDeliveryMessage(queuedMessage) && !notice) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Runtime deliveries cannot be promoted to Steer.",
        });
      }

      const targetRun = projection.runs.find((run) => run.id === command.targetRunId);
      const modelSelection =
        liveTurnId === undefined
          ? projection.thread.modelSelection
          : notice && targetRun !== undefined
            ? targetRun.modelSelection
            : queuedRun.modelSelection;
      const modelPolicyOrigin =
        liveTurnId === undefined
          ? yield* requesterOrigin(command.requestedBy)
          : (queuedRun.modelPolicyOrigin ?? "automatic");
      if (liveTurnId !== undefined) {
        const steering =
          targetRun === undefined ? undefined : inspectRunSteering(projection, targetRun);
        const entry = notice
          ? yield* noticeEntryTurn(command.threadId, projection).pipe(mapDispatchError(command))
          : undefined;
        if (
          targetRun === undefined ||
          (notice
            ? entry?.run.id !== command.targetRunId ||
              entry.providerTurn.id !== liveTurnId ||
              queuedRun.declinedProviderTurnId === liveTurnId ||
              !queuedNoticeDeliverable(projection, queuedMessage)
            : queuedRun.steerTargetRunId === undefined ||
              projection.runs.some(
                (run) =>
                  run.id === queuedRun.steerTargetRunId &&
                  run.id !== command.targetRunId &&
                  isBlockingRun(run) &&
                  inspectRunSteering(projection, run).type !== "completed",
              )) ||
          queuedRun.queueHeld === true ||
          steering?.type !== "ready" ||
          steering.providerTurn?.id !== liveTurnId ||
          (yield* stopReachedRun(command, command.threadId, command.targetRunId))
        )
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "The queued message can no longer steer that Turn.",
          });
        yield* mapDispatchError(command)(modelPolicy.assert(modelSelection, modelPolicyOrigin));
        yield* mapDispatchError(command)(
          modelPolicy.assert(targetRun.modelSelection, modelPolicyOrigin),
        );
      }

      const { deferredDelegatedFollowup: _, ...placeholder } = queuedRun;
      const now = yield* DateTime.now;
      const emitEvent = emit(events, command);
      yield* emitEvent({
        type: "run.updated",
        threadId: command.threadId,
        runId: queuedRun.id,
        nodeId: queuedRootNode.id,
        providerInstanceId: queuedRun.providerInstanceId,
        occurredAt: now,
        payload: {
          ...placeholder,
          status: "cancelled",
          queuePosition: null,
          completedAt: now,
        },
      });
      yield* emitEvent({
        type: "run-attempt.updated",
        threadId: command.threadId,
        runId: queuedRun.id,
        nodeId: queuedRootNode.id,
        providerInstanceId: queuedRun.providerInstanceId,
        occurredAt: now,
        payload: {
          ...queuedAttempt,
          status: "cancelled",
          completedAt: now,
        },
      });
      yield* emitEvent({
        type: "node.updated",
        threadId: command.threadId,
        runId: queuedRun.id,
        nodeId: queuedRootNode.id,
        providerInstanceId: queuedRun.providerInstanceId,
        occurredAt: now,
        payload: {
          ...queuedRootNode,
          status: "cancelled",
          completedAt: now,
        },
      });

      yield* dispatchSteerIntoRun({
        modelPolicyOrigin,
        command,
        events,
        effects,
        projection,
        modelSelection,
        targetRunId: command.targetRunId,
        messageId: queuedMessage.id,
        notification: queuedMessage.notification,
        ...(queuedMessage.delegatedCompletion === undefined
          ? {}
          : { delegatedCompletion: queuedMessage.delegatedCompletion }),
        ...(queuedMessage.delegatedQuestion === undefined
          ? {}
          : { delegatedQuestion: queuedMessage.delegatedQuestion }),
        text: queuedMessage.text,
        ...(queuedMessage.questionReplies === undefined
          ? {}
          : { questionReplies: queuedMessage.questionReplies }),
        ...(queuedMessage.skillInvocations === undefined
          ? {}
          : { skillInvocations: queuedMessage.skillInvocations }),
        attachments: queuedMessage.attachments,
        ...(queuedMessage.context ? { context: queuedMessage.context } : {}),
        createdBy: queuedMessage.createdBy,
        creationSource: queuedMessage.creationSource,
        ...(queuedMessage.scheduledTaskId === undefined
          ? {}
          : { scheduledTaskId: queuedMessage.scheduledTaskId }),
        ...(queuedMessage.senderThreadId === undefined
          ? {}
          : { senderThreadId: queuedMessage.senderThreadId }),
        ...(queuedMessage.respondedBy === undefined
          ? {}
          : { respondedBy: queuedMessage.respondedBy }),
        forceRestart: false,
      });
    });

  const dispatchQueuedRunReorder = (
    command: Extract<OrchestrationV2Command, { readonly type: "queued-run.reorder" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) =>
    Effect.gen(function* () {
      const projection = yield* projectionStore
        .getThreadRecords(command.threadId, ["runs", "messages"], { messageRoles: ["user"] })
        .pipe(
          Effect.mapError(() => new OrchestratorProjectionError({ threadId: command.threadId })),
        );
      const queuedRuns = queuedRunsInDeliveryOrder(projection);
      const moving = queuedRuns.find((run) => run.id === command.runId);
      if (moving === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Run ${command.runId} is not queued.`,
        });
      }
      if (moving.steerTargetRunId !== undefined || isRuntimeDeliveryRun(projection, moving)) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Runtime deliveries cannot be reordered.",
        });
      }
      if (
        command.beforeRunId !== null &&
        queuedRuns.some(
          (run) =>
            run.id === command.beforeRunId &&
            (run.steerTargetRunId !== undefined || isRuntimeDeliveryRun(projection, run)),
        )
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Runtime deliveries cannot be reorder targets.",
        });
      }
      const reorderableRuns = queuedRuns.filter(
        (run) => run.steerTargetRunId === undefined && !isRuntimeDeliveryRun(projection, run),
      );
      const withoutMoving = reorderableRuns.filter((run) => run.id !== command.runId);
      const beforeIndex =
        command.beforeRunId === null
          ? withoutMoving.length
          : withoutMoving.findIndex((run) => run.id === command.beforeRunId);
      if (beforeIndex === -1) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Queue target ${command.beforeRunId} is not queued.`,
        });
      }
      const reordered = [
        ...withoutMoving.slice(0, beforeIndex),
        moving,
        ...withoutMoving.slice(beforeIndex),
      ];
      // Reuse the user's existing slots; reordering cannot move or rewrite runtime deliveries.
      const positions = reorderableRuns
        .map((run) => run.queuePosition ?? run.ordinal)
        .toSorted((a, b) => a - b);
      const now = yield* DateTime.now;
      const emitEvent = emit(events, command);
      yield* Effect.forEach(
        reordered,
        (run, index) =>
          Effect.gen(function* () {
            const queuePosition = positions[index]!;
            if (run.queuePosition === queuePosition) {
              return;
            }
            yield* emitEvent({
              type: "run.updated",
              threadId: command.threadId,
              runId: run.id,
              ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
              providerInstanceId: run.providerInstanceId,
              occurredAt: now,
              payload: {
                ...run,
                queuePosition,
              },
            });
          }),
        { concurrency: 1 },
      );
    });

  const dispatchQueuedRunCancel = (
    command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "queued-run.cancel" | "queued-run.cancel-internal" }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) =>
    Effect.gen(function* () {
      const projection = yield* projectionStore
        .getThreadRecords(
          command.threadId,
          ["runs", "messages", "nodes", "attempts", "subagents", "turnItems"],
          { turnItemTypes: [], messageRoles: ["user"] },
        )
        .pipe(
          Effect.mapError(() => new OrchestratorProjectionError({ threadId: command.threadId })),
        );
      const queuedRun = projection.runs.find((candidate) => candidate.id === command.runId);
      if (queuedRun === undefined || queuedRun.status !== "queued") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Run ${command.runId} is not queued.`,
        });
      }
      const queuedMessage = projection.messages.find(
        (candidate) => candidate.id === queuedRun.userMessageId,
      );
      if (command.type === "queued-run.cancel" && isRuntimeDeliveryRun(projection, queuedRun)) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Runtime deliveries cannot be cancelled from the user queue.",
        });
      }
      if (queuedMessage?.delegatedCompletion !== undefined) {
        const now = yield* DateTime.now;
        yield* disposeDelegatedCompletionCohort({
          command,
          events,
          projection,
          parentRunId: queuedMessage.delegatedCompletion.parentRunId,
          disposition: "disposed",
          now,
        });
        return;
      }
      yield* cancelQueuedRun(command, events, queuedRun, projection);
    });

  const cancelQueuedRun = (
    command: OrchestrationV2ServerCommand,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    queuedRun: OrchestrationV2Run,
    projection: Pick<OrchestrationV2ThreadProjection, "nodes" | "attempts">,
  ) =>
    Effect.gen(function* () {
      const threadId = queuedRun.threadId;
      const queuedRootNode =
        queuedRun.rootNodeId === null
          ? undefined
          : projection.nodes.find((candidate) => candidate.id === queuedRun.rootNodeId);
      const queuedAttempt =
        queuedRun.activeAttemptId === null
          ? undefined
          : projection.attempts.find((candidate) => candidate.id === queuedRun.activeAttemptId);

      const now = yield* DateTime.now;
      const emitEvent = emit(events, command);
      yield* emitEvent({
        type: "run.updated",
        threadId,
        runId: queuedRun.id,
        ...(queuedRun.rootNodeId === null ? {} : { nodeId: queuedRun.rootNodeId }),
        providerInstanceId: queuedRun.providerInstanceId,
        occurredAt: now,
        payload: {
          ...queuedRun,
          status: "cancelled",
          queueHeld: false,
          queuePosition: null,
          completedAt: now,
        },
      });
      if (queuedRun.steerTargetRunId !== undefined)
        yield* emitEvent({
          type: "message.delivery.updated",
          threadId,
          runId: queuedRun.steerTargetRunId,
          occurredAt: now,
          payload: { messageId: queuedRun.userMessageId, delivery: "not_sent" },
        });
      if (queuedAttempt !== undefined && queuedRootNode !== undefined) {
        yield* emitEvent({
          type: "run-attempt.updated",
          threadId,
          runId: queuedRun.id,
          nodeId: queuedRootNode.id,
          providerInstanceId: queuedRun.providerInstanceId,
          occurredAt: now,
          payload: {
            ...queuedAttempt,
            status: "cancelled",
            completedAt: now,
          },
        });
      }
      if (queuedRootNode !== undefined) {
        yield* emitEvent({
          type: "node.updated",
          threadId,
          runId: queuedRun.id,
          nodeId: queuedRootNode.id,
          providerInstanceId: queuedRun.providerInstanceId,
          occurredAt: now,
          payload: {
            ...queuedRootNode,
            status: "cancelled",
            completedAt: now,
          },
        });
      }
    });

  const dispatchQueuedRunEdit = (
    submitted: Extract<OrchestrationV2Command, { readonly type: "queued-run.edit" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) =>
    Effect.gen(function* () {
      const projection = yield* projectionStore
        .getThreadRecords(submitted.threadId, ["runs", "messages", "turnItems"], {
          runIds: [submitted.runId],
          turnItemTypes: ["user_message"],
          messageRoles: ["user"],
        })
        .pipe(
          Effect.mapError(() => new OrchestratorProjectionError({ threadId: submitted.threadId })),
        );
      const queuedRun = projection.runs.find((candidate) => candidate.id === submitted.runId);
      if (queuedRun === undefined || queuedRun.status !== "queued") {
        return yield* new OrchestratorDispatchError({
          commandId: submitted.commandId,
          commandType: submitted.type,
          cause: `Run ${submitted.runId} is not queued.`,
        });
      }
      const queuedMessage = projection.messages.find(
        (candidate) => candidate.id === queuedRun.userMessageId,
      );
      if (queuedMessage === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: submitted.commandId,
          commandType: submitted.type,
          cause: `Queued run ${queuedRun.id} has no user message.`,
        });
      }
      if (isRuntimeDeliveryMessage(queuedMessage)) {
        return yield* new OrchestratorDispatchError({
          commandId: submitted.commandId,
          commandType: submitted.type,
          cause: "Runtime deliveries cannot be edited.",
        });
      }
      // Only what this edit brings is new; the message keeps parts that were already checked.
      const { senderThreadId } = yield* ExecutionHost.MessageInvocation;
      const content = {
        text: submitted.text,
        context: submitted.context,
        attachments: submitted.attachments ?? [],
      };
      const guarded =
        submitted.guarded !== undefined
          ? { content, mods: submitted.guarded.mods }
          : yield* guardWords(submitted, {
              rootThreadId: yield* chatRootThreadId(submitted, submitted.threadId),
              from: senderThreadId === undefined ? "person" : "agent",
              without: submitted.withoutMods,
              rewritable: true,
              kept: queuedMessage.attachments,
              content,
            });
      const command = {
        ...submitted,
        text: guarded.content.text,
        ...(submitted.attachments === undefined
          ? {}
          : { attachments: guarded.content.attachments }),
      };
      const editedContext =
        guarded.content.context ??
        (queuedMessage.context === undefined ? undefined : withoutModNotes(queuedMessage.context));
      const remaining = command.attachments ?? queuedMessage.attachments;
      if (
        command.text.trim().length === 0 &&
        remaining.length === 0 &&
        (editedContext?.records.length ?? 0) === 0
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Queued run ${command.runId} cannot be edited to an empty message.`,
        });
      }
      const queuedTurnItem = projection.turnItems.find(
        (candidate) =>
          candidate.type === "user_message" && candidate.messageId === queuedMessage.id,
      );

      const now = yield* DateTime.now;
      const emitEvent = emit(events, command);
      if (
        command.modelSelection !== undefined &&
        command.modelSelection.instanceId !== queuedRun.providerInstanceId
      )
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Queued edit cannot change the Agent connection.",
        });
      if (command.modelSelection !== undefined || command.interactionMode !== undefined)
        yield* emitEvent({
          type: "run.updated",
          threadId: command.threadId,
          runId: queuedRun.id,
          providerInstanceId: queuedRun.providerInstanceId,
          occurredAt: now,
          payload: {
            ...queuedRun,
            ...(command.modelSelection === undefined
              ? {}
              : { modelSelection: command.modelSelection }),
            ...(command.interactionMode === undefined
              ? {}
              : { interactionMode: command.interactionMode }),
          },
        });
      const editedAttachments =
        command.attachments === undefined ? {} : { attachments: command.attachments };
      // Rewritten words are what the Agent gets, no longer the answers that were given.
      const isStillAnswer =
        queuedMessage.questionReplies !== undefined && command.text === queuedMessage.text;
      const editedReplies = isStillAnswer ? {} : { questionReplies: undefined };
      // Answers that stay as they were given are still answers, which no Mod rewrites.
      const editedMods =
        isStillAnswer && guarded.mods ? withoutPendingRewrite(guarded.mods) : guarded.mods;
      yield* emitEvent({
        type: "message.updated",
        threadId: command.threadId,
        runId: queuedRun.id,
        ...(queuedRun.rootNodeId === null ? {} : { nodeId: queuedRun.rootNodeId }),
        providerInstanceId: queuedRun.providerInstanceId,
        occurredAt: now,
        payload: {
          ...queuedMessage,
          text: command.text,
          ...editedReplies,
          ...(command.skillInvocations ? { skillInvocations: command.skillInvocations } : {}),
          ...editedAttachments,
          ...(editedContext ? { context: editedContext } : {}),
          mods: editedMods,
          updatedAt: now,
        },
      });
      if (queuedTurnItem !== undefined && queuedTurnItem.type === "user_message") {
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          runId: queuedRun.id,
          ...(queuedRun.rootNodeId === null ? {} : { nodeId: queuedRun.rootNodeId }),
          providerInstanceId: queuedRun.providerInstanceId,
          occurredAt: now,
          payload: {
            ...queuedTurnItem,
            text: command.text,
            ...editedReplies,
            ...editedAttachments,
            ...(editedContext ? { context: editedContext } : {}),
            mods: editedMods,
            updatedAt: now,
          },
        });
      }
    });

  const loadProjectionForCommand = <K extends ProjectionRecordField>(
    command: OrchestrationV2Command,
    fields: ReadonlyArray<K>,
    filter?: ProjectionRecordFilter,
  ) =>
    projectionStore
      .getThreadRecords(commandThreadId(command), fields, filter)
      .pipe(
        Effect.mapError(
          () => new OrchestratorProjectionError({ threadId: commandThreadId(command) }),
        ),
      );

  const requeueWorkspaceMissingRun = Effect.fn("Orchestrator.requeueWorkspaceMissingRun")(
    function* (
      command: Extract<
        OrchestrationV2Command,
        { readonly type: "run.workspace-missing.retry" | "thread.metadata.update" }
      >,
      thread: OrchestrationV2AppThread,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    ) {
      if (
        thread.id !== thread.lineage.rootThreadId ||
        thread.archivedAt !== null ||
        thread.deletedAt !== null ||
        thread.executionHandoff != null ||
        (yield* projectionStore.isExecutionPaused(thread.id).pipe(mapDispatchError(command)))
      )
        return;
      const records = yield* loadProjectionForCommand(command, ["runs"], {
        runOrder: "desc",
        runLimit: 1,
      });
      const run = records.runs[0];
      if (run?.status !== "failed" || run.startedAt !== null || run.activeAttemptId === null)
        return;
      const state = yield* loadProjectionForCommand(command, ["attempts", "turnItems"], {
        attemptIds: [run.activeAttemptId],
        turnItemRunId: run.id,
        turnItemTypes: ["error"],
        turnItemStatuses: ["failed"],
      });
      const attempt = state.attempts[0];
      if (
        attempt?.status !== "failed" ||
        attempt.providerTurnId !== null ||
        attempt.startedAt !== null
      )
        return;
      const failureItem = state.turnItems.find(
        (item): item is Extract<OrchestrationV2TurnItem, { readonly type: "error" }> =>
          item.type === "error" &&
          item.nodeId === attempt.rootNodeId &&
          item.failure.code === NODEX_FAILURE_CODES.workspaceMissing,
      );
      if (failureItem === undefined) return;
      const shell = yield* projectionStore
        .getThreadShell(thread.id)
        .pipe(mapDispatchError(command));
      const competing = yield* loadProjectionForCommand(command, ["runs"], {
        runStatuses: ["preparing", "starting", "running", "waiting", "queued"],
        runLimit: 1,
      });
      if (
        shell === null ||
        shell.pendingRuntimeRequest !== null ||
        (shell.pendingBackgroundTasks?.length ?? 0) > 0 ||
        competing.runs.length > 0
      )
        return;
      const message = yield* projectionStore
        .getRunMessage(thread.id, run.id)
        .pipe(mapDispatchError(command));
      if (message?.delivery !== "pending") return;
      const { cwd } = yield* runtimePolicy
        .resolve({ thread, modelSelection: run.modelSelection })
        .pipe(mapDispatchError(command));
      if (
        cwd === null ||
        !(yield* fileSystem.stat(cwd).pipe(
          Effect.map((stat) => stat.type === "Directory"),
          Effect.orElseSucceed(() => false),
        ))
      )
        return;

      // A new attempt gives the queue start a fresh outbox identity and a
      // checkpoint scope at the current location. The original message stays pending.
      const attemptOrdinal = attempt.attemptOrdinal + 1;
      const attemptId = idAllocator.derive.runAttempt({ runId: run.id, attemptOrdinal });
      const rootNodeId = idAllocator.derive.rootNodeAttempt({ runId: run.id, attemptOrdinal });
      const now = yield* DateTime.now;
      const scope = {
        threadId: thread.id,
        runId: run.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
      };
      const emitEvent = emit(events, command);
      yield* emitEvent({
        ...scope,
        type: "turn-item.updated",
        payload: { ...failureItem, status: "cancelled", updatedAt: now },
      });
      yield* emitEvent({
        ...scope,
        nodeId: rootNodeId,
        type: "run-attempt.created",
        payload: {
          id: attemptId,
          runId: run.id,
          attemptOrdinal,
          rootNodeId,
          providerInstanceId: run.providerInstanceId,
          providerThreadId: attempt.providerThreadId,
          providerTurnId: null,
          reason: "retry",
          continuation: "resend",
          status: "pending",
          startedAt: null,
          completedAt: null,
        },
      });
      yield* emitEvent({
        ...scope,
        nodeId: rootNodeId,
        type: "node.updated",
        payload: {
          id: rootNodeId,
          threadId: thread.id,
          runId: run.id,
          parentNodeId: null,
          rootNodeId,
          kind: "root_turn",
          status: "pending",
          countsForRun: true,
          providerThreadId: attempt.providerThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: null,
          startedAt: null,
          completedAt: null,
        },
      });
      yield* emitEvent({
        ...scope,
        nodeId: rootNodeId,
        type: "run.updated",
        payload: {
          ...run,
          rootNodeId,
          activeAttemptId: attemptId,
          status: "queued",
          queuePosition: run.ordinal,
          completedAt: null,
        },
      });
    },
  );

  const preparedRunState = (
    command: Extract<
      OrchestrationV2Command,
      {
        readonly type:
          | "prepared-run.release"
          | "prepared-run.progress"
          | "prepared-run.fail"
          | "prepared-run.retry";
      }
    >,
    projection: Pick<
      OrchestrationV2ThreadProjection,
      "runs" | "attempts" | "nodes" | "providerThreads" | "turnItems"
    >,
  ) => {
    const run = projection.runs.find((candidate) => candidate.id === command.runId);
    const attempt = projection.attempts.find((candidate) => candidate.id === run?.activeAttemptId);
    const rootNode = projection.nodes.find((candidate) => candidate.id === run?.rootNodeId);
    const providerThread = projection.providerThreads.find(
      (candidate) => candidate.id === run?.providerThreadId,
    );
    const preparationItem = projection.turnItems.find(
      (
        candidate,
      ): candidate is Extract<OrchestrationV2TurnItem, { readonly type: "command_execution" }> =>
        candidate.runId === command.runId &&
        candidate.type === "command_execution" &&
        candidate.input === WORKSPACE_PREPARATION_INPUT,
    );
    if (
      run?.status !== (command.type === "prepared-run.retry" ? "failed" : "preparing") ||
      attempt === undefined ||
      rootNode === undefined ||
      providerThread === undefined ||
      preparationItem === undefined
    ) {
      return null;
    }
    return { run, attempt, rootNode, providerThread, preparationItem } as const;
  };

  const dispatchPreparedRunProgress = (
    command: Extract<OrchestrationV2Command, { readonly type: "prepared-run.progress" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) =>
    Effect.gen(function* () {
      const projection = yield* loadProjectionForCommand(
        command,
        ["runs", "attempts", "nodes", "providerThreads", "turnItems"],
        { turnItemTypes: ["command_execution"], turnItemRunId: command.runId },
      );
      const state = preparedRunState(command, projection);
      if (state === null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Run ${command.runId} is not awaiting workspace preparation.`,
        });
      }
      const now = yield* DateTime.now;
      yield* emit(
        events,
        command,
      )({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: {
          ...state.preparationItem,
          noticeCode: command.phase === "worktree" ? "worktree" : "setup",
          title: command.phase === "worktree" ? "Preparing worktree" : "Starting setup script",
          updatedAt: now,
        },
      });
    });

  const dispatchPreparedRunRelease = (
    command: Extract<OrchestrationV2Command, { readonly type: "prepared-run.release" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) =>
    Effect.gen(function* () {
      const projection = yield* loadProjectionForCommand(
        command,
        ["runs", "attempts", "nodes", "providerThreads", "turnItems"],
        { turnItemTypes: ["command_execution"], turnItemRunId: command.runId },
      );
      const state = preparedRunState(command, projection);
      if (state === null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Run ${command.runId} is not awaiting workspace preparation.`,
        });
      }
      const now = yield* DateTime.now;
      const resolvedRuntimePolicy = yield* runtimePolicy
        .resolve({ thread: projection.thread, modelSelection: state.run.modelSelection })
        .pipe(mapDispatchError(command));
      const checkpointScope = yield* checkpointService
        .prepareRootRunScope({
          threadId: command.threadId,
          runId: state.run.id,
          rootNodeId: state.rootNode.id,
          providerThreadId: state.providerThread.id,
          cwd: resolvedRuntimePolicy.cwd ?? projection.thread.worktreePath ?? process.cwd(),
          createdAt: now,
        })
        .pipe(mapDispatchError(command));
      const emitEvent = emit(events, command);
      yield* emitEvent({
        type: "checkpoint-scope.created",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: checkpointScope,
      });
      yield* emitEvent({
        type: "node.updated",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: { ...state.rootNode, checkpointScopeId: checkpointScope.id },
      });
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: {
          ...state.preparationItem,
          status: "completed",
          title: "Workspace ready",
          noticeCode: "ready",
          output: "Workspace preparation completed.",
          exitCode: 0,
          completedAt: now,
          updatedAt: now,
        },
      });
      yield* emitEvent({
        type: "run.updated",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: { ...state.run, status: "starting" },
      });
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:provider-turn.start:${state.run.id}`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: { type: "provider-turn.start", runId: state.run.id },
        } satisfies PendingOrchestrationEffectV2,
      ]);
    });

  const dispatchPreparedRunFail = (
    command: Extract<OrchestrationV2Command, { readonly type: "prepared-run.fail" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) =>
    Effect.gen(function* () {
      const projection = yield* loadProjectionForCommand(
        command,
        ["runs", "attempts", "nodes", "providerThreads", "turnItems"],
        { turnItemTypes: ["command_execution"], turnItemRunId: command.runId },
      );
      const state = preparedRunState(command, projection);
      if (state === null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Run ${command.runId} is not awaiting workspace preparation.`,
        });
      }
      const now = yield* DateTime.now;
      const emitEvent = emit(events, command);
      yield* emitEvent({
        type: "run-attempt.updated",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: { ...state.attempt, status: "failed", completedAt: now },
      });
      yield* emitEvent({
        type: "node.updated",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: { ...state.rootNode, status: "failed", completedAt: now },
      });
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: {
          ...state.preparationItem,
          status: "failed",
          title: "Workspace preparation failed",
          noticeCode: "failed",
          output: command.failure.message,
          exitCode: 1,
          completedAt: now,
          updatedAt: now,
        },
      });
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: {
          id: idAllocator.derive.turnItemFromProviderItem({
            driver: state.providerThread.driver,
            nativeItemId: `workspace-preparation-failure:${state.run.id}`,
          }),
          threadId: command.threadId,
          runId: state.run.id,
          nodeId: state.rootNode.id,
          providerThreadId: state.providerThread.id,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: yield* nextTurnItemOrdinal(projection),
          status: "failed",
          title: "Workspace preparation failed",
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "error",
          failure: {
            ...command.failure,
            code: NODEX_FAILURE_CODES.workspacePreparationFailed,
          },
        },
      });
      yield* emitEvent({
        type: "run.updated",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: {
          ...state.run,
          status: "failed",
          workspacePreparationFailure: command.failure.message,
          completedAt: now,
        },
      });
    });

  /**
   * Returns a run whose workspace preparation failed to preparing. The failure
   * item turns cancelled so clients stop offering the retry; ThreadLaunchService
   * runs the recorded preparation again once this commits.
   */
  const dispatchPreparedRunRetry = (
    command: Extract<OrchestrationV2Command, { readonly type: "prepared-run.retry" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) =>
    Effect.gen(function* () {
      const projection = yield* loadProjectionForCommand(
        command,
        ["runs", "attempts", "nodes", "providerThreads", "turnItems"],
        { turnItemTypes: ["command_execution", "error"], turnItemRunId: command.runId },
      );
      const state = preparedRunState(command, projection);
      const failureItem = projection.turnItems.find(
        (candidate): candidate is Extract<OrchestrationV2TurnItem, { readonly type: "error" }> =>
          candidate.type === "error" &&
          candidate.status === "failed" &&
          candidate.failure.code === NODEX_FAILURE_CODES.workspacePreparationFailed,
      );
      if (
        state === null ||
        state.run.workspacePreparation === undefined ||
        failureItem === undefined ||
        projection.thread.archivedAt !== null ||
        projection.thread.deletedAt !== null
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Run ${command.runId} has no failed workspace preparation to retry.`,
        });
      }
      if (projection.runs.some((run) => run.id !== state.run.id && isBlockingRun(run))) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Another run is active on this thread.",
        });
      }
      const now = yield* DateTime.now;
      const emitEvent = emit(events, command);
      const scope = {
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
      };
      yield* emitEvent({
        ...scope,
        type: "turn-item.updated",
        payload: { ...failureItem, status: "cancelled", updatedAt: now },
      });
      yield* emitEvent({
        ...scope,
        type: "turn-item.updated",
        payload: {
          ...withoutPreparationResult(state.preparationItem),
          status: "running",
          title: WORKSPACE_PREPARATION_INPUT,
          noticeCode: "workspace",
          completedAt: null,
          updatedAt: now,
        },
      });
      yield* emitEvent({
        ...scope,
        type: "run-attempt.updated",
        payload: { ...state.attempt, status: "pending", completedAt: null },
      });
      yield* emitEvent({
        ...scope,
        type: "node.updated",
        payload: { ...state.rootNode, status: "pending", completedAt: null },
      });
      yield* emitEvent({
        ...scope,
        type: "run.updated",
        payload: {
          ...withoutPreparationFailure(state.run),
          status: "preparing",
          completedAt: null,
        },
      });
      // Messages held when this preparation failed follow the run again. A hold
      // from a later run (a stop, say) is not this failure's to release.
      const failureOwnsQueue = latestExecutedRun(projection.runs)?.id === state.run.id;
      for (const run of projection.runs) {
        if (!failureOwnsQueue || run.status !== "queued" || run.queueHeld !== true) continue;
        yield* emitEvent({
          type: "run.updated",
          threadId: command.threadId,
          runId: run.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: { ...run, queueHeld: false },
        });
      }
    });

  /**
   * Ends what is still open of a native subagent that no provider process will
   * report on: its record, its own thread's runless root turn, and the
   * subagents it started there, which a provider can record on that thread
   * rather than this one. Records that already ended stand.
   */
  const endNativeSubagentWork = Effect.fnUntraced(function* (input: {
    readonly command: Extract<
      OrchestrationV2ServerCommand,
      {
        readonly type:
          | "run.interrupt"
          | "thread.background-work.settle"
          | "subagent.stop"
          | "subagent.settle";
      }
    >;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly projection: Pick<OrchestrationV2ThreadProjection, "nodes" | "subagents" | "turnItems">;
    readonly subagent: Pick<
      Extract<OrchestrationV2TurnItem, { readonly type: "subagent" }>,
      "subagentId" | "origin" | "childThreadId" | "providerInstanceId"
    >;
    /** Threads whose work this command has already ended. */
    readonly endedThreadIds?: Set<ThreadId>;
    readonly now: DateTime.Utc;
  }) {
    const allocateEventId = () =>
      idAllocator.allocate.event({
        threadId: input.command.threadId,
        commandId: input.command.commandId,
      });
    const endedThreadIds = input.endedThreadIds ?? new Set<ThreadId>();
    const dying = [{ projection: input.projection, subagent: input.subagent }];
    for (const { projection, subagent } of dying) {
      const ended = yield* endOrphanedNativeSubagent({
        projection,
        subagentId: subagent.subagentId,
        status: "interrupted",
        now: input.now,
        emitted: yield* Ref.get(input.events),
        allocateEventId,
      }).pipe(mapDispatchError(input.command));
      yield* Ref.update(input.events, (events) => [...events, ...ended]);
      const childThreadId = subagent.childThreadId;
      if (
        subagent.origin !== "provider_native" ||
        childThreadId === null ||
        endedThreadIds.has(childThreadId)
      ) {
        continue;
      }
      endedThreadIds.add(childThreadId);
      const child = yield* projectionStore
        .getThreadRecords(childThreadId, ["nodes", "subagents", "turnItems"], {
          // Runless items are the subagent's; any run there is the user's own.
          turnItemRunIds: [null],
          turnItemStatuses: ["pending", "running", "waiting"],
        })
        .pipe(
          Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed(null) }),
          mapDispatchError(input.command),
        );
      if (child === null) continue;
      const childEnded = yield* endRunlessRootTurns({
        threadId: childThreadId,
        providerInstanceId: subagent.providerInstanceId,
        projection: child,
        status: "interrupted",
        now: input.now,
        emitted: yield* Ref.get(input.events),
        allocateEventId,
      }).pipe(mapDispatchError(input.command));
      yield* Ref.update(input.events, (events) => [...events, ...childEnded]);
      for (const nested of child.turnItems) {
        if (nested.type === "subagent") dying.push({ projection: child, subagent: nested });
      }
      // Workflow members have records and child roots without subagent turn items.
      for (const nested of child.subagents) {
        if (nested.origin === "provider_native" && nested.runId === null) {
          dying.push({ projection: child, subagent: { ...nested, subagentId: nested.id } });
        }
      }
    }
  });

  /**
   * Ends the background work a settled thread still shows that no provider
   * process will report on: work on the provider thread whose interrupt just
   * returned (`stoppedProviderThreadId`), and work on provider threads with no
   * live session at all. Only the stopped run's work and older runs' is ended
   * (`throughRunOrdinal`); a later run's work is its own. A dead process's
   * roster goes too, as on restart.
   */
  const settleBackgroundWork = (input: {
    readonly command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "run.interrupt" | "thread.background-work.settle" }
    >;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      "runs" | "nodes" | "subagents" | "turnItems" | "providerThreads"
    >;
    readonly stoppedProviderThreadId: OrchestrationV2ProviderThread["id"] | null;
    readonly throughRunOrdinal: number;
    readonly now: DateTime.Utc;
  }) =>
    Effect.gen(function* () {
      const emitEvent = emit(input.events, input.command);
      const runOrdinals = new Map(input.projection.runs.map((run) => [run.id, run.ordinal]));
      const childThreadIds = new Set<ThreadId>();
      const liveness = new Map<string, boolean>();
      const hasLiveSession = (providerThreadId: OrchestrationV2ProviderThread["id"]) =>
        Effect.gen(function* () {
          const known = liveness.get(providerThreadId);
          if (known !== undefined) return known;
          const sessionId = input.projection.providerThreads.find(
            (candidate) => candidate.id === providerThreadId,
          )?.providerSessionId;
          const live =
            sessionId !== null &&
            sessionId !== undefined &&
            Option.isSome(
              yield* providerSessions
                .get(sessionId)
                .pipe(Effect.orElseSucceed(() => Option.none())),
            );
          liveness.set(providerThreadId, live);
          return live;
        });
      for (const item of pendingBackgroundTurnItems({
        turnItems: input.projection.turnItems,
        runs: input.projection.runs,
      })) {
        // An item without a run counts as the stopped run's.
        const itemRunOrdinal = item.runId === null ? undefined : runOrdinals.get(item.runId);
        if (itemRunOrdinal !== undefined && itemRunOrdinal > input.throughRunOrdinal) continue;
        const providerThreadId = item.providerThreadId ?? null;
        if (
          providerThreadId !== null &&
          providerThreadId !== input.stoppedProviderThreadId &&
          (yield* hasLiveSession(providerThreadId))
        ) {
          continue;
        }
        const run = input.projection.runs.find((candidate) => candidate.id === item.runId);
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: input.command.threadId,
          ...(item.runId === null ? {} : { runId: item.runId }),
          ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
          ...(run === undefined ? {} : { providerInstanceId: run.providerInstanceId }),
          occurredAt: input.now,
          payload: {
            ...item,
            ...(item.type !== "subagent" || item.workflow === undefined
              ? {}
              : { workflow: stopUnfinishedWorkflowSummary(item.workflow) }),
            status: "interrupted",
            completedAt: input.now,
            updatedAt: input.now,
          },
        });
        if (item.type !== "subagent") continue;
        // A native subagent died with the process too.
        yield* endNativeSubagentWork({ ...input, subagent: item, endedThreadIds: childThreadIds });
      }
      for (const providerThread of input.projection.providerThreads) {
        // A live process owns its roster and reports clearing it.
        if (
          (providerThread.pendingBackgroundTasks?.length ?? 0) === 0 ||
          (yield* hasLiveSession(providerThread.id))
        ) {
          continue;
        }
        yield* emitEvent({
          type: "provider-thread.updated",
          threadId: input.command.threadId,
          driver: providerThread.driver,
          providerInstanceId: providerThread.providerInstanceId,
          occurredAt: input.now,
          payload: {
            ...providerThread,
            status:
              providerThread.status === "active" &&
              providerThread.lastRunOrdinal !== null &&
              providerThread.lastRunOrdinal <= input.throughRunOrdinal
                ? "idle"
                : providerThread.status,
            pendingBackgroundTasks: [],
            updatedAt: input.now,
          },
        });
      }
    });

  // A successful Stop may have no terminal event to ingest: the session or
  // native turn already died, or its final write failed when storage filled.
  const settleInterruptedRun = (input: {
    readonly command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "run.interrupt" | "thread.background-work.settle" }
    >;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      | "runs"
      | "attempts"
      | "nodes"
      | "subagents"
      | "runtimeRequests"
      | "messages"
      | "turnItems"
      | "providerThreads"
    >;
    readonly providerTurn: OrchestrationV2ProviderTurn;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>;
    readonly now: DateTime.Utc;
  }) =>
    Effect.gen(function* () {
      const attempt = input.projection.attempts.find(
        (candidate) => candidate.id === input.providerTurn.runAttemptId,
      );
      const run = input.projection.runs.find((candidate) => candidate.id === attempt?.runId);
      const rootNode = input.projection.nodes.find((candidate) => candidate.id === run?.rootNodeId);
      if (
        attempt === undefined ||
        run === undefined ||
        rootNode === undefined ||
        run.activeAttemptId !== attempt.id ||
        run.status !== "running" ||
        attempt.status !== "running"
      )
        return;
      const emitEvent = emit(input.events, input.command);
      const base = {
        threadId: input.command.threadId,
        runId: run.id,
        nodeId: rootNode.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: input.now,
      };
      if (input.providerTurn.status === "running") {
        yield* emitEvent({
          ...base,
          type: "provider-turn.updated",
          payload: {
            ...input.providerTurn,
            status: "interrupted",
            completedAt: input.now,
          },
        });
      }
      yield* emitEvent({
        ...base,
        type: "run-attempt.updated",
        payload: {
          ...attempt,
          status: "interrupted",
          completedAt: input.now,
        },
      });
      const providerThread = input.projection.providerThreads.find(
        (candidate) => candidate.id === input.providerTurn.providerThreadId,
      );
      if (providerThread?.status === "active" && providerThread.lastRunOrdinal === run.ordinal) {
        yield* emitEvent({
          ...base,
          type: "provider-thread.updated",
          payload: {
            ...providerThread,
            pendingBackgroundTasks: undefined,
            status: "idle",
            updatedAt: input.now,
          },
        });
      }
      for (const message of input.projection.messages) {
        if (message.runId !== run.id || !message.streaming) continue;
        yield* emitEvent({
          ...base,
          ...(message.nodeId === null ? {} : { nodeId: message.nodeId }),
          type: "message.updated",
          payload: { ...message, streaming: false, updatedAt: input.now },
        });
      }
      const delegatedNodeIds = new Set(
        input.projection.subagents
          .filter((subagent) => subagent.origin === "app_owned")
          .map((subagent) => subagent.id),
      );
      const messageQuestionNodeIds = new Set(
        input.projection.runtimeRequests
          .filter((request) => request.responseCapability.type === "message")
          .map((request) => request.nodeId),
      );
      const cascaded = yield* RunExecutionService.cascadeTerminalizeRunOwnedSubagents({
        run,
        status: "interrupted",
        completedAt: input.now,
        allocateEventId: () =>
          idAllocator.allocate.event({
            threadId: input.command.threadId,
            commandId: input.command.commandId,
          }),
        open: {
          subagents: new Map(
            input.projection.subagents
              .filter((task) => task.runId === run.id && task.origin !== "app_owned")
              .map((task) => [task.id, task]),
          ),
          nodes: new Map(
            input.projection.nodes
              .filter(
                (node) =>
                  node.runId === run.id &&
                  !delegatedNodeIds.has(node.id) &&
                  !messageQuestionNodeIds.has(node.id),
              )
              .map((node) => [node.id, node]),
          ),
          turnItems: new Map(),
          childTurnItems: new Map(
            input.projection.turnItems
              .filter(
                (item) =>
                  item.runId === run.id &&
                  (item.type === "assistant_message" || item.type === "reasoning"),
              )
              .map((item) => [item.id, item]),
          ),
          linkedChildThreadIds: new Set([run.threadId]),
        },
      }).pipe(mapDispatchError(input.command));
      yield* Ref.update(input.events, (events) => [...events, ...cascaded]);
      for (const request of input.projection.runtimeRequests) {
        if (
          request.status !== "pending" ||
          request.responseCapability.type === "message" ||
          !input.projection.nodes.some(
            (node) => node.id === request.nodeId && node.runId === run.id,
          )
        )
          continue;
        yield* emitEvent({
          ...base,
          nodeId: request.nodeId,
          type: "runtime-request.updated",
          payload: {
            ...request,
            status: "cancelled",
            resolvedAt: input.now,
            responseCapability: { type: "not_resumable", reason: "The run was interrupted." },
          },
        });
      }
      if (providerThread !== undefined) {
        yield* emitEvent({
          ...base,
          type: "turn-item.updated",
          payload: RunExecutionService.makeInterruptResultTurnItem({
            idAllocator,
            run,
            rootNode,
            providerThread,
            completedAt: input.now,
          }),
        });
      }
      if (run.recovery !== undefined)
        yield* settleRecoveryRows(input.command, run, input.events, "cancelled");
      const { delegatedCompletion: _delegatedCompletion, ...runWithoutDelegatedCompletion } =
        withoutRunRecovery(run);
      yield* emitEvent({
        ...base,
        type: "run.updated",
        payload: {
          ...runWithoutDelegatedCompletion,
          status: "interrupted",
          completedAt: input.now,
        },
      });
      const scopeId = rootNode.checkpointScopeId;
      if (scopeId !== null) {
        yield* Ref.update(input.effects, (effects) => [
          ...effects,
          {
            id: `effect:checkpoint.capture:${run.id}`,
            commandId: CommandId.make(`command:effect:checkpoint.capture:${run.id}`),
            threadId: input.command.threadId,
            request: {
              type: "checkpoint.capture",
              runId: run.id,
              scopeId,
            },
          } satisfies PendingOrchestrationEffectV2,
        ]);
      }
    });

  /**
   * Whether Stop reached a run, as its interrupt request records. Its agent can call tools
   * until the provider stops it, and a slow call can land after that, but nothing it starts
   * may outlive the Stop. A restart continuation of that run must not start either.
   */
  const stopReached = (threadId: ThreadId, runId: RunId) =>
    projectionStore
      .getThreadRecords(threadId, ["turnItems"], {
        turnItemTypes: ["run_interrupt_request"],
        turnItemRunIds: [runId],
      })
      .pipe(Effect.map(({ turnItems }) => turnItems.length > 0));
  const stopReachedRun = (
    command: OrchestrationV2ServerCommand,
    threadId: ThreadId,
    runId: RunId,
  ) => stopReached(threadId, runId).pipe(mapDispatchError(command));

  /**
   * The running provider Turn a notice may enter now, at its next boundary. Notices never
   * interrupt or restart work: Pause, a Stop that reached the Run, a native maintenance
   * command, or an Agent that cannot take boundary input keeps them out of the Turn, and they
   * wait in the queue instead. A held queue does not: the reply running past it is one its
   * person started after holding it, and work that reply starts reports into it. A workspace move rejects the commands that
   * would deliver them, so it needs no check here.
   */
  const noticeEntryTurn = Effect.fnUntraced(function* (
    threadId: ThreadId,
    projection: Pick<
      OrchestrationV2ThreadProjection,
      "runs" | "messages" | "providerThreads" | "providerTurns"
    >,
  ) {
    if (yield* projectionStore.isExecutionPaused(threadId)) return undefined;
    const run = projection.runs.find((candidate) => candidate.status === "running");
    if (run === undefined) return undefined;
    const providerThread = projection.providerThreads.find(
      (row) => row.id === run.providerThreadId,
    );
    const providerTurn = projection.providerTurns.find(
      (turn) => turn.runAttemptId === run.activeAttemptId && turn.status === "running",
    );
    const opening = projection.messages.find((message) => message.id === run.userMessageId);
    if (
      providerTurn === undefined ||
      providerThread?.providerSessionId == null ||
      (opening !== undefined && isNativeMaintenanceCommand(opening))
    )
      return undefined;
    const session = yield* providerSessions
      .get(providerThread.providerSessionId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (
      Option.isNone(session) ||
      !canDeliverNoticeMidTurn(session.value.providerSession.capabilities.turns) ||
      (yield* stopReached(threadId, run.id))
    )
      return undefined;
    return { run, providerTurn };
  });

  /** Records Stop for a run without replacing a marker already written by its interrupt. */
  const markStoppedRun = Effect.fnUntraced(function* (input: {
    readonly command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "run.interrupt" | "thread.stop" }
    >;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly thread: OrchestrationV2AppThread;
    readonly run: OrchestrationV2Run;
    readonly now: DateTime.Utc;
  }) {
    const { command, events, thread, run, now } = input;
    if (run.rootNodeId === null || run.providerThreadId === null) return;
    const pendingItems = (yield* Ref.get(events)).flatMap((event) =>
      event.type === "turn-item.updated" ? [event.payload] : [],
    );
    if (
      pendingItems.some((item) => item.runId === run.id && item.type === "run_interrupt_request") ||
      (yield* stopReachedRun(command, thread.id, run.id))
    ) {
      return;
    }
    yield* emit(
      events,
      command,
    )({
      type: "turn-item.updated",
      threadId: thread.id,
      runId: run.id,
      nodeId: run.rootNodeId,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: {
        id: idAllocator.derive.runSignalTurnItem({ runId: run.id, signal: "interrupt-request" }),
        threadId: thread.id,
        runId: run.id,
        nodeId: run.rootNodeId,
        providerThreadId: run.providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: yield* nextTurnItemOrdinal({ thread, turnItems: pendingItems }),
        status: "completed",
        title: "Interrupt requested",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "run_interrupt_request",
        message: command.reason ?? "Interrupt requested",
      },
    });
  });

  /**
   * What Stop holds besides the run it interrupts: queued runs wait for the user, the
   * thread's pull request watches end, and every wake its delegated tasks still owe is
   * dropped, since Stop stops those tasks too. Nothing automatic starts the thread again.
   * `cohortRunIds` are dropped even when they owe nothing, like a plain interrupt's.
   */
  const holdStoppedThread = (input: {
    readonly command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "run.interrupt" | "thread.stop" }
    >;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs" | "subagents">;
    readonly cohortRunIds: ReadonlyArray<RunId>;
    readonly now: DateTime.Utc;
  }) =>
    Effect.gen(function* () {
      const emitEvent = emit(input.events, input.command);
      const { thread, runs, subagents } = input.projection;
      const waitingSteers = runs.filter(
        (run) => run.status === "queued" && run.steerTargetRunId !== undefined,
      );
      if (waitingSteers.length > 0) {
        const execution = yield* projectionStore
          .getThreadRecords(thread.id, ["nodes", "attempts"], {
            runIds: waitingSteers.map((run) => run.id),
          })
          .pipe(mapDispatchError(input.command));
        for (const steer of waitingSteers)
          yield* cancelQueuedRun(input.command, input.events, steer, execution);
      }
      for (const run of runs) {
        // A resumed queue can have a lower ordinal than a pending continuation source.
        // Stop must reach those sources even when interrupting the resumed run succeeds.
        if (
          run.status === "cancelled" &&
          (yield* awaitsRestartContinuation(run).pipe(mapDispatchError(input.command)))
        ) {
          yield* markStoppedRun({ ...input, thread, run });
        }
        if (run.status !== "queued" || run.queueHeld === true || run.steerTargetRunId !== undefined)
          continue;
        yield* emitEvent({
          type: "run.updated",
          threadId: thread.id,
          runId: run.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: input.now,
          payload: { ...run, queueHeld: true },
        });
      }
      const pullRequests = thread.pullRequests ?? [];
      if (pullRequests.some((link) => link.watch !== undefined)) {
        yield* emitEvent({
          type: "thread.pull-request-synced",
          threadId: thread.id,
          providerInstanceId: thread.providerInstanceId,
          occurredAt: input.now,
          payload: {
            ...thread,
            pullRequests: pullRequests.map((link) => withPullRequestWatch(link, undefined)),
          },
        });
      }
      const cohortRunIds = new Set(input.cohortRunIds);
      for (const run of runs) {
        if (run.delegatedCompletion?.delivery != null) cohortRunIds.add(run.id);
      }
      for (const task of subagents) {
        const delivery = task.completionDelivery?.state;
        if (
          task.origin === "app_owned" &&
          task.runId !== null &&
          delivery !== "acknowledged" &&
          delivery !== "delivered" &&
          delivery !== "disposed"
        ) {
          cohortRunIds.add(task.runId);
        }
      }
      // Each disposal reads the events the ones before it wrote.
      for (const parentRunId of cohortRunIds) {
        yield* disposeDelegatedCompletionCohort({
          command: input.command,
          events: input.events,
          projection: yield* getProjectionWithPendingEvents(thread.id, input.events),
          parentRunId,
          disposition: "stopped",
          now: input.now,
        });
      }
      const stoppedThrough = runs.reduce(
        (through, run) => (run.status === "queued" ? through : Math.max(through, run.ordinal)),
        thread.executionStoppedThroughOrdinal ?? 0,
      );
      if (stoppedThrough <= (thread.executionStoppedThroughOrdinal ?? 0)) return;
      yield* emitEvent({
        type: "thread.metadata-updated",
        threadId: thread.id,
        occurredAt: input.now,
        payload: {
          ...thread,
          pullRequests: pullRequests.map((link) => withPullRequestWatch(link, undefined)),
          executionStoppedThroughOrdinal: stoppedThrough,
        },
      });
    });

  const dispatchBackgroundWorkSettle = (
    command: Extract<
      OrchestrationV2InternalCommand,
      { readonly type: "thread.background-work.settle" }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) =>
    Effect.gen(function* () {
      const [projection, stopped] = yield* Effect.all([
        projectionStore.getThreadRecords(
          command.threadId,
          [
            "runs",
            "attempts",
            "nodes",
            "subagents",
            "runtimeRequests",
            "turnItems",
            "providerThreads",
          ],
          {
            turnItemTypes: [
              "command_execution",
              "dynamic_tool",
              "subagent",
              "assistant_message",
              "reasoning",
            ],
            turnItemStatuses: ["pending", "running", "waiting"],
          },
        ),
        projectionStore.getProviderControlContext(command.threadId, {
          providerThreadId: command.providerThreadId,
          providerTurnId: command.providerTurnId,
        }),
      ]).pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
        ),
      );
      const stoppedRunId = projection.attempts.find(
        (attempt) => attempt.id === stopped.providerTurn?.runAttemptId,
      )?.runId;
      const stoppedRun = projection.runs.find((run) => run.id === stoppedRunId);
      if (
        stoppedRun === undefined ||
        (["preparing", "starting", "running"].includes(stoppedRun.status) &&
          stoppedRun.activeAttemptId !== stopped.providerTurn?.runAttemptId)
      )
        return;
      const now = yield* DateTime.now;
      if (stopped.providerTurn !== undefined && stoppedRun.status === "running") {
        const output = yield* projectionStore
          .getThreadRecords(command.threadId, ["messages"], {
            messageRunIds: [stoppedRun.id],
            messageRoles: ["assistant"],
          })
          .pipe(mapDispatchError(command));
        yield* settleInterruptedRun({
          command,
          projection: { ...projection, messages: output.messages },
          providerTurn: stopped.providerTurn,
          events,
          effects,
          now,
        });
      }
      // A new turn may have started since Stop; its work is not this Stop's.
      if (
        projection.runs.some(
          (run) =>
            run.id !== stoppedRun.id &&
            (run.status === "preparing" || run.status === "starting" || run.status === "running"),
        )
      ) {
        return;
      }
      yield* settleBackgroundWork({
        command,
        events,
        projection,
        stoppedProviderThreadId: command.providerThreadId,
        throughRunOrdinal: stoppedRun.ordinal,
        now,
      });
    });

  /** Takes a task that no longer runs off its provider thread's list of background work. */
  const removeFromRoster = Effect.fnUntraced(function* (input: {
    readonly command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "background-task.settle" | "subagent.stop" | "subagent.settle" }
    >;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly taskId: string;
    readonly now: DateTime.Utc;
  }) {
    const roster = input.providerThread.pendingBackgroundTasks;
    if (!roster?.some((task) => task.taskId === input.taskId)) return;
    yield* emit(
      input.events,
      input.command,
    )<Extract<OrchestrationV2DomainEvent, { type: "provider-thread.updated" }>>({
      type: "provider-thread.updated",
      backgroundTasksOnly: true,
      threadId: input.command.threadId,
      occurredAt: input.now,
      payload: {
        ...input.providerThread,
        pendingBackgroundTasks: roster.filter((task) => task.taskId !== input.taskId),
        updatedAt: input.now,
      },
    });
  });

  /** Ends whatever the thread still shows running of a subagent that nothing runs any more. */
  const settleNativeSubagent = Effect.fn("Orchestrator.settleNativeSubagent")(function* (
    command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "subagent.stop" | "subagent.settle" }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const projection = yield* projectionStore
      .getThreadRecords(command.threadId, ["nodes", "subagents", "turnItems", "providerThreads"], {
        nodeIds: [command.subagentId],
        turnItemTypes: ["subagent"],
      })
      .pipe(mapDispatchError(command));
    const subagent = projection.subagents.find((candidate) => candidate.id === command.subagentId);
    if (subagent === undefined) return;
    const now = yield* DateTime.now;
    yield* endNativeSubagentWork({
      command,
      events,
      projection,
      subagent: { ...subagent, subagentId: subagent.id },
      now,
    });
    const taskId = subagent.nativeTaskRef?.nativeId;
    if (taskId == null) return;
    for (const providerThread of projection.providerThreads)
      if (providerThread.appThreadId === command.threadId)
        yield* removeFromRoster({ command, events, providerThread, taskId, now });
  });

  const dispatchBackgroundTaskSettle = Effect.fn("Orchestrator.dispatchBackgroundTaskSettle")(
    function* (
      command: Extract<OrchestrationV2ServerCommand, { readonly type: "background-task.settle" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    ) {
      const projection = yield* projectionStore
        .getThreadRecords(command.threadId, ["providerThreads", "turnItems"], {
          turnItemIds: command.turnItemIds,
        })
        .pipe(mapDispatchError(command));
      const { nodes } = yield* projectionStore
        .getThreadRecords(command.threadId, ["nodes"], {
          nodeIds: projection.turnItems.flatMap((item) =>
            item.nodeId === null ? [] : [item.nodeId],
          ),
        })
        .pipe(mapDispatchError(command));
      const providerThread = projection.providerThreads.find(
        (thread) => thread.id === command.providerThreadId,
      );
      if (providerThread === undefined) return;
      if (providerThread.appThreadId !== command.threadId)
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Background task provider thread does not belong to this thread.",
        });
      if (
        command.providerSessionId !== undefined &&
        providerThread.providerSessionId !== command.providerSessionId
      )
        return;
      const now = yield* DateTime.now;
      yield* removeFromRoster({ command, events, providerThread, taskId: command.taskId, now });
      for (const item of projection.turnItems) {
        if (
          item.providerThreadId !== command.providerThreadId ||
          !isOrchestrationV2WorkActive(item.status)
        )
          continue;
        yield* emit(
          events,
          command,
        )({
          type: "turn-item.updated",
          threadId: command.threadId,
          occurredAt: now,
          payload: { ...item, status: "interrupted", completedAt: now, updatedAt: now },
        });
        const node = nodes.find((candidate) => candidate.id === item.nodeId);
        if (node !== undefined && isOrchestrationV2WorkActive(node.status))
          yield* emit(
            events,
            command,
          )({
            type: "node.updated",
            threadId: command.threadId,
            occurredAt: now,
            payload: { ...node, status: "interrupted", completedAt: now },
          });
      }
    },
  );

  const dispatchBackgroundStop = Effect.fn("Orchestrator.dispatchBackgroundStop")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "background.stop" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) {
    const projection = yield* loadProjectionForCommand(command, ["providerThreads"]);
    const requested = new Set(command.taskIds);
    const tasks = liveBackgroundWork(projection).filter(
      (task) => task.stoppable !== false && requested.has(task.taskId),
    );
    const { turnItems } = yield* loadProjectionForCommand(command, ["turnItems"], {
      turnItemIds: tasks.flatMap((task) =>
        task.turnItemId === undefined ? [] : [task.turnItemId],
      ),
    });
    // The exact item also supplies the Run shown in Session activity, including after it ends.
    const itemsById = new Map(turnItems.map((item) => [item.id, item]));
    const itemOf = (task: (typeof tasks)[number]) =>
      task.turnItemId === undefined ? undefined : itemsById.get(task.turnItemId);
    if (
      command.runId !== undefined &&
      turnItems.some((item) => item.runId !== null && item.runId !== command.runId)
    )
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Background work can be stopped only with the Run that started it.",
      });
    const stopping: Array<string> = [];
    const now = yield* DateTime.now;
    for (const task of tasks) {
      const item = itemOf(task);
      if (item?.type === "subagent" && item.origin === "app_owned") continue;
      const owner = projection.providerThreads.find(
        (thread) =>
          thread.appThreadId === command.threadId &&
          thread.pendingBackgroundTasks?.some((entry) => entry.taskId === task.taskId),
      );
      if (owner === undefined) continue;
      const turnItemIds = item?.providerThreadId === owner.id ? [item.id] : [];
      stopping.push(task.taskId);
      yield* Ref.update(effects, (current) => [
        ...current,
        {
          id: `effect:${command.commandId}:background.stop:${task.taskId}`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: {
            type: "provider-task.stop",
            providerThreadId: owner.id,
            providerSessionId: owner.providerSessionId,
            taskId: task.taskId,
            kind: task.kind,
            turnItemIds,
          },
        } satisfies PendingOrchestrationEffectV2,
      ]);
    }
    if (stopping.length > 0)
      yield* emit(
        events,
        command,
      )({
        type: "background-work.stop-requested",
        threadId: command.threadId,
        occurredAt: now,
        payload: { stopping },
      });
  });

  const dispatchSubagentStop = (
    command: Extract<OrchestrationV2Command, { readonly type: "subagent.stop" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) =>
    Effect.gen(function* () {
      const projection = yield* loadProjectionForCommand(command, [
        "runs",
        "subagents",
        "providerThreads",
        "providerTurns",
      ]);
      const run = projection.runs.find((candidate) => candidate.id === command.runId);
      const subagent = projection.subagents.find(
        (candidate) => candidate.id === command.subagentId,
      );
      if (
        subagent === undefined ||
        subagent.runId !== command.runId ||
        subagent.origin !== "provider_native" ||
        !canStopSubagent(subagent) ||
        subagent.nativeTaskRef?.strength !== "strong" ||
        subagent.nativeTaskRef.nativeId === null
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "The requested native subagent cannot be stopped on this run.",
        });
      }
      if (!isOrchestrationV2WorkActive(subagent.status)) return;
      const providerThread = projection.providerThreads.find(
        (candidate) => candidate.id === run?.providerThreadId,
      );
      const providerTurn = projection.providerTurns.findLast(
        (candidate) => candidate.providerThreadId === providerThread?.id,
      );
      // Without a session, nothing will take the Stop or report how the subagent ended.
      if (providerThread?.providerSessionId === null) {
        yield* settleNativeSubagent(command, events);
        return;
      }
      if (
        providerThread === undefined ||
        providerTurn === undefined ||
        providerThread.driver !== subagent.driver ||
        providerThread.providerInstanceId !== subagent.providerInstanceId
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "The requested native subagent has no owning provider session.",
        });
      }
      const providerSessionId = providerThread.providerSessionId;
      const nativeTaskId = subagent.nativeTaskRef.nativeId;
      const now = yield* DateTime.now;
      // Record the request with its effect; the provider notification supplies the outcome.
      yield* emit(
        events,
        command,
      )({
        type: "subagent.updated",
        threadId: command.threadId,
        runId: command.runId,
        nodeId: subagent.id,
        providerInstanceId: subagent.providerInstanceId,
        occurredAt: now,
        payload: { ...subagent, updatedAt: now },
      });
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:subagent.stop:${subagent.id}`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: {
            type: "provider-turn.interrupt",
            providerSessionId,
            providerThreadId: providerThread.id,
            providerTurnId: providerTurn.id,
            subagent: { id: subagent.id, nativeTaskId },
          },
        } satisfies PendingOrchestrationEffectV2,
      ]);
      return;
    });

  const dispatchRetiredRunInterrupt = (
    command: Extract<OrchestrationV2Command, { readonly type: "run.interrupt" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) =>
    Effect.gen(function* () {
      const proof = command.sourceRetirement!;
      const state = yield* projectionStore
        .getExecutionRetirementContext(command.threadId, command.runId)
        .pipe(mapDispatchError(command));
      const held = yield* readExecutionHandoff(projectionStore, command.threadId).pipe(
        mapDispatchError(command),
      );
      const reject = (cause: string) =>
        new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause,
        });
      if (
        held?.operationId !== proof.operationId ||
        !state.isRetirementTarget ||
        state.hasProviderBinding ||
        (yield* projectionStore
          .getExecutionDetachBarrier(state.thread.lineage.rootThreadId)
          .pipe(mapDispatchError(command))) !== null
      )
        return yield* reject(
          "Execution retirement has not been confirmed for this workspace transaction.",
        );
      if (state.run === undefined) return yield* reject("The exact retired Run no longer exists.");
      const sourceSessionId =
        state.providerThread?.nativeThreadRef === null
          ? null
          : (state.providerThread?.providerSessionId ?? null);
      if (proof.effectId === null && sourceSessionId !== null)
        return yield* reject("The original native source requires its retirement receipt.");
      if (proof.effectId !== null) {
        const receipt = yield* effectOutbox.get(proof.effectId).pipe(mapDispatchError(command));
        if (
          Option.isNone(receipt) ||
          receipt.value.threadId !== command.threadId ||
          receipt.value.status !== "succeeded" ||
          receipt.value.request.type !== "provider-session.detach" ||
          receipt.value.request.revokeMcpCredential !== true ||
          (sourceSessionId !== null && receipt.value.request.providerSessionId !== sourceSessionId)
        )
          return yield* reject("The exact native retirement receipt is not complete.");
      }
      const run = state.run;
      const now = yield* DateTime.now;
      const emitEvent = emit(events, command);
      yield* emitEvent({
        type: "run.execution-retired",
        threadId: command.threadId,
        runId: run.id,
        ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: {
          runId: run.id,
          attemptId: run.activeAttemptId,
          rootNodeId: run.rootNodeId,
          providerThreadId: run.providerThreadId,
          cohortParentRunId: state.cohortParentRunId,
          deliveryRunId: state.deliveryRunId,
          operationId: proof.operationId,
          retirementEffectId: proof.effectId,
        },
      });
      if (["preparing", "starting", "running", "waiting"].includes(run.status)) {
        const base = {
          threadId: command.threadId,
          runId: run.id,
          ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
        };
        if (state.attempt !== undefined)
          yield* emitEvent({
            ...base,
            type: "run-attempt.updated",
            payload: { ...state.attempt, status: "interrupted", completedAt: now },
          });
        if (state.rootNode !== undefined) {
          yield* emitEvent({
            ...base,
            type: "node.updated",
            payload: { ...state.rootNode, status: "interrupted", completedAt: now },
          });
          const ordinal = yield* nextTurnItemOrdinal({ thread: state.thread });
          yield* emitEvent({
            ...base,
            type: "turn-item.updated",
            payload: {
              id: idAllocator.derive.runSignalTurnItem({
                runId: run.id,
                signal: "interrupt-request",
              }),
              threadId: command.threadId,
              runId: run.id,
              nodeId: state.rootNode.id,
              providerThreadId: run.providerThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal,
              status: "completed",
              title: "Interrupt requested",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "run_interrupt_request",
              message: "Execution workspace moving",
            },
          });
          if (state.providerThread !== undefined)
            yield* emitEvent({
              ...base,
              type: "turn-item.updated",
              payload: {
                ...RunExecutionService.makeInterruptResultTurnItem({
                  idAllocator,
                  run,
                  rootNode: state.rootNode,
                  providerThread: state.providerThread,
                  completedAt: now,
                }),
                ordinal: ordinal + 1,
              },
            });
        }
        yield* emitEvent({
          ...base,
          type: "run.updated",
          payload: {
            ...run,
            status: "interrupted",
            completedAt: now,
            delegatedCompletion: {
              disposition:
                run.delegatedCompletion?.disposition === "disposed" ? "disposed" : "stopped",
              nextGeneration: run.delegatedCompletion?.nextGeneration ?? 1,
              delivery: null,
            },
          },
        });
      }
      return {
        effectTypes: [
          "provider-turn.start",
          "provider-turn.restart",
          "provider-turn.steer",
          "provider-turn.interrupt",
          "runtime-request.respond",
          "provider-runtime.continue",
        ] as const,
        reason: `The execution source for Run ${run.id} was retired.`,
      };
    });

  const cancelPendingRequests = Effect.fn("orchestrationV2.cancelPendingRequests")(function* (
    command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "run.interrupt" | "thread.stop" }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    runId?: RunId,
  ) {
    const retiring = command.type === "thread.stop" && command.retire === true;
    const records = yield* projectionStore
      .getThreadRecords(command.threadId, ["runtimeRequests", "nodes", "turnItems"], {
        turnItemTypes: retiring ? ["approval_request", "user_input_request"] : ["approval_request"],
        turnItemStatuses: ["pending", "running", "waiting"],
      })
      .pipe(mapDispatchError(command));
    const planned = yield* Ref.get(events);
    const now = yield* DateTime.now;
    const emitEvent = emit(events, command);
    const releaseSessions = new Set<ProviderSessionId>();
    for (const request of records.runtimeRequests) {
      if (request.status !== "pending") continue;
      if (
        !Schema.is(ProviderRequestKind)(request.kind) &&
        !(retiring && request.kind === "user_input")
      )
        continue;
      if (
        planned.some(
          (event) =>
            event.type === "runtime-request.updated" &&
            event.payload.id === request.id &&
            event.payload.status !== "pending",
        )
      )
        continue;
      const node = records.nodes.find((node) => node.id === request.nodeId);
      if (runId !== undefined && node?.runId != null && node.runId !== runId) continue;
      yield* emitEvent({
        type: "runtime-request.updated",
        threadId: command.threadId,
        nodeId: request.nodeId,
        occurredAt: now,
        payload: {
          ...request,
          status: "cancelled",
          resolvedAt: now,
          responseCapability: { type: "not_resumable", reason: "The work was stopped." },
        },
      });
      if (node !== undefined)
        yield* emitEvent({
          type: "node.updated",
          threadId: command.threadId,
          nodeId: node.id,
          occurredAt: now,
          payload: { ...node, status: "cancelled", completedAt: now },
        });
      for (const item of records.turnItems) {
        if (
          (item.type !== "approval_request" && item.type !== "user_input_request") ||
          item.requestId !== request.id
        )
          continue;
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          nodeId: request.nodeId,
          occurredAt: now,
          payload: {
            ...item,
            status: "cancelled",
            completedAt: now,
            updatedAt: now,
          },
        });
      }
      // Session-origin callbacks have no native Turn to interrupt.
      if (
        request.providerTurnId === null &&
        node?.runId == null &&
        request.responseCapability.type === "live"
      )
        releaseSessions.add(request.responseCapability.providerSessionId);
    }
    for (const providerSessionId of releaseSessions)
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:stop-approval-session:${providerSessionId}`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: {
            type: "provider-session.detach",
            providerSessionId,
            detail: "Stopped a pending approval without a native Turn.",
          },
        } satisfies PendingOrchestrationEffectV2,
      ]);
  });

  const dispatchRunInterrupt = (
    command: Extract<OrchestrationV2Command, { readonly type: "run.interrupt" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) =>
    Effect.gen(function* () {
      if (command.sourceRetirement !== undefined)
        return yield* dispatchRetiredRunInterrupt(command, events);
      const projection = yield* loadProjectionForCommand(
        command,
        [
          "runs",
          "nodes",
          "providerThreads",
          "providerTurns",
          "messages",
          "attempts",
          "turnItems",
          "subagents",
          "runtimeRequests",
        ],
        // Thread-wide, like the Waiting strip: a settled thread's background
        // work can belong to an earlier run than the one Stop targets.
        {
          turnItemTypes: [
            "command_execution",
            "dynamic_tool",
            "subagent",
            "assistant_message",
            "reasoning",
          ],
          turnItemStatuses: ["pending", "running", "waiting"],
        },
      );
      const run = projection.runs.find((candidate) => candidate.id === command.runId);
      if (run && command.foregroundOnly && !isForegroundRunStatus(run.status)) return undefined;
      const rootNode =
        run?.rootNodeId === null
          ? undefined
          : projection.nodes.find((candidate) => candidate.id === run?.rootNodeId);
      const providerThread =
        run?.providerThreadId === null
          ? undefined
          : projection.providerThreads.find((candidate) => candidate.id === run?.providerThreadId);
      const hasBackgroundWork =
        run?.id === projection.runs.findLast((candidate) => candidate.status !== "queued")?.id &&
        derivePendingBackgroundWork({
          latestRun: run,
          providerThreads: projection.providerThreads,
          turnItems: projection.turnItems,
          activeProviderThreadId: projection.thread.activeProviderThreadId,
          runs: projection.runs,
        }).length > 0;
      // The provider may have finished while the Stop command waited for this thread's lock.
      if (run && !isBlockingRun(run) && run.status !== "queued" && !hasBackgroundWork)
        return undefined;
      // A failed start has no provider turn. Background work still belongs
      // to the provider thread, so Stop reaches its latest accepted turn.
      const waitingRecovery =
        run?.recovery !== undefined &&
        projection.attempts.some(
          (attempt) => attempt.id === run.activeAttemptId && attempt.status === "failed",
        );
      const providerTurn = waitingRecovery
        ? undefined
        : (projection.providerTurns.findLast(
            (candidate) =>
              candidate.runAttemptId === run?.activeAttemptId &&
              (run?.status === "running" || candidate.status === "running" || hasBackgroundWork),
          ) ??
          (hasBackgroundWork
            ? projection.providerTurns.findLast(
                (candidate) => candidate.providerThreadId === run?.providerThreadId,
              )
            : undefined));
      if (run === undefined || rootNode === undefined || providerThread === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Run ${command.runId} is not interruptible.`,
        });
      }
      const now = yield* DateTime.now;
      const completionMessage = projection.messages.find(
        (candidate) => candidate.id === run.userMessageId,
      );
      const completionCohortRunId = completionMessage?.delegatedCompletion?.parentRunId ?? run.id;
      // Stop holds the rest of the thread too. A plain interrupt only drops the wakes owed by
      // this run's delegated tasks, or on a wake run, by the cohort that woke it.
      const stopRemainingWork = () =>
        command.holdQueue === true
          ? Effect.gen(function* () {
              const cancelledSteerIds = new Set(
                projection.runs.flatMap((queued) =>
                  queued.status === "queued" && queued.steerTargetRunId !== undefined
                    ? [queued.id]
                    : [],
                ),
              );
              const steerItems = yield* projectionStore
                .getThreadRecords(command.threadId, ["turnItems"], {
                  runIds: [run.id],
                  turnItemTypes: ["user_message"],
                })
                .pipe(mapDispatchError(command));
              const steerMessageIds = steerItems.turnItems.flatMap((item) =>
                item.type === "user_message" && item.delivery === "pending" ? [item.messageId] : [],
              );
              const { messages: steerMessages } = yield* projectionStore
                .getThreadRecords(command.threadId, ["messages"], { messageIds: steerMessageIds })
                .pipe(mapDispatchError(command));
              const dispatchedSteerIds = new Set(
                steerMessages
                  .filter((message) => message.steerDispatchStarted)
                  .map((message) => message.id),
              );
              const emitStop = emit(events, command);
              for (const item of steerItems.turnItems) {
                if (
                  item.type !== "user_message" ||
                  item.delivery !== "pending" ||
                  dispatchedSteerIds.has(item.messageId) ||
                  (item.inputIntent !== "steer" && item.inputIntent !== "promoted_queued_to_steer")
                )
                  continue;
                yield* emitStop({
                  type: "message.delivery.updated",
                  threadId: command.threadId,
                  runId: run.id,
                  occurredAt: now,
                  payload: { messageId: item.messageId, delivery: "not_sent" },
                });
              }
              for (const queued of projection.runs) {
                if (cancelledSteerIds.has(queued.id))
                  yield* cancelQueuedRun(command, events, queued, projection);
              }
              yield* holdStoppedThread({
                command,
                events,
                projection: {
                  ...projection,
                  runs: projection.runs.filter((queued) => !cancelledSteerIds.has(queued.id)),
                },
                cohortRunIds: [completionCohortRunId],
                now,
              });
            })
          : Effect.gen(function* () {
              yield* disposeDelegatedCompletionCohort({
                command,
                events,
                projection: yield* getProjectionWithPendingEvents(command.threadId, events),
                parentRunId: completionCohortRunId,
                disposition: "stopped",
                now,
              });
            });

      const emitEvent = emit(events, command);
      const interruptRequestItem: OrchestrationV2TurnItem = {
        id: idAllocator.derive.runSignalTurnItem({
          runId: run.id,
          signal: "interrupt-request",
        }),
        threadId: command.threadId,
        runId: run.id,
        nodeId: rootNode.id,
        providerThreadId: providerThread.id,
        providerTurnId: providerTurn?.id ?? null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: yield* nextTurnItemOrdinal(projection),
        status: "completed",
        title: "Interrupt requested",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "run_interrupt_request",
        message: command.reason ?? "Interrupt requested",
      };

      // Background work can outlive a provider switch, such as a Codex dev
      // server left running when the thread moved to Claude. Stop also reaches
      // each other live provider thread that owns pending work; that
      // interrupt's settle follow-up ends what its provider leaves behind.
      // Work on a dead session is settled with this run's below.
      const otherProviderInterrupts: Array<PendingOrchestrationEffectV2> = [];
      if (hasBackgroundWork || command.holdQueue === true) {
        const runOrdinals = new Map(
          projection.runs.map((candidate) => [candidate.id, candidate.ordinal]),
        );
        const runOrdinalOf = (item: (typeof projection.turnItems)[number]) =>
          item.runId === null ? -1 : (runOrdinals.get(item.runId) ?? -1);
        // Each provider thread is interrupted at its latest pending work: that
        // turn's run bounds the settle follow-up, which must cover all of the
        // thread's work. The target comes from the item's provider turn, since
        // a native subagent item names its own provider thread but its
        // parent's turn; interrupting the parent's turn reaches the subagent.
        const latestTurnByProviderThread = new Map<
          OrchestrationV2ProviderThread["id"],
          { readonly turn: (typeof projection.providerTurns)[number]; readonly runOrdinal: number }
        >();
        for (const item of pendingBackgroundTurnItems({
          turnItems: projection.turnItems,
          runs: projection.runs,
        })) {
          const turn = projection.providerTurns.find(
            (candidate) => candidate.id === item.providerTurnId,
          );
          if (turn === undefined || turn.providerThreadId === providerThread.id) continue;
          const runOrdinal = runOrdinalOf(item);
          const latest = latestTurnByProviderThread.get(turn.providerThreadId);
          if (latest === undefined || runOrdinal > latest.runOrdinal) {
            latestTurnByProviderThread.set(turn.providerThreadId, { turn, runOrdinal });
          }
        }
        for (const { turn } of latestTurnByProviderThread.values()) {
          const owner = projection.providerThreads.find(
            (candidate) => candidate.id === turn.providerThreadId,
          );
          if (owner === undefined || owner.providerSessionId === null) continue;
          const ownerSession = yield* providerSessions
            .get(owner.providerSessionId)
            .pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isNone(ownerSession)) continue;
          otherProviderInterrupts.push({
            id: `effect:${command.commandId}:provider-turn.interrupt:${turn.id}`,
            commandId: command.commandId,
            threadId: command.threadId,
            request: {
              type: "provider-turn.interrupt",
              providerSessionId: owner.providerSessionId,
              providerThreadId: owner.id,
              providerTurnId: turn.id,
            },
          });
        }
      }

      if (providerTurn === undefined && isForegroundRunStatus(run.status)) {
        const attempt = projection.attempts.find(
          (candidate) => candidate.id === run.activeAttemptId,
        );
        if (attempt === undefined) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Run ${command.runId} has no active attempt to interrupt.`,
          });
        }
        const interruptResultItem: OrchestrationV2TurnItem = {
          id: idAllocator.derive.runSignalTurnItem({
            runId: run.id,
            signal: "interrupt-result",
          }),
          threadId: command.threadId,
          runId: run.id,
          nodeId: rootNode.id,
          providerThreadId: providerThread.id,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: interruptRequestItem.id,
          ordinal: interruptRequestItem.ordinal + 1,
          status: "interrupted",
          title: "Interrupted",
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "run_interrupt_result",
          message: "Run interrupted before provider start",
        };
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          runId: run.id,
          nodeId: rootNode.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: interruptRequestItem,
        });
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          runId: run.id,
          nodeId: rootNode.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: interruptResultItem,
        });
        const preparationItem = projection.turnItems.find(
          (
            candidate,
          ): candidate is Extract<
            OrchestrationV2TurnItem,
            { readonly type: "command_execution" }
          > =>
            candidate.runId === run.id &&
            candidate.type === "command_execution" &&
            candidate.input === WORKSPACE_PREPARATION_INPUT &&
            candidate.status === "running",
        );
        if (preparationItem !== undefined) {
          yield* emitEvent({
            type: "turn-item.updated",
            threadId: command.threadId,
            runId: run.id,
            nodeId: rootNode.id,
            providerInstanceId: run.providerInstanceId,
            occurredAt: now,
            payload: {
              ...preparationItem,
              status: "interrupted",
              title: "Workspace preparation interrupted",
              noticeCode: "interrupted",
              output: command.reason ?? "Interrupted before provider start",
              completedAt: now,
              updatedAt: now,
            },
          });
        }
        if (attempt.status !== "failed")
          yield* emitEvent({
            type: "run-attempt.updated",
            threadId: command.threadId,
            runId: run.id,
            nodeId: rootNode.id,
            providerInstanceId: run.providerInstanceId,
            occurredAt: now,
            payload: { ...attempt, status: "interrupted", completedAt: now },
          });
        if (rootNode.status !== "failed")
          yield* emitEvent({
            type: "node.updated",
            threadId: command.threadId,
            runId: run.id,
            nodeId: rootNode.id,
            providerInstanceId: run.providerInstanceId,
            occurredAt: now,
            payload: { ...rootNode, status: "interrupted", completedAt: now },
          });
        yield* emitEvent({
          type: "run.updated",
          threadId: command.threadId,
          runId: run.id,
          nodeId: rootNode.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: { ...withoutRunRecovery(run), status: "interrupted", completedAt: now },
        });
        if (run.recovery !== undefined)
          yield* settleRecoveryRows(command, run, events, "cancelled");
        yield* stopRemainingWork();
        yield* Ref.update(effects, (existing) => [...existing, ...otherProviderInterrupts]);
        return {
          effectTypes: ["provider-turn.start", "provider-turn.restart", "run.recover"],
          reason: `Run ${run.id} was interrupted before its provider turn started.`,
        } satisfies {
          readonly effectTypes: ReadonlyArray<OrchestrationEffectRequestV2["type"]>;
          readonly reason: string;
        };
      }

      if (providerTurn === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Run ${command.runId} is not interruptible.`,
        });
      }
      // A dead session cannot report a terminal event for either a running
      // turn or a settled turn's background work. Stop ends both locally.
      const sessionOption =
        providerThread.providerSessionId === null
          ? Option.none()
          : yield* providerSessions.get(providerThread.providerSessionId).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestratorProviderAdapterError({
                    commandId: command.commandId,
                    providerInstanceId: run.providerInstanceId,
                    cause,
                  }),
              ),
            );
      if (Option.isNone(sessionOption)) {
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          runId: run.id,
          nodeId: rootNode.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: interruptRequestItem,
        });
        yield* stopRemainingWork();
        yield* settleInterruptedRun({ command, projection, providerTurn, events, effects, now });
        yield* settleBackgroundWork({
          command,
          events,
          projection,
          stoppedProviderThreadId: providerThread.id,
          throughRunOrdinal: run.ordinal,
          now,
        });
        yield* Ref.update(effects, (existing) => [...existing, ...otherProviderInterrupts]);
        return undefined;
      }
      if (providerThread.providerSessionId === null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Provider thread ${providerThread.id} has no active provider session.`,
        });
      }
      const providerSessionId = providerThread.providerSessionId;
      yield* enforceCommandPolicy(command)(
        commandPolicy.ensureInterrupt({
          commandId: command.commandId,
          threadId: command.threadId,
          providerInstanceId: run.providerInstanceId,
          capabilities: sessionOption.value.providerSession.capabilities,
        }),
      );

      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: run.id,
        nodeId: rootNode.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: interruptRequestItem,
      });
      yield* stopRemainingWork();
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:provider-turn.interrupt:${providerTurn.id}`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: {
            type: "provider-turn.interrupt",
            providerSessionId,
            providerThreadId: providerThread.id,
            providerTurnId: providerTurn.id,
          },
        } satisfies PendingOrchestrationEffectV2,
        ...otherProviderInterrupts,
      ]);
      return undefined;
    }).pipe(Effect.tap(() => cancelPendingRequests(command, events, effects, command.runId)));

  const planDelegatedConversationStop = Effect.fnUntraced(function* (
    command: Extract<OrchestrationV2ServerCommand, { readonly type: "thread.stop" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    child: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">,
  ) {
    const stop = command.delegatedConversation;
    if (stop === undefined) return Effect.void;
    if (
      child.thread.id === stop.parentThreadId ||
      child.thread.lineage.relationshipToParent !== "subagent" ||
      child.thread.lineage.parentThreadId !== stop.parentThreadId
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "The delegated conversation is no longer owned by this parent.",
      });
    }
    const parent = yield* projectionStore
      .getThreadRecords(stop.parentThreadId, ["subagents"], {
        subagentChildThreadId: child.thread.id,
      })
      .pipe(mapDispatchError(command));
    const unfinished = parent.subagents.filter(
      (task) => task.origin === "app_owned" && !isTerminalDelegatedTaskStatus(task.status),
    );
    const activeTaskIds = new Set(
      child.runs.flatMap((run) =>
        (run.status === "queued" || isForegroundRunStatus(run.status)) &&
        run.delegatedTaskId !== undefined
          ? [run.delegatedTaskId]
          : [],
      ),
    );
    const original = parent.subagents.find(
      (task) =>
        child.thread.forkedFrom?.type === "node" && task.id === child.thread.forkedFrom.nodeId,
    );
    if (
      stop.ownerRunId !== undefined &&
      (parent.subagents.some(
        (task) =>
          task.origin === "app_owned" &&
          task.runId !== stop.ownerRunId &&
          (!isTerminalDelegatedTaskStatus(task.status) || activeTaskIds.has(task.id)),
      ) ||
        child.runs.some(
          (run) =>
            run.status === "queued" &&
            run.deferredDelegatedFollowup !== undefined &&
            (run.deferredDelegatedFollowup.senderRunId ?? original?.runId) !== stop.ownerRunId,
        ))
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause:
          "Stopping this conversation requires permission to stop a follow-up owned by another Run.",
      });
    }
    const now = yield* DateTime.now;
    const emitEvent = emit(events, command);
    for (const task of unfinished) {
      if (task.completionDelivery?.state === "disposed") continue;
      yield* emitEvent({
        type: "subagent.updated",
        threadId: stop.parentThreadId,
        ...(task.runId === null ? {} : { runId: task.runId }),
        nodeId: task.id,
        driver: task.driver,
        occurredAt: now,
        payload: {
          ...task,
          completionDelivery: { state: "disposed", observedByRunId: null },
          updatedAt: now,
        },
      });
    }
    // An ordinary chat Stop holds its own queue. A task Stop cancels queued
    // delegated turns in the same transaction that suppresses their wakes.
    const queued = child.runs.filter(
      (run) =>
        run.status === "queued" &&
        (run.delegatedTaskId !== undefined || run.deferredDelegatedFollowup !== undefined),
    );
    return Effect.gen(function* () {
      if (queued.length === 0) return;
      const records = yield* projectionStore
        .getThreadRecords(child.thread.id, ["nodes", "attempts"], {
          nodeIds: queued.flatMap((run) => (run.rootNodeId === null ? [] : [run.rootNodeId])),
          attemptIds: queued.flatMap((run) =>
            run.activeAttemptId === null ? [] : [run.activeAttemptId],
          ),
        })
        .pipe(mapDispatchError(command));
      for (const run of queued) yield* cancelQueuedRun(command, events, run, records);
    });
  });

  /**
   * Stop for a thread whatever it is doing, the way the Stop button stops the run it
   * shows: the running turn (or one whose background work is still pending) is interrupted,
   * and the rest of the thread is held. A turn that cannot be interrupted still leaves the
   * thread held. Delegated tasks under the thread are stopped by the sender.
   */
  const dispatchThreadStop = (
    command: Extract<OrchestrationV2ServerCommand, { readonly type: "thread.stop" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) =>
    Effect.gen(function* () {
      const projection = yield* projectionStore
        .getThreadRecords(command.threadId, ["runs", "providerThreads", "turnItems", "subagents"], {
          turnItemTypes: ["command_execution", "dynamic_tool", "subagent"],
          turnItemStatuses: ["pending", "running", "waiting"],
        })
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
          ),
        );
      if (projection.thread.deletedAt !== null) return undefined;
      const cancelDelegatedQueue = yield* planDelegatedConversationStop(
        command,
        events,
        projection,
      );
      const cancelQueue = command.retire
        ? Effect.forEach(
            projection.runs.filter((run) => run.status === "queued"),
            (run) =>
              dispatchQueuedRunCancel(
                {
                  type: "queued-run.cancel-internal",
                  commandId: command.commandId,
                  threadId: command.threadId,
                  runId: run.id,
                },
                events,
              ),
            { discard: true },
          )
        : cancelDelegatedQueue;
      // Queued messages never started and cannot own background work.
      const latestRun = projection.runs.findLast((run) => run.status !== "queued");
      const target =
        projection.runs.findLast((run) => isForegroundRunStatus(run.status)) ??
        (derivePendingBackgroundWork({
          latestRun,
          providerThreads: projection.providerThreads,
          turnItems: projection.turnItems,
          activeProviderThreadId: projection.thread.activeProviderThreadId,
          runs: projection.runs,
        }).length > 0
          ? latestRun
          : undefined);
      if (target !== undefined) {
        const interruptEvents = yield* Ref.make<Array<OrchestrationV2DomainEvent>>([]);
        const interruptEffects = yield* Ref.make<Array<PendingOrchestrationEffectV2>>([]);
        const interrupted = yield* Effect.exit(
          dispatchRunInterrupt(
            {
              type: "run.interrupt",
              commandId: command.commandId,
              threadId: command.threadId,
              runId: target.id,
              holdQueue: true,
              ...(command.reason === undefined ? {} : { reason: command.reason }),
            },
            interruptEvents,
            interruptEffects,
          ),
        );
        // A failed interrupt may have written part of its events, so they are kept apart.
        if (Exit.isSuccess(interrupted)) {
          const written = yield* Ref.get(interruptEvents);
          const enqueued = yield* Ref.get(interruptEffects);
          yield* Ref.update(events, (existing) => [...existing, ...written]);
          yield* Ref.update(effects, (existing) => [...existing, ...enqueued]);
          yield* cancelQueue;
          return interrupted.value;
        }
        yield* Effect.logWarning("thread.stop could not interrupt the running turn", {
          threadId: command.threadId,
          runId: target.id,
          cause: interrupted.cause,
        });
      }
      const now = yield* DateTime.now;
      // Record that Stop reached the turn it could not interrupt and the thread's last executed
      // run, so a late tool call from their agent starts nothing.
      const executed = latestExecutedRun(projection.runs);
      const reached = new Map<RunId, OrchestrationV2Run>();
      if (target !== undefined) reached.set(target.id, target);
      if (!command.retire && executed !== null && !hasLiveRun({ runs: [executed] }))
        reached.set(executed.id, executed);
      for (const run of reached.values()) {
        yield* markStoppedRun({ command, events, thread: projection.thread, run, now });
      }
      yield* holdStoppedThread({ command, events, projection, cohortRunIds: [], now });
      yield* cancelQueue;
      return undefined;
    }).pipe(Effect.tap(() => cancelPendingRequests(command, events, effects)));

  const dispatchCheckpointRollback = (
    command: Extract<OrchestrationV2Command, { readonly type: "checkpoint.rollback" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) =>
    Effect.gen(function* () {
      const projection = yield* loadProjectionForCommand(
        command,
        ["providerThreads", "checkpoints", "checkpointScopes", "runs", "providerTurns", "attempts"],
        { turnItemTypes: [], messageRoles: ["user"] },
      );
      if (command.beforeRunId !== undefined) {
        if (!isEditableUserRun(projection.runs, command.beforeRunId)) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Only a sent user message of an idle conversation can be edited.",
          });
        }
      }
      const providerThread = projection.providerThreads.find(
        (candidate) =>
          candidate.id === projection.thread.activeProviderThreadId &&
          candidate.status !== "closed",
      );
      if (providerThread === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "No active provider thread exists for rollback.",
        });
      }
      if (
        command.beforeRunId !== undefined &&
        projection.providerThreads.some(
          (candidate) => (candidate.pendingBackgroundTasks?.length ?? 0) > 0,
        )
      )
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Stop background work before editing a user message.",
        });
      if (providerThread.providerSessionId === null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Provider thread ${providerThread.id} has no provider session.`,
        });
      }

      const modelSelection = projection.thread.modelSelection;
      const capabilities = yield* providerAdapters.get(modelSelection.instanceId).pipe(
        Effect.flatMap((adapter) => adapter.getCapabilities()),
        Effect.mapError(
          (cause) =>
            new OrchestratorProviderAdapterError({
              commandId: command.commandId,
              providerInstanceId: modelSelection.instanceId,
              cause,
            }),
        ),
      );
      yield* enforceCommandPolicy(command)(
        commandPolicy.ensureRollback({
          commandId: command.commandId,
          threadId: command.threadId,
          providerInstanceId: modelSelection.instanceId,
          capabilities,
        }),
      );

      // A conversation rewind that keeps files may anchor on the thread start before any Run
      // finished; that anchor is recorded here instead of at the first capture.
      const threadStartAnchor =
        command.restoreFiles === false &&
        !projection.checkpoints.some((candidate) => candidate.id === command.checkpointId)
          ? yield* Effect.gen(function* () {
              const scope = projection.checkpointScopes.find(
                (candidate) => candidate.id === command.scopeId && candidate.kind === "root_run",
              );
              if (scope === undefined) return undefined;
              const anchor = yield* checkpointService
                .materializeBaselineCheckpoint({ scope, ordinalWithinScope: 0 })
                .pipe(mapDispatchError(command));
              return anchor.id === command.checkpointId ? anchor : undefined;
            })
          : undefined;
      const targetCheckpoint =
        threadStartAnchor ??
        projection.checkpoints.find((candidate) => candidate.id === command.checkpointId);
      if (targetCheckpoint === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Checkpoint ${command.checkpointId} was not found.`,
        });
      }
      if (
        targetCheckpoint.status !== "ready" &&
        !(command.restoreFiles === false && targetCheckpoint.status === "missing")
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Checkpoint ${command.checkpointId} is ${targetCheckpoint.status} and cannot be restored.`,
        });
      }
      const targetScope = projection.checkpointScopes.find(
        (candidate) => candidate.id === targetCheckpoint.scopeId,
      );
      if (targetScope === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Checkpoint scope ${targetCheckpoint.scopeId} was not found.`,
        });
      }
      if (targetScope.id !== command.scopeId) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Checkpoint ${command.checkpointId} belongs to scope ${targetScope.id}, not ${command.scopeId}.`,
        });
      }
      if (command.restoreFiles !== false) {
        const isolated = yield* isCheckpointRestoreIsolated(projection.thread, targetScope, {
          projects,
          path,
          fileSystem,
          projections: projectionStore,
        }).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorDispatchError({
                commandId: command.commandId,
                commandType: command.type,
                cause,
              }),
          ),
        );
        if (!isolated)
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: SHARED_WORKSPACE_RESTORE_MESSAGE,
          });
      }

      const targetOrdinal = targetCheckpoint.appRunOrdinal ?? 0;
      if (
        command.beforeRunId !== undefined &&
        !isExactConversationRewindTarget(
          resolveConversationRewindTargets(conversationRewindContext(projection)).get(
            command.beforeRunId,
          ),
          targetCheckpoint,
        )
      )
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: MESSAGE_EDIT_UNAVAILABLE,
        });
      if (targetOrdinal > 0) {
        const targetRun = projection.runs.find((run) => run.ordinal === targetOrdinal);
        const targetProviderTurn =
          targetRun === undefined ? undefined : providerTurnForRun(projection, targetRun);
        if (targetRun === undefined || targetProviderTurn === undefined) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Cannot roll back to checkpoint ${targetCheckpoint.id}: its provider turn is unavailable.`,
          });
        }
      }

      const now = yield* DateTime.now;
      if (threadStartAnchor !== undefined)
        yield* emit(
          events,
          command,
        )({
          type: "checkpoint.captured",
          threadId: command.threadId,
          nodeId: threadStartAnchor.nodeId,
          providerInstanceId: projection.thread.providerInstanceId,
          occurredAt: now,
          payload: threadStartAnchor,
        });
      // This rollback becomes the only one whose failure the thread records.
      yield* emit(
        events,
        command,
      )({
        type: "thread.metadata-updated",
        threadId: command.threadId,
        providerInstanceId: projection.thread.providerInstanceId,
        occurredAt: now,
        payload: {
          ...projection.thread,
          rollbackRequestId: command.commandId,
          rollbackFailure: null,
          updatedAt: now,
        },
      });
      yield* emit(
        events,
        command,
      )({
        type: "checkpoint.rollback-requested",
        threadId: command.threadId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: {
          scopeId: targetScope.id,
          checkpointId: targetCheckpoint.id,
          requestedAt: now,
        },
      });
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:provider-thread.rollback:${providerThread.id}:${targetCheckpoint.id}`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: {
            type: "provider-thread.rollback",
            ...(command.beforeRunId === undefined ? {} : { beforeRunId: command.beforeRunId }),
            ...(command.restoreFiles === undefined ? {} : { restoreFiles: command.restoreFiles }),
            providerThreadId: providerThread.id,
            checkpointId: targetCheckpoint.id,
            scopeId: targetScope.id,
          },
        } satisfies PendingOrchestrationEffectV2,
      ]);
    });

  /**
   * Records a provider rollback that failed after every retry, so clients
   * waiting on it stop and show the reason. A newer rollback clears it, and a
   * late failure from a rollback it superseded is rejected.
   */
  const dispatchCheckpointRollbackFail = (
    command: Extract<OrchestrationV2InternalCommand, { readonly type: "checkpoint.rollback.fail" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) =>
    Effect.gen(function* () {
      const thread = yield* projectionStore
        .getThread(command.threadId)
        .pipe(mapDispatchError(command));
      if (thread.deletedAt !== null) return;
      if (thread.rollbackRequestId !== command.requestId) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Rollback ${command.requestId} is no longer the thread's current rollback.`,
        });
      }
      const now = yield* DateTime.now;
      yield* emit(
        events,
        command,
      )({
        type: "thread.metadata-updated",
        threadId: command.threadId,
        providerInstanceId: thread.providerInstanceId,
        occurredAt: now,
        payload: {
          ...thread,
          rollbackFailure: { requestId: command.requestId, message: command.message },
          updatedAt: now,
        },
      });
    });

  /**
   * Parent thread of an app-owned delegated child, or undefined when the
   * thread is not one. Thread lineage and fork origin are immutable, so this
   * is safe to read without holding either thread's dispatch lock.
   */
  const appOwnedSubagentParentThreadId = (childThreadId: ThreadId) =>
    Effect.gen(function* () {
      const childThread = yield* projectionStore.getThread(childThreadId);
      const lineage = childThread.lineage;
      return lineage.relationshipToParent === "subagent" &&
        lineage.parentThreadId !== null &&
        childThread.forkedFrom?.type === "node"
        ? lineage.parentThreadId
        : undefined;
    });

  /**
   * A run with a pending restart continuation has no outcome yet: restart
   * reconciliation cancelled it mid-turn, or cancelled the background work a
   * settled turn was waiting on. The continuation's own run settles it, or
   * RestartContinuation recovers the thread when it declines to continue.
   */
  const awaitsRestartContinuation = (run: OrchestrationV2Run) =>
    effectOutbox
      .get(`effect:restart-continuation:${run.id}`)
      .pipe(
        Effect.map(
          Option.exists((effect) => effect.status === "pending" || effect.status === "running"),
        ),
      );

  /**
   * A delegated child's result is held while its result run, or a run after it
   * that a second restart cut before it started, still has a continuation pending.
   */
  const childAwaitsRestartContinuation = (
    runs: ReadonlyArray<OrchestrationV2Run>,
    resultRun: OrchestrationV2Run,
    settledContinuationOf?: RunId,
  ) =>
    Effect.forEach(
      runs.filter(
        (run) =>
          run.id !== settledContinuationOf &&
          (run.id === resultRun.id || runRanAfter(run, resultRun)),
      ),
      awaitsRestartContinuation,
    ).pipe(Effect.map((pending) => pending.includes(true)));

  const taskResultRun = Effect.fnUntraced(function* (
    child: Pick<OrchestrationV2ThreadProjection, "thread" | "runs" | "messages" | "subagents">,
    taskId: NodeId,
    settledContinuationOf?: RunId,
  ) {
    const firstRunId =
      child.thread.forkedFrom?.type === "node" && child.thread.forkedFrom.nodeId === taskId
        ? child.runs[0]?.id
        : undefined;
    const inputs = new Map(child.messages.map((message) => [message.id, message]));
    const owned = new Set<RunId>();
    const runs = child.runs.filter((run) => {
      const input = inputs.get(run.userMessageId);
      if (input?.notification?.source.kind === "monitor") return false;
      // Only a Run's starting input creates a wake Run. A delivery steered into
      // an unrelated Run is still a receipt for its original cohort.
      const parentRunId = run.restartContinuationOfRunId ?? input?.delegatedCompletion?.parentRunId;
      if (
        run.delegatedTaskId !== taskId &&
        !(
          run.delegatedTaskId === undefined &&
          (run.id === firstRunId || (parentRunId !== undefined && owned.has(parentRunId)))
        )
      )
        return false;
      owned.add(run.id);
      return true;
    });

    if (
      runs.some(
        (run) =>
          delegatedTaskTerminalStatus(run.status) === null &&
          !(run.status === "queued" && run.queueHeld === true),
      )
    )
      return undefined;
    const run = runs.reduce<OrchestrationV2Run | undefined>((latest, candidate) => {
      if (delegatedTaskTerminalStatus(candidate.status) === null) return latest;
      // Stop may discard a queued wake before it produces a reply.
      if (
        candidate.startedAt === null &&
        candidate.status === "cancelled" &&
        inputs.get(candidate.userMessageId)?.delegatedCompletion !== undefined
      )
        return latest;
      return latest === undefined || runRanAfter(candidate, latest) ? candidate : latest;
    }, undefined);
    if (run === undefined) return undefined;
    if (yield* childAwaitsRestartContinuation(runs, run, settledContinuationOf)) return undefined;
    if (runs.some((run) => (run.delegatedCompletion?.delivery?.taskIds.length ?? 0) > 0))
      return undefined;
    for (const task of child.subagents) {
      if (task.origin !== "app_owned" || task.runId === null || !owned.has(task.runId)) continue;
      const delivery = task.completionDelivery?.state;
      if (isTerminalDelegatedTaskStatus(task.status)) {
        if (delivery === "pending" || delivery === "claimed") return undefined;
        continue;
      }
      if (task.status === "idle") continue;
      return undefined;
    }

    return run;
  });

  const planDelegatedCompletionDelivery = Effect.fn(
    "orchestrationV2.planDelegatedCompletionDelivery",
  )(function* (input: {
    /** The parent's Thread plus the open delivery's message and Run, when present. */
    readonly parentProjection: Pick<
      OrchestrationV2ThreadProjection,
      "thread" | "messages" | "runs" | "subagents"
    >;
    readonly parentRun: OrchestrationV2Run | undefined;
    readonly task: OrchestrationV2Subagent;
    readonly updatedTask: OrchestrationV2Subagent;
    readonly now: DateTime.Utc;
  }) {
    const taskDelivery = input.updatedTask.completionDelivery;
    // delivered ownership has already settled through a completed wake run.
    // A later wake-policy upgrade must not re-claim the task or offer again.
    if (
      taskDelivery?.state === "acknowledged" ||
      taskDelivery?.state === "delivered" ||
      taskDelivery?.state === "disposed"
    ) {
      return {
        task: input.updatedTask,
        parentRun: undefined,
        message: undefined,
        offer: false,
      };
    }
    const cohort = input.parentRun?.delegatedCompletion;
    if (
      input.parentRun === undefined ||
      input.parentProjection.thread.archivedAt !== null ||
      input.parentProjection.thread.deletedAt !== null ||
      (cohort !== undefined && cohort.disposition !== "open")
    ) {
      return {
        task: {
          ...input.updatedTask,
          completionDelivery: {
            state: "disposed" as const,
            observedByRunId: null,
          },
        },
        parentRun: undefined,
        message: undefined,
        offer: false,
      };
    }
    // settled_only defers to a blocking delegate_task wait, which lives only as
    // long as the turn that spawned the task. Once that turn is over (a restart
    // continues it as a new run), nothing else delivers the result.
    if (
      (input.task.completionWake ?? "settled_only") === "settled_only" &&
      hasLiveRun({ runs: [input.parentRun] })
    ) {
      return {
        task: input.updatedTask,
        parentRun: undefined,
        message: undefined,
        offer: false,
      };
    }

    const delivery = cohort?.delivery ?? null;
    const deliveryRun = completionDeliveryRun(input.parentProjection, delivery);
    if (delivery !== null) {
      if (deliveryRun?.status === "queued" && deliveryRun.userMessageId === delivery?.messageId) {
        const taskIds = Array.from(new Set([...delivery.taskIds, input.task.id]));
        const message = completionDeliveryMessage(input.parentProjection, delivery);
        const wake = delegatedCompletionWakeDetail(
          taskIds,
          input.parentProjection.subagents.map((task) =>
            task.id === input.updatedTask.id ? input.updatedTask : task,
          ),
        );
        const nextCohort = {
          ...cohort!,
          delivery: {
            ...delivery,
            taskIds,
          },
        };
        return {
          task: {
            ...input.updatedTask,
            completionDelivery: {
              state: "claimed" as const,
              observedByRunId: null,
            },
          },
          parentRun: {
            ...input.parentRun,
            delegatedCompletion: nextCohort,
          },
          message:
            message === undefined
              ? undefined
              : {
                  ...message,
                  text: wake.text,
                  delegatedCompletion: {
                    parentRunId: input.parentRun.id,
                    generation: delivery.generation,
                    taskIds,
                    inlinedResults: wake.inlinedResults,
                  },
                  updatedAt: input.now,
                },
          offer: false,
        };
      }
      if (deliveryRun !== undefined && isBlockingRun(deliveryRun)) {
        return {
          task: {
            ...input.updatedTask,
            completionDelivery: {
              state: "pending" as const,
              observedByRunId: null,
            },
          },
          parentRun: undefined,
          message: undefined,
          offer: false,
        };
      }
      if (deliveryRun !== undefined) {
        // The terminal-run listener owns reconciliation of a completed wake.
        // A sibling that wins the parent lock first remains pending for the
        // successor that listener reserves, rather than creating a competing
        // delivery.
        return {
          task: {
            ...input.updatedTask,
            completionDelivery: {
              state: "pending" as const,
              observedByRunId: null,
            },
          },
          parentRun: undefined,
          message: undefined,
          offer: false,
        };
      }
      const taskIds = Array.from(new Set([...delivery.taskIds, input.task.id]));
      const nextCohort = {
        ...cohort!,
        delivery: {
          ...delivery,
          taskIds,
        },
      };
      return {
        task: {
          ...input.updatedTask,
          completionDelivery: {
            state: "claimed" as const,
            observedByRunId: null,
          },
        },
        parentRun: {
          ...input.parentRun,
          delegatedCompletion: nextCohort,
        },
        message: undefined,
        offer: true,
      };
    }

    const generation = cohort?.nextGeneration ?? 1;
    const messageId = yield* mapDelegatedCompletionError(
      idAllocator.allocate.message({
        threadId: input.parentRun.threadId,
        ordinal:
          (yield* mapDelegatedCompletionError(
            projectionStore.getMessageCount(input.parentRun.threadId),
          )) + 1,
      }),
    );
    const nextCohort = {
      disposition: "open" as const,
      nextGeneration: generation + 1,
      delivery: {
        generation,
        messageId,
        taskIds: [input.task.id],
      },
    };
    return {
      task: {
        ...input.updatedTask,
        completionDelivery: {
          state: "claimed" as const,
          observedByRunId: null,
        },
      },
      parentRun: {
        ...input.parentRun,
        delegatedCompletion: nextCohort,
      },
      message: undefined,
      offer: true,
    };
  });

  /**
   * Transfers a terminal child's result into its parent and offers the parent
   * wake. Every mutation here targets the PARENT thread, so callers must hold
   * the parent thread's dispatch lock rather than the child's: the
   * delegated_task.wake-policy handler rewrites the same subagent row under
   * that lock with a full-row payload, and unserialized writers clobber each
   * other (stale policy on the terminal row, or a terminal row regressed to
   * running). `settledContinuationOf` names the restart continuation that just
   * declined or failed, so its own still-running effect does not hold the child.
   */
  const finalizeAppOwnedSubagentTask = (
    childControls: ProjectionRecords<
      "runs" | "messages" | "subagents" | "providerThreads" | "providerTurns" | "attempts"
    >,
    options: {
      readonly settledContinuationOf?: RunId;
      readonly taskId: NodeId;
    },
  ) =>
    Effect.gen(function* () {
      const childThreadId = childControls.thread.id;
      const forkedFrom = childControls.thread.forkedFrom;
      if (
        childControls.thread.lineage.relationshipToParent !== "subagent" ||
        childControls.thread.lineage.parentThreadId === null ||
        forkedFrom?.type !== "node"
      ) {
        return;
      }
      const childRun = yield* taskResultRun(
        childControls,
        options.taskId,
        options.settledContinuationOf,
      );
      if (childRun === undefined) return;
      const terminalStatus = delegatedTaskTerminalStatus(childRun.status);
      if (terminalStatus === null) return;

      const childResult = yield* projectionStore.getThreadRecords(
        childThreadId,
        ["messages", "turnItems"],
        {
          messageRoles: ["assistant"],
          messageRunIds: [childRun.id],
          turnItemRunId: childRun.id,
          turnItemTypes: ["assistant_message", "error"],
        },
      );
      const childProjection = {
        ...childControls,
        messages: childResult.messages,
        turnItems: childResult.turnItems,
      };
      const parentThreadId = childControls.thread.lineage.parentThreadId;
      const parentProjection = yield* projectionStore.getThreadRecords(
        parentThreadId,
        [
          "runs",
          "messages",
          "subagents",
          "providerThreads",
          "providerTurns",
          "nodes",
          "turnItems",
          "contextTransfers",
        ],
        { turnItemTypes: ["subagent"], messageRoles: ["user"] },
      );
      const task = parentProjection.subagents.find(
        (candidate) =>
          candidate.id === options.taskId &&
          candidate.origin === "app_owned" &&
          candidate.childThreadId === childThreadId,
      );
      if (task === undefined) {
        return;
      }
      const existingResultTransfer = parentProjection.contextTransfers.find(
        (transfer) =>
          transfer.type === "subagent_result" &&
          transfer.sourceThreadId === childThreadId &&
          transfer.targetThreadId === parentThreadId &&
          (transfer.sourcePoint.runId === childRun.id ||
            (options.taskId === forkedFrom.nodeId && transfer.sourcePoint.runId === undefined)),
      );
      if (existingResultTransfer !== undefined) {
        return;
      }

      const now = yield* DateTime.now;
      const result = subagentResultForRun(childProjection, childRun);
      const backgroundWork = summarizeDelegatedTaskBackgroundWork(childControls);
      const parentRun =
        task.runId === null
          ? undefined
          : parentProjection.runs.find((candidate) => candidate.id === task.runId);
      const parentNode = parentProjection.nodes.find((candidate) => candidate.id === task.id);
      const parentTurnItem = parentProjection.turnItems.find(
        (candidate) => candidate.type === "subagent" && candidate.subagentId === task.id,
      );
      const updatedTask: OrchestrationV2Subagent = {
        ...task,
        providerThreadId: childRun.providerThreadId,
        status: terminalStatus,
        result: result.text,
        ...(backgroundWork.length === 0 ? {} : { backgroundWork }),
        completedAt: now,
        updatedAt: now,
      };
      const completionPlan = yield* planDelegatedCompletionDelivery({
        parentProjection,
        parentRun,
        task,
        updatedTask,
        now,
      });
      const resultTransferId = yield* idAllocator.allocate.contextTransfer({
        sourceThreadId: childThreadId,
        targetThreadId: parentThreadId,
        type: "subagent_result",
      });
      const childProviderThread =
        childRun.providerThreadId === null
          ? undefined
          : childProjection.providerThreads.find(
              (candidate) => candidate.id === childRun.providerThreadId,
            );
      const parentProviderThread =
        parentRun?.providerThreadId === null || parentRun?.providerThreadId === undefined
          ? undefined
          : parentProjection.providerThreads.find(
              (candidate) => candidate.id === parentRun.providerThreadId,
            );
      const resultItem = childProjection.turnItems.find((item) => item.id === result.turnItemId);
      const resultMessage = resultItem === undefined ? null : historicalMessage(resultItem);
      const resultHandoff: OrchestrationV2ContextHandoff | null =
        parentRun === undefined ||
        childProviderThread === undefined ||
        parentProviderThread === undefined
          ? null
          : {
              id: yield* idAllocator.allocate.contextHandoff({
                threadId: parentThreadId,
                fromProviderInstanceId: childRun.providerInstanceId,
                toProviderInstanceId: parentRun.providerInstanceId,
              }),
              transferId: resultTransferId,
              threadId: parentThreadId,
              targetRunId: parentRun.id,
              fromProviderThreadIds: [childProviderThread.id],
              toProviderThreadId: parentProviderThread.id,
              coveredRunOrdinals: {
                from: childRun.ordinal,
                to: childRun.ordinal,
              },
              strategy: "manual_context",
              status: "ready",
              summaryMessageId: result.messageId,
              summaryText: result.text,
              history: {
                messages: resultMessage === null ? [] : [resultMessage],
                coverage: `Result of delegated task ${task.id}, which ended with status ${terminalStatus}. If it is omitted here, use task_status with this taskId to read it.`,
                omittedItems: resultMessage === null ? 1 : 0,
              },
              createdByProviderInstanceId: childRun.providerInstanceId,
              createdAt: now,
              updatedAt: now,
            };
      const resultTransfer: OrchestrationV2ContextTransfer = {
        id: resultTransferId,
        type: "subagent_result",
        subagentTaskId: task.id,
        sourceThreadId: childThreadId,
        targetThreadId: parentThreadId,
        sourcePoint: {
          ...contextSourcePointForRun(childProjection, childRun),
          ...(result.turnItemId === null ? {} : { turnItemId: result.turnItemId }),
        },
        basePoint: null,
        sourceProviderInstanceId: childRun.providerInstanceId,
        targetProviderInstanceId:
          parentRun?.providerInstanceId ?? parentProjection.thread.providerInstanceId,
        targetRunId: parentRun?.id ?? null,
        status: "consumed",
        resolution:
          resultHandoff === null
            ? null
            : {
                strategy: "portable_context",
                contextHandoffId: resultHandoff.id,
              },
        createdBy: "system",
        error: null,
        createdAt: now,
        updatedAt: now,
        consumedAt: now,
      };

      yield* writeSystemEvents(
        [
          {
            type: "subagent.updated",
            threadId: parentThreadId,
            ...(task.runId === null ? {} : { runId: task.runId }),
            nodeId: task.id,
            driver: task.driver,
            occurredAt: now,
            payload: completionPlan.task,
          },
          ...(yield* taskStepEvents(parentThreadId, updatedTask, now)),
          ...(completionPlan.parentRun === undefined
            ? []
            : [
                {
                  type: "run.updated" as const,
                  threadId: parentThreadId,
                  runId: completionPlan.parentRun.id,
                  ...(completionPlan.parentRun.rootNodeId === null
                    ? {}
                    : { nodeId: completionPlan.parentRun.rootNodeId }),
                  providerInstanceId: completionPlan.parentRun.providerInstanceId,
                  occurredAt: now,
                  payload: completionPlan.parentRun,
                },
              ]),
          ...(completionPlan.message === undefined
            ? []
            : [
                {
                  type: "message.updated" as const,
                  threadId: parentThreadId,
                  ...(completionPlan.message.runId === null
                    ? {}
                    : { runId: completionPlan.message.runId }),
                  ...(completionPlan.message.nodeId === null
                    ? {}
                    : { nodeId: completionPlan.message.nodeId }),
                  providerInstanceId:
                    completionPlan.parentRun?.providerInstanceId ??
                    parentProjection.thread.providerInstanceId,
                  occurredAt: now,
                  payload: completionPlan.message,
                },
              ]),
          ...(parentNode === undefined
            ? []
            : [
                {
                  type: "node.updated" as const,
                  threadId: parentThreadId,
                  ...(parentNode.runId === null ? {} : { runId: parentNode.runId }),
                  nodeId: parentNode.id,
                  driver: task.driver,
                  occurredAt: now,
                  payload: {
                    ...parentNode,
                    status: terminalStatus,
                    providerThreadId: childRun.providerThreadId,
                    completedAt: now,
                  },
                },
              ]),
          ...(parentTurnItem === undefined
            ? []
            : [
                {
                  type: "turn-item.updated" as const,
                  threadId: parentThreadId,
                  ...(parentTurnItem.runId === null ? {} : { runId: parentTurnItem.runId }),
                  ...(parentTurnItem.nodeId === null ? {} : { nodeId: parentTurnItem.nodeId }),
                  driver: task.driver,
                  occurredAt: now,
                  payload: {
                    ...parentTurnItem,
                    status: terminalStatus,
                    result: result.text,
                    completedAt: now,
                    updatedAt: now,
                  },
                },
              ]),
          ...(resultHandoff === null
            ? []
            : [
                {
                  type: "context-handoff.updated" as const,
                  threadId: parentThreadId,
                  ...(parentRun === undefined ? {} : { runId: parentRun.id }),
                  providerInstanceId: childRun.providerInstanceId,
                  occurredAt: now,
                  payload: resultHandoff,
                },
              ]),
          {
            type: "context-transfer.created",
            threadId: parentThreadId,
            ...(parentRun === undefined ? {} : { runId: parentRun.id }),
            providerInstanceId: childRun.providerInstanceId,
            occurredAt: now,
            payload: resultTransfer,
          },
        ],
        [],
        completionPlan.parentRun?.id,
      );

      if (completionPlan.offer && completionPlan.parentRun !== undefined) {
        yield* offerDelegatedCompletionDelivery(parentThreadId, completionPlan.parentRun.id);
      }
    });

  // Uses the same parent lock and row-update boundary as result settlement, without offering a wake.
  const syncAppOwnedSubagentRecovery = Effect.fnUntraced(function* (childThreadId: ThreadId) {
    const child = yield* projectionStore.getThreadRecords(childThreadId, ["runs"]);
    const parentThreadId = child.thread.lineage.parentThreadId;
    if (parentThreadId === null || child.thread.lineage.relationshipToParent !== "subagent") return;
    const parent = yield* projectionStore.getThreadRecords(
      parentThreadId,
      ["subagents", "turnItems"],
      { turnItemTypes: ["subagent"] },
    );
    const now = yield* DateTime.now;
    const updates: Array<OrchestrationV2DomainEvent> = [];
    for (const task of parent.subagents) {
      if (
        task.origin !== "app_owned" ||
        task.childThreadId !== childThreadId ||
        task.result !== null
      )
        continue;
      const run =
        child.runs.findLast((run) => run.delegatedTaskId === task.id) ??
        (child.thread.forkedFrom?.type === "node" && child.thread.forkedFrom.nodeId === task.id
          ? child.runs.at(-1)
          : undefined);
      const recovery = runRecoverySummary(run);
      const previous = task.recovery ?? null;
      if (
        (previous === null && recovery === null) ||
        (previous !== null &&
          recovery !== null &&
          previous.kind === recovery.kind &&
          previous.attempt === recovery.attempt &&
          previous.maxAttempts === recovery.maxAttempts &&
          DateTime.toEpochMillis(previous.nextAttemptAt) ===
            DateTime.toEpochMillis(recovery.nextAttemptAt))
      )
        continue;
      const item = parent.turnItems.find(
        (item) => item.type === "subagent" && item.subagentId === task.id,
      );
      const payloads = [
        { type: "subagent.updated" as const, payload: { ...task, recovery, updatedAt: now } },
        ...(item === undefined
          ? []
          : [
              {
                type: "turn-item.updated" as const,
                payload: { ...item, recovery, updatedAt: now },
              },
            ]),
      ];
      for (const event of payloads)
        updates.push({
          ...event,
          id: yield* idAllocator.allocate.event({ threadId: parentThreadId }),
          threadId: parentThreadId,
          ...(task.runId === null ? {} : { runId: task.runId }),
          nodeId: task.id,
          providerInstanceId: task.providerInstanceId,
          occurredAt: now,
        });
    }
    if (updates.length > 0) yield* eventSink.write({ events: updates });
  });

  const finalizeAppOwnedSubagent = (
    childThreadId: ThreadId,
    options?: { readonly settledContinuationOf?: RunId },
  ) =>
    Effect.gen(function* () {
      yield* syncAppOwnedSubagentRecovery(childThreadId);
      const childControls = yield* projectionStore.getThreadRecords(
        childThreadId,
        ["runs", "messages", "subagents", "providerThreads", "providerTurns", "attempts"],
        { messageRoles: ["user"], taskLifecycleInputs: true },
      );
      const parentThreadId = childControls.thread.lineage.parentThreadId;
      if (
        childControls.thread.lineage.relationshipToParent !== "subagent" ||
        parentThreadId === null ||
        childControls.thread.forkedFrom?.type !== "node"
      )
        return;
      const parent = yield* projectionStore.getThreadRecords(parentThreadId, ["subagents"], {
        subagentChildThreadId: childThreadId,
      });
      for (const task of parent.subagents) {
        if (
          task.origin !== "app_owned" ||
          task.childThreadId !== childThreadId ||
          task.result !== null
        )
          continue;
        yield* finalizeAppOwnedSubagentTask(childControls, { ...options, taskId: task.id });
      }
    });

  const finalizeDelegatedCompletionDelivery = (threadId: ThreadId, runId: RunId) =>
    Effect.gen(function* () {
      // Ordinary turns do not own a delegated delivery. Read just their input
      // before loading the cohort state needed to settle an actual delivery.
      const message = yield* projectionStore.getRunMessage(threadId, runId);
      if (message?.delegatedCompletion === undefined) return;
      // The delivery Run, its cohort Run and that cohort's tasks are the whole decision.
      const ownedRuns = yield* projectionStore.getThreadRecords(threadId, ["runs", "messages"], {
        runIds: [runId, message.delegatedCompletion.parentRunId],
        messageIds: [message.id],
      });
      const deliveryRun = ownedRuns.runs.find((candidate) => candidate.id === runId);
      const deliveryMessage =
        deliveryRun === undefined
          ? undefined
          : ownedRuns.messages.find((candidate) => candidate.id === deliveryRun.userMessageId);
      const messageOwnership = deliveryMessage?.delegatedCompletion;
      if (
        deliveryRun === undefined ||
        deliveryMessage === undefined ||
        messageOwnership === undefined ||
        // A queued wake promoted into a live Turn left its placeholder behind; that Turn's
        // steer receipt, not the placeholder, settles the delivery.
        deliveryMessage.runId !== deliveryRun.id ||
        delegatedTaskTerminalStatus(deliveryRun.status) === null
      ) {
        return;
      }
      const projection = {
        thread: ownedRuns.thread,
        subagents: (yield* projectionStore.getThreadRecords(threadId, ["subagents"], {
          subagentRunIds: [messageOwnership.parentRunId],
        })).subagents,
      };
      const parentRun = ownedRuns.runs.find(
        (candidate) => candidate.id === messageOwnership.parentRunId,
      );
      const cohort = parentRun?.delegatedCompletion;
      const delivery = cohort?.delivery;
      if (
        parentRun === undefined ||
        cohort === undefined ||
        delivery === null ||
        delivery === undefined ||
        delivery.messageId !== deliveryRun.userMessageId ||
        delivery.generation !== messageOwnership.generation
      ) {
        return;
      }

      const now = yield* DateTime.now;
      const receipts =
        deliveryRun.status !== "completed"
          ? { handoffs: [], taskIds: [] }
          : yield* delegatedResultReceipts({
              store: projectionStore,
              threadId,
              observedByRunId: deliveryRun.id,
              taskIds: messageOwnership.taskIds,
              messageId: deliveryRun.userMessageId,
              messageText: deliveryMessage.text,
              inlinedResults: messageOwnership.inlinedResults,
            });
      const nextTaskStates = new Map<
        OrchestrationV2Subagent["id"],
        OrchestrationV2Subagent["completionDelivery"]
      >();
      for (const task of projection.subagents) {
        if (
          task.origin !== "app_owned" ||
          task.runId !== parentRun.id ||
          !delivery.taskIds.includes(task.id) ||
          task.completionDelivery?.state !== "claimed"
        ) {
          continue;
        }
        nextTaskStates.set(task.id, {
          state: receipts.taskIds.includes(task.id)
            ? "acknowledged"
            : deliveryRun.status === "cancelled"
              ? "pending"
              : "delivered",
          observedByRunId: receipts.taskIds.includes(task.id) ? deliveryRun.id : null,
        });
      }
      const pendingTaskIds = projection.subagents
        .filter(
          (task) =>
            task.origin === "app_owned" &&
            task.runId === parentRun.id &&
            isTerminalDelegatedTaskStatus(task.status) &&
            (task.completionDelivery?.state === "pending" ||
              nextTaskStates.get(task.id)?.state === "pending"),
        )
        .map((task) => task.id);
      // Results that arrived while this delivery was outstanding go out
      // together in one successor. Each child becomes pending once, so a
      // cohort's successors are bounded by its children.
      const canReserveFollowUp =
        cohort.disposition === "open" &&
        projection.thread.archivedAt === null &&
        projection.thread.deletedAt === null &&
        pendingTaskIds.length > 0;
      const nextDelivery = canReserveFollowUp
        ? {
            generation: cohort.nextGeneration,
            messageId: yield* mapDelegatedCompletionError(
              idAllocator.allocate.message({
                threadId,
                ordinal:
                  (yield* mapDelegatedCompletionError(
                    projectionStore.getMessageCount(projection.thread.id),
                  )) + 1,
              }),
            ),
            taskIds: pendingTaskIds,
          }
        : null;
      if (nextDelivery !== null) {
        for (const taskId of pendingTaskIds) {
          nextTaskStates.set(taskId, {
            state: "claimed",
            observedByRunId: null,
          });
        }
      }
      const updatedParentRun: OrchestrationV2Run = {
        ...parentRun,
        delegatedCompletion: {
          ...cohort,
          nextGeneration: nextDelivery === null ? cohort.nextGeneration : cohort.nextGeneration + 1,
          delivery: nextDelivery,
        },
      };
      const taskEvents = projection.subagents.flatMap((task) => {
        const completionDelivery = nextTaskStates.get(task.id);
        if (completionDelivery === undefined) {
          return [];
        }
        return [
          {
            type: "subagent.updated" as const,
            threadId,
            ...(task.runId === null ? {} : { runId: task.runId }),
            nodeId: task.id,
            driver: task.driver,
            providerInstanceId: task.providerInstanceId,
            occurredAt: now,
            payload: {
              ...task,
              completionDelivery,
              updatedAt: now,
            },
          },
        ];
      });
      yield* writeSystemEvents(
        [
          ...receipts.handoffs.map((handoff) => ({
            type: "context-handoff.updated" as const,
            threadId,
            runId: deliveryRun.id,
            occurredAt: now,
            payload: handoff,
          })),
          ...taskEvents,
          {
            type: "run.updated",
            threadId,
            runId: updatedParentRun.id,
            ...(updatedParentRun.rootNodeId === null
              ? {}
              : { nodeId: updatedParentRun.rootNodeId }),
            providerInstanceId: updatedParentRun.providerInstanceId,
            occurredAt: now,
            payload: updatedParentRun,
          },
        ],
        [],
        parentRun.id,
      );
      if (nextDelivery !== null) {
        yield* offerDelegatedCompletionDelivery(threadId, parentRun.id);
      }
    });

  /** Admission and the retained retry share the Thread command lock and durable receipts. */
  const dispatchContextRecovery = Effect.fn("orchestrationV2.contextRecovery")(function* (
    command: Extract<OrchestrationV2Command, { type: "run.context-recover" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) {
    const reject = (cause: string) =>
      new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause,
      });
    const records = yield* projectionStore
      .getThreadRecords(command.threadId, ["runs", "runtimeRequests"], {
        runOrder: "desc",
        runLimit: 1,
      })
      .pipe(mapDispatchError(command));
    const latest = records.runs[0];
    const retry = command.compactRunId !== undefined;
    const expected = command.compactRunId ?? command.failedRunId;
    if (
      latest?.id !== expected ||
      records.thread.archivedAt !== null ||
      records.thread.deletedAt !== null ||
      records.runtimeRequests.some((request) => request.status === "pending")
    )
      return yield* reject("This failed request can no longer be recovered.");
    const source = yield* projectionStore
      .getThreadRecords(command.threadId, ["runs", "messages", "turnItems"], {
        runIds: [command.failedRunId],
        messageRunIds: [command.failedRunId],
        turnItemRunIds: [command.failedRunId],
        turnItemTypes: ["error"],
      })
      .pipe(mapDispatchError(command));
    const failed = source.runs[0];
    const original = source.messages.find((message) => message.id === failed?.userMessageId);
    if (
      failed?.status !== "failed" ||
      original === undefined ||
      !source.turnItems.some(
        (item) => item.type === "error" && providerFailureCause(item.failure) === "context_window",
      )
    )
      return yield* reject("This Run did not outgrow its context.");
    if (failed.activeAttemptId === null || failed.providerThreadId === null)
      return yield* reject("The failed request has no native conversation.");
    const native = yield* projectionStore
      .getThreadRecords(command.threadId, ["attempts", "providerThreads"], {
        attemptIds: [failed.activeAttemptId],
        providerThreadIds: [failed.providerThreadId],
      })
      .pipe(mapDispatchError(command));
    const nativeThreadId = native.attempts[0]?.nativeThreadId;
    const providerThread = native.providerThreads[0];
    if (
      nativeThreadId === undefined ||
      providerThread?.nativeThreadRef?.nativeId !== nativeThreadId ||
      providerThread.status === "closed" ||
      records.thread.activeProviderThreadId !== providerThread.id
    )
      return yield* reject("The failed request's native conversation changed.");
    if (retry) {
      if (
        latest.status !== "completed" ||
        latest.contextRecovery?.phase !== "compact" ||
        latest.contextRecovery.failedRunId !== failed.id ||
        latest.contextRecovery.nativeThreadId !== nativeThreadId ||
        latest.activeAttemptId === null ||
        latest.providerThreadId !== providerThread.id
      )
        return yield* reject("Compaction did not complete for this failed request.");
      const boundary = yield* projectionStore
        .getThreadRecords(command.threadId, ["turnItems", "providerTurns", "attempts"], {
          turnItemRunIds: [latest.id],
          turnItemTypes: ["compaction"],
          attemptIds: [latest.activeAttemptId],
          providerTurnAttemptIds: [latest.activeAttemptId],
        })
        .pipe(mapDispatchError(command));
      const compact = boundary.turnItems.find(
        (item) => item.type === "compaction" && item.status === "completed",
      );
      if (
        boundary.attempts[0]?.nativeThreadId !== nativeThreadId ||
        compact === undefined ||
        !boundary.providerTurns.some(
          (turn) =>
            turn.id === compact.providerTurnId &&
            turn.providerThreadId === providerThread.id &&
            turn.tokenUsage !== undefined &&
            Date.parse(turn.tokenUsage.updatedAt) >= DateTime.toEpochMillis(compact.updatedAt),
        )
      )
        return yield* reject(
          "Compaction has not reported a successful boundary and refreshed context usage.",
        );
    }
    if (retry && latest.contextRecovery !== undefined)
      yield* emit(
        events,
        command,
      )({
        type: "run.updated",
        threadId: command.threadId,
        runId: latest.id,
        occurredAt: yield* DateTime.now,
        payload: { ...latest, contextRecovery: { ...latest.contextRecovery, phase: "complete" } },
      });
    // A person who only asked to compact gets just that, with no work to go on with.
    if (retry && isNativeMaintenanceCommand(original) && failed.contextRecovery === undefined)
      return;
    const messageId = MessageId.make(
      `context-recovery:${failed.id}:${retry ? "retry" : "compact"}`,
    );
    yield* dispatchMessage(
      {
        type: "message.dispatch",
        commandId: command.commandId,
        threadId: command.threadId,
        messageId,
        // The Agent outgrew its context while working on the request, so its conversation
        // already holds both; sending the request again would start that work over.
        text: retry ? CONTINUE_PROMPT : "/compact",
        attachments: [],
        modelSelection: failed.modelSelection,
        ...(failed.interactionMode === undefined
          ? {}
          : { interactionMode: failed.interactionMode }),
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      },
      events,
      effects,
      command.compactRunId,
    );
    yield* Ref.update(events, (pending) =>
      pending.map((event) =>
        event.type === "run.created" && event.payload.userMessageId === messageId
          ? {
              ...event,
              payload: {
                ...event.payload,
                contextRecovery: {
                  failedRunId: failed.id,
                  nativeThreadId,
                  providerThreadId: providerThread.id,
                  phase: retry ? ("retry" as const) : ("compact" as const),
                },
              },
            }
          : event,
      ),
    );
  });

  const dispatchNotificationAccepted = Effect.fn("orchestrationV2.notificationAccepted")(function* (
    command: Extract<OrchestrationV2Command, { type: "notification.delivery.accept" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    // Successful native steering proves consumption; a queued wake waits for Run completion.
    const readThread = <K extends ProjectionRecordField>(
      fields: ReadonlyArray<K>,
      filter: ProjectionRecordFilter,
    ) =>
      projectionStore
        .getThreadRecords(command.threadId, fields, filter)
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
          ),
        );
    const accepted = yield* readThread(["messages"], { messageIds: [command.messageId] });
    const ownership = accepted.messages[0]?.delegatedCompletion;
    const projection =
      ownership === undefined
        ? { thread: accepted.thread, runs: [], subagents: [] }
        : yield* readThread(["runs", "subagents"], {
            runIds: [
              ownership.parentRunId,
              ...(accepted.messages[0]?.runId == null ? [] : [accepted.messages[0].runId]),
            ],
            subagentRunIds: [ownership.parentRunId],
          });
    const parentRun = projection.runs.find((run) => run.id === ownership?.parentRunId);
    const cohort = parentRun?.delegatedCompletion;
    const delivery = cohort?.delivery;
    const now = yield* DateTime.now;
    const emitEvent = emit(events, command);
    const message = accepted.messages[0];
    const targetRun = projection.runs.find((run) => run.id === message?.runId);
    if (
      message?.delivery !== "accepted" ||
      ownership === undefined ||
      targetRun === undefined ||
      targetRun.userMessageId === message.id ||
      parentRun === undefined ||
      cohort === undefined ||
      cohort.disposition !== "open" ||
      delivery == null ||
      delivery.messageId !== command.messageId ||
      delivery.generation !== ownership?.generation
    ) {
      yield* emitEvent({
        type: "thread.metadata-updated",
        threadId: command.threadId,
        occurredAt: now,
        payload: projection.thread,
      });
      return;
    }
    const receipts = yield* delegatedResultReceipts({
      store: projectionStore,
      threadId: command.threadId,
      observedByRunId: targetRun.id,
      taskIds: ownership.taskIds,
      messageId: message.id,
      messageText: message.text,
      inlinedResults: ownership.inlinedResults,
    }).pipe(mapDispatchError(command));
    for (const handoff of receipts.handoffs)
      yield* emitEvent({
        type: "context-handoff.updated",
        threadId: command.threadId,
        runId: handoff.targetRunId,
        occurredAt: now,
        payload: handoff,
      });
    for (const task of projection.subagents) {
      if (
        !receipts.taskIds.includes(task.id) ||
        task.completionDelivery?.state === "acknowledged" ||
        task.completionDelivery?.state === "disposed"
      )
        continue;
      yield* emitEvent({
        type: "subagent.updated",
        threadId: command.threadId,
        ...(task.runId === null ? {} : { runId: task.runId }),
        nodeId: task.id,
        driver: task.driver,
        providerInstanceId: task.providerInstanceId,
        occurredAt: now,
        payload: {
          ...task,
          completionDelivery: { state: "acknowledged", observedByRunId: targetRun.id },
          updatedAt: now,
        },
      });
    }
    // settled_only tasks defer only to a blocking wait in their spawning run.
    const parentIsLive = hasLiveRun({ runs: [parentRun] });
    const pendingTaskIds =
      projection.thread.archivedAt === null && projection.thread.deletedAt === null
        ? projection.subagents
            .filter(
              (task) =>
                task.origin === "app_owned" &&
                task.runId === parentRun.id &&
                (task.completionDelivery?.state === "pending" ||
                  (task.completionDelivery?.state === "claimed" &&
                    delivery.taskIds.includes(task.id) &&
                    !ownership.taskIds.includes(task.id))) &&
                isTerminalDelegatedTaskStatus(task.status) &&
                (!parentIsLive || task.completionWake === "always"),
            )
            .map((task) => task.id)
        : [];
    const nextDelivery =
      pendingTaskIds.length === 0
        ? null
        : {
            generation: cohort.nextGeneration,
            messageId: yield* mapDelegatedCompletionError(
              idAllocator.allocate.message({
                threadId: command.threadId,
                ordinal:
                  (yield* mapDelegatedCompletionError(
                    projectionStore.getMessageCount(projection.thread.id),
                  )) + 1,
              }),
            ),
            taskIds: pendingTaskIds,
          };
    const acceptedIds = new Set(ownership.taskIds);
    const pendingIds = new Set(pendingTaskIds);
    for (const task of projection.subagents) {
      if (receipts.taskIds.includes(task.id)) continue;
      const state = pendingIds.has(task.id)
        ? "claimed"
        : acceptedIds.has(task.id) && task.completionDelivery?.state === "claimed"
          ? "delivered"
          : undefined;
      if (state === undefined) continue;
      yield* emitEvent({
        type: "subagent.updated",
        threadId: command.threadId,
        runId: parentRun.id,
        nodeId: task.id,
        driver: task.driver,
        providerInstanceId: task.providerInstanceId,
        occurredAt: now,
        payload: { ...task, completionDelivery: { state, observedByRunId: null }, updatedAt: now },
      });
    }
    // Only complete inlined results acknowledge delivery; notices still require a read.
    yield* emitEvent({
      type: "run.updated",
      threadId: command.threadId,
      runId: parentRun.id,
      providerInstanceId: parentRun.providerInstanceId,
      occurredAt: now,
      payload: {
        ...parentRun,
        delegatedCompletion: {
          ...cohort,
          nextGeneration: cohort.nextGeneration + (nextDelivery === null ? 0 : 1),
          delivery: nextDelivery,
        },
      },
    });
    return parentRun.id;
  });

  const dispatchUnsupported = (command: OrchestrationV2ServerCommand) =>
    Effect.fail(
      new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
      }),
    );

  const dispatchOnce = Effect.fn("orchestrationV2.dispatch.once")(function* (
    command: OrchestrationV2ServerCommand,
    liveTurnId?: OrchestrationV2ProviderTurn["id"],
  ): Effect.fn.Return<
    {
      readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
      readonly effects: ReadonlyArray<PendingOrchestrationEffectV2>;
      readonly updateDelegatedCompletionOnlyRunId?: RunId;
      readonly cancelUnsettledEffects?: {
        readonly effectTypes: ReadonlyArray<OrchestrationEffectRequestV2["type"]>;
        readonly reason: string;
      };
      readonly advanceEffectIds?: ReadonlyArray<string>;
    },
    OrchestratorV2Error
  > {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.command_id": command.commandId,
      "orchestration_v2.command_type": command.type,
      "orchestration_v2.thread_id": commandThreadId(command),
    });

    const events = yield* Ref.make<Array<OrchestrationV2DomainEvent>>([]);
    const effects = yield* Ref.make<Array<PendingOrchestrationEffectV2>>([]);
    let cancelUnsettledEffects:
      | {
          readonly effectTypes: ReadonlyArray<OrchestrationEffectRequestV2["type"]>;
          readonly reason: string;
        }
      | undefined;
    let updateDelegatedCompletionOnlyRunId: RunId | undefined;
    let advanceEffectIds: ReadonlyArray<string> | undefined;
    switch (command.type) {
      case "thread.create":
        yield* dispatchThreadCreate(command, events);
        break;
      case "thread.visit":
        yield* dispatchThreadVisit(command, events);
        break;
      case "thread.auto-settle": {
        // Automatic settlement (#8600): the sweep evaluated a shell snapshot,
        // so re-check against the live thread before settling. Any change
        // after the snapshot — or any explicit override, including the
        // un-settle button's "active" — wins over the sweep.
        const thread = yield* projectionStore
          .getThread(command.threadId)
          .pipe(
            Effect.mapError(
              (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
            ),
          );
        if (
          thread.settledOverride !== null ||
          DateTime.toEpochMillis(thread.updatedAt) > DateTime.toEpochMillis(command.snapshotAt)
        ) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Thread ${command.threadId} changed before automatic settlement.`,
          });
        }
        yield* dispatchThreadMutation(
          {
            type: "thread.settle",
            commandId: command.commandId,
            threadId: command.threadId,
            ...(command.settledAt === undefined ? {} : { settledAt: command.settledAt }),
          },
          events,
          effects,
        );
        break;
      }
      case "thread.delete": {
        const projection = yield* projectionStore
          .getThreadRecords(
            command.threadId,
            [
              "runs",
              "attempts",
              "nodes",
              "runtimeRequests",
              "subagents",
              "providerSessions",
              "turnItems",
            ],
            { turnItemTypes: ["error"], turnItemStatuses: ["running"] },
          )
          .pipe(
            Effect.mapError(
              (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
            ),
          );
        const deletion = yield* mapDispatchError(command)(
          planThreadDeletion({
            command,
            projection,
            attachmentIds: yield* projectionStore
              .getThreadAttachmentIds(command.threadId)
              .pipe(mapDispatchError(command)),
            now: yield* DateTime.now,
            idAllocator,
          }),
        );
        return deletion;
      }
      case "thread.archive":
      case "thread.unarchive":
      case "thread.settle":
      case "thread.unsettle":
      case "thread.snooze":
      case "thread.unsnooze":
      case "thread.auto-settle.set":
      case "thread.pin":
      case "thread.unpin":
      case "thread.pin.reorder":
      case "thread.active.reorder":
      case "thread.mark-unread":
      case "thread.metadata.update":
      case "thread.pull-request.link":
      case "thread.pull-request.unlink":
      case "thread.pull-request-link.sync":
      case "thread.pull-request.watch":
      case "thread.pull-request.sync":
      case "thread.runtime-mode.set":
      case "thread.interaction-mode.set":
      case "thread.model-selection.set":
      case "provider.switch":
        yield* dispatchThreadMutation(command, events, effects);
        break;
      case "thread.pull-request-watch.sync":
        yield* dispatchPullRequestWatchSync(command, events, effects);
        break;
      case "thread.execution-pause":
        cancelUnsettledEffects = yield* dispatchExecutionPause(command, events);
        break;
      case "provider-session.detach":
        yield* dispatchProviderSessionDetach(command, events, effects);
        break;
      case "message.dispatch": {
        // The provider owns a native subagent's conversation, so a sent
        // message has nowhere to go. Answers to a subagent's questions never
        // target it either: adapters ask them on the top-level parent thread.
        const thread = yield* projectionStore
          .getThread(command.threadId)
          .pipe(
            Effect.mapError(
              (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
            ),
          );
        if (isProviderNativeSubagentThread(thread)) {
          return yield* new OrchestratorSubagentThreadReadOnlyError({
            commandId: command.commandId,
            threadId: command.threadId,
          });
        }
        const admitted = yield* dispatchMessage(command, events, effects);
        yield* recordStartedSubagentFollowup(admitted, events).pipe(mapDispatchError(command));
        break;
      }
      case "run.recover":
        cancelUnsettledEffects = yield* dispatchRunRecovery(command, events, effects);
        break;
      case "run.recover-now":
        advanceEffectIds = yield* dispatchRunRecoverNow(command, events);
        break;
      case "run.context-recover":
        yield* dispatchContextRecovery(command, events, effects);
        break;
      case "notification.delivery.accept":
        updateDelegatedCompletionOnlyRunId = yield* dispatchNotificationAccepted(command, events);
        break;
      case "prepared-run.release":
        yield* dispatchPreparedRunRelease(command, events, effects);
        break;
      case "prepared-run.progress":
        yield* dispatchPreparedRunProgress(command, events);
        break;
      case "prepared-run.fail":
        yield* dispatchPreparedRunFail(command, events);
        break;
      case "prepared-run.retry":
        yield* dispatchPreparedRunRetry(command, events);
        break;
      case "run.workspace-missing.retry": {
        const thread = yield* projectionStore.getThread(command.threadId).pipe(
          Effect.catchTag("ProjectionStoreThreadNotFoundError", () => Effect.succeed(null)),
          mapDispatchError(command),
        );
        if (thread !== null) yield* requeueWorkspaceMissingRun(command, thread, events);
        break;
      }
      case "message.steer-dispatch.begin": {
        const { messages } = yield* projectionStore
          .getThreadRecords(command.threadId, ["messages"], {
            messageIds: [command.messageId],
          })
          .pipe(mapDispatchError(command));
        const message = messages[0];
        if (
          message?.delivery !== "pending" ||
          message.runId !== command.runId ||
          (yield* projectionStore
            .isExecutionPaused(command.threadId)
            .pipe(mapDispatchError(command))) ||
          (yield* stopReachedRun(command, command.threadId, command.runId))
        )
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "The steer was cancelled before dispatch.",
          });
        yield* emit(
          events,
          command,
        )({
          type: "message.updated",
          threadId: command.threadId,
          runId: command.runId,
          occurredAt: yield* DateTime.now,
          payload: { ...message, steerDispatchStarted: true },
        });
        break;
      }
      case "message.rewrite.record": {
        const { messages, turnItems } = yield* projectionStore
          .getThreadRecords(command.threadId, ["messages", "turnItems"], {
            messageIds: [command.messageId],
            turnItemIds: [idAllocator.derive.userTurnItem({ messageId: command.messageId })],
          })
          .pipe(mapDispatchError(command));
        const message = messages[0];
        if (message === undefined || !awaitsRewrite(message)) break;
        const now = yield* DateTime.now;
        const emitEvent = emit(events, command);
        const rewritten = { ...rewrittenMessage(message, command), updatedAt: now };
        const target = {
          threadId: command.threadId,
          ...(message.runId === null ? {} : { runId: message.runId }),
          ...(message.nodeId === null ? {} : { nodeId: message.nodeId }),
          occurredAt: now,
        };
        yield* emitEvent({
          ...target,
          type: "message.updated",
          payload: { ...message, ...rewritten },
        });
        for (const item of turnItems)
          if (item.type === "user_message" && item.messageId === message.id)
            yield* emitEvent({
              ...target,
              type: "turn-item.updated",
              payload: { ...item, ...rewritten },
            });
        break;
      }
      case "message.delivery.update": {
        const now = yield* DateTime.now;
        yield* emit(
          events,
          command,
        )({
          type: "message.delivery.updated",
          threadId: command.threadId,
          occurredAt: now,
          payload: {
            messageId: command.messageId,
            delivery: command.delivery,
            ...(command.nativeItemRef === undefined
              ? {}
              : { nativeItemRef: command.nativeItemRef }),
          },
        });
        break;
      }
      case "runtime-request.respond":
        yield* dispatchRuntimeRequestRespond(command, events, effects);
        break;
      case "thread.user-input.dismiss":
        yield* dispatchThreadUserInputDismiss(command, events, effects);
        break;
      case "background.stop":
        yield* dispatchBackgroundStop(command, events, effects);
        break;
      case "background-task.settle":
        yield* dispatchBackgroundTaskSettle(command, events);
        break;
      case "subagent.settle":
        yield* settleNativeSubagent(command, events);
        break;
      case "subagent.stop":
        yield* dispatchSubagentStop(command, events, effects);
        break;
      case "run.interrupt":
        cancelUnsettledEffects = yield* dispatchRunInterrupt(command, events, effects);
        // Stop also stops every delegated task under the thread once it commits.
        if (command.holdQueue === true) {
          yield* Ref.update(effects, (existing) => [
            ...existing,
            {
              id: `effect:${command.commandId}:delegated-tasks.stop`,
              commandId: command.commandId,
              threadId: command.threadId,
              request: {
                type: "delegated-tasks.stop",
                ...(command.reason === undefined ? {} : { reason: command.reason }),
              },
            } satisfies PendingOrchestrationEffectV2,
          ]);
        }
        break;
      case "thread.stop":
        cancelUnsettledEffects = yield* dispatchThreadStop(command, events, effects);
        break;
      case "queued-message.promote-to-steer":
        yield* dispatchQueuedMessagePromoteToSteer(command, events, effects, liveTurnId);
        break;
      case "pending-steer.expire": {
        const projection = yield* getProjectionWithPendingEvents(command.threadId, events);
        const queued = projection.runs.find(
          (run) => run.id === command.runId && run.status === "queued",
        );
        if (!queued?.steerTargetRunId) break;
        const submitted = projection.runs.find((run) => run.id === queued.steerTargetRunId);
        const target =
          submitted &&
          isBlockingRun(submitted) &&
          inspectRunSteering(projection, submitted).type !== "completed"
            ? submitted
            : findLiveSteerReply(projection);
        if (!target) break; // The idle scheduler gives the existing steer priority.
        const steering = inspectRunSteering(projection, target);
        if (
          steering.type === "ready" &&
          steering.providerTurn &&
          !(yield* projectionStore
            .isExecutionPaused(command.threadId)
            .pipe(mapDispatchError(command))) &&
          !(yield* stopReachedRun(command, command.threadId, target.id))
        ) {
          yield* dispatchQueuedMessagePromoteToSteer(
            {
              type: "queued-message.promote-to-steer",
              commandId: command.commandId,
              threadId: command.threadId,
              queuedRunId: queued.id,
              targetRunId: target.id,
            },
            events,
            effects,
            steering.providerTurn.id,
          );
          break;
        }
        const opening = projection.messages.find(({ id }) => id === target.userMessageId);
        if (target.status === "starting" && opening && awaitsRewrite(opening)) {
          // Nothing is stuck: the message it follows waits for its Mods, and always goes on.
          const now = DateTime.toEpochMillis(yield* DateTime.now);
          const again = steerExpiry(command, queued.id, now);
          yield* Ref.update(effects, (existing) => [...existing, again]);
          break;
        }
        yield* cancelQueuedRun(command, events, queued, projection);
        break;
      }
      case "queue.wake":
        break;
      case "queue.resume": {
        const projection = yield* loadProjectionForCommand(
          command,
          ["runs", "turnItems", "providerSessions"],
          { turnItemTypes: ["error"] },
        );
        if (projection.thread.archivedAt !== null || projection.thread.deletedAt !== null) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Thread ${command.threadId} is not active.`,
          });
        }
        const sessionError =
          projection.providerSessions
            .filter(
              (session) => session.providerInstanceId === projection.thread.providerInstanceId,
            )
            .toSorted(
              (left, right) =>
                DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt),
            )[0]?.lastError ?? null;
        if (usageLimitBlockedRun(projection.runs, projection.turnItems, sessionError) !== null) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Continue the limited thread before resuming its queue.",
          });
        }
        const now = yield* DateTime.now;
        const queued = projection.runs.filter((run) => run.status === "queued");
        const positions = new Map<RunId, number>();
        if (command.runId !== undefined) {
          const first = queued.find((run) => run.id === command.runId);
          if (first === undefined) {
            return yield* new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause: `Run ${command.runId} is not queued.`,
            });
          }
          const order = {
            runs: queued,
            messages: (yield* loadProjectionForCommand(command, ["messages"], {
              messageRoles: ["user"],
            })).messages,
          };
          if (first.steerTargetRunId !== undefined || isRuntimeDeliveryRun(order, first))
            return yield* new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause: "Runtime deliveries cannot be selected from the user queue.",
            });
          const delivery = queuedRunsInDeliveryOrder(order);
          const completions = delivery.filter((run) =>
            order.messages.some(
              (message) =>
                message.id === run.userMessageId &&
                queuedMessageKind(message) === "delegated_completion",
            ),
          );
          [
            ...completions,
            first,
            ...delivery.filter((run) => run !== first && !completions.includes(run)),
          ].forEach((run, index) => positions.set(run.id, index + 1));
        }
        for (const run of queued) {
          yield* emit(
            events,
            command,
          )({
            type: "run.updated",
            threadId: command.threadId,
            runId: run.id,
            providerInstanceId: run.providerInstanceId,
            occurredAt: now,
            payload: {
              ...run,
              queueHeld: false,
              queuePosition: positions.get(run.id) ?? run.queuePosition,
            },
          });
        }
        if (queued.length === 0) {
          yield* emit(
            events,
            command,
          )({
            type: "thread.metadata-updated",
            threadId: command.threadId,
            occurredAt: now,
            payload: projection.thread,
          });
        }
        break;
      }
      case "queued-run.reorder":
        yield* dispatchQueuedRunReorder(command, events);
        break;
      case "queued-run.cancel":
      case "queued-run.cancel-internal":
        yield* dispatchQueuedRunCancel(command, events);
        break;
      case "queued-run.edit":
        yield* dispatchQueuedRunEdit(command, events);
        break;
      case "checkpoint.rollback":
        yield* dispatchCheckpointRollback(command, events, effects);
        break;
      case "checkpoint.rollback.fail":
        yield* dispatchCheckpointRollbackFail(command, events);
        break;
      case "thread.background-work.settle":
        yield* dispatchBackgroundWorkSettle(command, events, effects);
        break;
      case "thread.fork":
        yield* dispatchThreadFork(command, events);
        break;
      case "thread.merge_back":
        yield* dispatchThreadMergeBack(command, events);
        break;
      case "thread.clear_context":
        yield* dispatchThreadClearContext(command, events);
        break;
      case "thread.promote_side_chat":
        yield* dispatchPromoteSideChat(command, events);
        break;
      case "delegated_task.request":
        yield* dispatchDelegatedTaskRequest(command, events, effects);
        break;
      case "delegated_task.attention-changed": {
        const parent = yield* projectionStore
          .getThreadRecords(command.parentThreadId, ["subagents"], {
            subagentIds: [command.taskId],
          })
          .pipe(mapDispatchError(command));
        const task = parent.subagents[0];
        if (task === undefined) break;
        const now = yield* DateTime.now;
        yield* emit(
          events,
          command,
        )({
          type: "subagent.updated",
          threadId: command.parentThreadId,
          occurredAt: now,
          payload: { ...task, updatedAt: now },
        });
        break;
      }
      case "delegated_task.question-handoff": {
        const request = yield* projectionStore
          .getRuntimeRequest(command.threadId, command.requestId)
          .pipe(mapDispatchError(command));
        if (
          request?.kind !== "user_input" ||
          request.status !== "pending" ||
          request.questionHandoff !== undefined
        )
          break;
        const now = yield* DateTime.now;
        yield* emit(
          events,
          command,
        )({
          type: "runtime-request.updated",
          threadId: command.threadId,
          nodeId: request.nodeId,
          occurredAt: now,
          payload: {
            ...request,
            questionHandoff: { at: DateTime.formatIso(now), reason: command.reason },
          },
        });
        break;
      }
      case "delegated_task.question-wait": {
        const parent = yield* projectionStore
          .getThreadRecords(command.parentThreadId, ["runs"], { runIds: [command.parentRunId] })
          .pipe(mapDispatchError(command));
        const run = parent.runs.find((run) => run.id === command.parentRunId);
        if (run === undefined) break;
        const waits = (run.taskQuestionWaits ?? []).filter((id) => id !== command.waitId);
        const now = yield* DateTime.now;
        yield* emit(
          events,
          command,
        )({
          type: "run.updated",
          threadId: command.parentThreadId,
          runId: run.id,
          occurredAt: now,
          payload: {
            ...run,
            taskQuestionWaits: command.active ? [...waits, command.waitId] : waits,
          },
        });
        break;
      }
      case "delegated_task.question-delivery": {
        const parent = yield* projectionStore
          .getThreadRecords(command.parentThreadId, ["subagents"], {
            subagentIds: [command.taskId],
          })
          .pipe(mapDispatchError(command));
        const task = parent.subagents[0];
        if (
          task?.origin !== "app_owned" ||
          !task.unconfirmedQuestionIds?.includes(command.requestId)
        )
          break;
        if (command.outcome === "received") {
          const notices = yield* projectionStore
            .getThreadRecords(command.parentThreadId, ["runs"], { runStatuses: ["queued"] })
            .pipe(mapDispatchError(command));
          const queued = notices.runs.find(
            (run) =>
              run.userMessageId === questionNoticeId(command.parentThreadId, command.requestId),
          );
          if (queued !== undefined)
            yield* dispatchQueuedRunCancel(
              {
                type: "queued-run.cancel-internal",
                commandId: command.commandId,
                threadId: command.parentThreadId,
                runId: queued.id,
              },
              events,
            );
        }
        const now = yield* DateTime.now;
        yield* emit(
          events,
          command,
        )({
          type: "subagent.updated",
          threadId: command.parentThreadId,
          occurredAt: now,
          payload: {
            ...task,
            questionClaimRunIds:
              task.unconfirmedQuestionIds.length === 1 ? [] : task.questionClaimRunIds,
            unconfirmedQuestionIds: task.unconfirmedQuestionIds.filter(
              (id) => id !== command.requestId,
            ),
            receivedQuestionIds:
              command.outcome === "retry"
                ? (task.receivedQuestionIds ?? []).filter((id) => id !== command.requestId)
                : task.receivedQuestionIds,
            updatedAt: now,
          },
        });
        break;
      }
      case "delegated_task.question.receive": {
        const parent = yield* projectionStore
          .getThreadRecords(command.parentThreadId, ["subagents", "messages", "runs"], {
            subagentIds: [command.taskId],
            messageIds: [questionNoticeId(command.parentThreadId, command.requestId)],
            runStatuses: ["queued"],
          })
          .pipe(mapDispatchError(command));
        const task = parent.subagents.find(
          (task) => task.id === command.taskId && task.origin === "app_owned",
        );
        if (
          task?.childThreadId == null ||
          task.receivedQuestionIds?.includes(command.requestId) ||
          task.completionDelivery?.state === "disposed" ||
          parent.thread.archivedAt !== null ||
          parent.thread.deletedAt !== null
        )
          break;
        const request = yield* projectionStore
          .getRuntimeRequest(task.childThreadId, command.requestId)
          .pipe(mapDispatchError(command));
        if (request?.kind !== "user_input" || request.status !== "pending") break;
        const messageId = questionNoticeId(command.parentThreadId, command.requestId);
        const message = parent.messages.find((message) => message.id === messageId);
        const queued = parent.runs.find(
          (run) => run.userMessageId === messageId && run.status === "queued",
        );
        if (message !== undefined && queued === undefined) break;
        if (queued !== undefined && !command.awaitNativeReceipt)
          yield* dispatchQueuedRunCancel(
            {
              type: "queued-run.cancel-internal",
              commandId: command.commandId,
              threadId: command.parentThreadId,
              runId: queued.id,
            },
            events,
          );
        const now = yield* DateTime.now;
        yield* emit(
          events,
          command,
        )({
          type: "subagent.updated",
          threadId: command.parentThreadId,
          runId: command.parentRunId,
          occurredAt: now,
          payload: {
            ...task,
            receivedQuestionIds: [...(task.receivedQuestionIds ?? []), command.requestId],
            questionDeliveries: [
              ...(task.questionDeliveries ?? []).filter(
                (receipt) => receipt.requestId !== command.requestId,
              ),
              { requestId: command.requestId, runId: command.parentRunId },
            ],
            unconfirmedQuestionIds: command.awaitNativeReceipt
              ? [...(task.unconfirmedQuestionIds ?? []), command.requestId]
              : (task.unconfirmedQuestionIds ?? []),
            questionClaimRunIds: command.awaitNativeReceipt
              ? [...new Set([...(task.questionClaimRunIds ?? []), command.parentRunId])]
              : (task.questionClaimRunIds ?? []),
            updatedAt: now,
          },
        });
        break;
      }
      case "delegated_task.wake-policy":
        yield* dispatchDelegatedTaskWakePolicy(command, events);
        break;
      case "delegated_task.completion-delivery.acknowledge":
      case "delegated_task.completion-delivery.dispose":
        updateDelegatedCompletionOnlyRunId =
          yield* dispatchDelegatedTaskCompletionDeliveryResolution(command, events);
        break;
      case "thread.created.record":
        yield* dispatchCreatedThreadRecord(command, events);
        break;
      case "secret_request.record":
        yield* dispatchSecretRequestRecord(command, events);
        break;
      case "run.steps.update":
        yield* dispatchRunStepsUpdate(command, events);
        break;
      default:
        return yield* dispatchUnsupported(command);
    }
    const plannedEvents = yield* Ref.get(events);
    const message = admittedChatMessage(command, plannedEvents);
    const dismissals = message ? yield* messageQuestionDismissals(command.commandId, message) : [];
    const clearedRunIds = plannedEvents.flatMap((event) =>
      event.type === "run.updated" && event.payload.recovery === undefined
        ? [event.payload.id]
        : [],
    );
    const supersedesRecovery =
      command.type !== "run.recover" &&
      clearedRunIds.length > 0 &&
      (yield* projectionStore
        .getThreadRecords(commandThreadId(command), ["runs"], { runIds: clearedRunIds })
        .pipe(mapDispatchError(command))).runs.some((run) => run.recovery !== undefined);
    if (
      supersedesRecovery ||
      command.type === "thread.archive" ||
      command.type === "thread.stop" ||
      command.type === "run.interrupt"
    ) {
      cancelUnsettledEffects = {
        effectTypes: [
          ...new Set([
            ...(cancelUnsettledEffects?.effectTypes ?? []),
            "run.recover" as const,
            ...(command.type === "thread.stop" && command.delegatedConversation !== undefined
              ? ["provider-runtime.continue" as const]
              : []),
          ]),
        ],
        reason: cancelUnsettledEffects?.reason ?? "Recovery superseded by thread work.",
      };
    }
    return {
      events: dismissals.length ? [...dismissals, ...plannedEvents] : plannedEvents,
      effects: yield* Ref.get(effects),
      ...(cancelUnsettledEffects === undefined ? {} : { cancelUnsettledEffects }),
      ...(updateDelegatedCompletionOnlyRunId === undefined
        ? {}
        : { updateDelegatedCompletionOnlyRunId }),
      ...(advanceEffectIds === undefined ? {} : { advanceEffectIds }),
    };
  });

  const resumeQueueAfterCommand = Effect.fnUntraced(function* (
    command: OrchestrationV2ServerCommand,
    storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>,
  ) {
    if (command.type === "queue.resume")
      return yield* mapDispatchError(command)(
        startNextQueuedRun(command.threadId, {
          resumed: true,
          ...(command.runId === undefined ? {} : { selectedRunId: command.runId }),
        }),
      );
    if (
      command.type === "message.delivery.update" ||
      command.type === "queued-run.cancel-internal" ||
      command.type === "pending-steer.expire" ||
      command.type === "queue.wake" ||
      (command.type === "message.dispatch" &&
        (command.steerMiss !== undefined || command.steerTarget !== undefined))
    )
      return yield* mapDispatchError(command)(startNextQueuedRun(command.threadId));
    if (command.type !== "run.workspace-missing.retry") return;
    const requeued = storedEvents.find(
      ({ event }) => event.type === "run.updated" && event.payload.status === "queued",
    )?.event;
    if (requeued?.type === "run.updated")
      yield* mapDispatchError(command)(
        startNextQueuedRun(command.threadId, { expectedRunId: requeued.payload.id }),
      );
  });

  const dispatchWithReceiptEffect = Effect.fn("orchestrationV2.dispatch.withReceipt")(function* (
    command: OrchestrationV2ServerCommand,
    liveTurnId?: OrchestrationV2ProviderTurn["id"],
  ): Effect.fn.Return<OrchestratorV2DispatchResult, OrchestratorV2Error> {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.command_id": command.commandId,
      "orchestration_v2.command_type": command.type,
      "orchestration_v2.thread_id": commandThreadId(command),
    });

    const existingReceipt = yield* commandReceipts.getByCommandId(command.commandId).pipe(
      Effect.mapError(
        (cause) =>
          new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause,
          }),
      ),
    );

    if (Option.isSome(existingReceipt)) {
      const receipt = existingReceipt.value;
      // A receipt only proves this exact command was handled for its own
      // thread. Replaying it for a command aimed at another thread would
      // report success for work that never happened.
      const dispatchThreadId = commandThreadId(command);
      if (!canReplayCommandReceipt(receipt.threadId, dispatchThreadId)) {
        return yield* new OrchestratorCommandIdConflictError({
          commandId: command.commandId,
          commandType: command.type,
          receiptThreadId: receipt.threadId,
          commandThreadId: dispatchThreadId,
        });
      }
      if (receipt.status === "rejected") {
        return yield* new OrchestratorCommandPreviouslyRejectedError({
          commandId: command.commandId,
          commandType: command.type,
          detail: receipt.error ?? "Previously rejected.",
        });
      }
      const storedEvents = yield* eventSink.readByCommandId({ commandId: command.commandId }).pipe(
        Stream.runCollect,
        Effect.map((events): ReadonlyArray<OrchestrationV2StoredEvent> => Array.from(events)),
        Effect.mapError(
          (cause) =>
            new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause,
            }),
        ),
      );
      if (command.type === "runtime-request.respond" && command.responseFingerprint !== undefined) {
        const response = storedEvents.find(
          ({ event }) => event.type === "runtime-request.updated",
        )?.event;
        if (
          response?.type !== "runtime-request.updated" ||
          response.payload.id !== command.requestId ||
          response.payload.responseFingerprint !== command.responseFingerprint
        )
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            reason: "operation_conflict",
            cause: "Question operationId was reused with different arguments.",
          });
      }
      yield* resumeQueueAfterCommand(command, storedEvents);
      return {
        sequence: receipt.resultSequence,
        storedEvents,
      } satisfies OrchestratorV2DispatchResult;
    }

    const limit = yield* DispatchModeLimit;
    if (limit !== undefined) {
      const threadId =
        command.type === "thread.fork" ? command.sourceThreadId : commandThreadId(command);
      const shell = yield* projectionStore
        .getThreadShell(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
      const modes = command.type === "thread.create" ? command : shell;
      if (modes !== null) {
        const current = exceededDispatchModeLimit(limit, modes);
        const effective =
          command.type === "message.dispatch" ||
          command.type === "thread.interaction-mode.set" ||
          command.type === "thread.runtime-mode.set"
            ? exceededDispatchModeLimit(limit, {
                runtimeMode:
                  command.type === "thread.runtime-mode.set"
                    ? command.runtimeMode
                    : modes.runtimeMode,
                interactionMode:
                  command.type === "thread.runtime-mode.set"
                    ? modes.interactionMode
                    : (command.interactionMode ?? modes.interactionMode),
              })
            : undefined;
        const reason = current ?? effective;
        if (reason)
          return yield* new OrchestratorThreadAboveModeLimitError({
            commandId: command.commandId,
            threadId,
            reason,
          });
      }
    }

    // Accepted receipts replay first. A temporary workspace seal does not reject a stable
    // command permanently; a retry may execute once the same location transaction releases it.
    if (
      [
        "message.dispatch",
        "runtime-request.respond",
        "queued-message.promote-to-steer",
        "queue.resume",
        "prepared-run.release",
        "prepared-run.retry",
        "delegated_task.request",
        "provider.switch",
        "thread.model-selection.set",
        "checkpoint.rollback",
        "thread.fork",
        "thread.merge_back",
        "thread.clear_context",
        "thread.promote_side_chat",
        "thread.runtime-mode.set",
        "thread.interaction-mode.set",
      ].includes(command.type)
    ) {
      const target =
        command.type === "thread.fork" ? command.sourceThreadId : commandThreadId(command);
      const hold = yield* readExecutionHandoff(projectionStore, target).pipe(
        mapDispatchError(command),
      );
      if (hold)
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "The conversation is moving its execution workspace.",
        });
    }

    const plan = yield* dispatchOnce(command, liveTurnId).pipe(
      Effect.flatMap((planned) =>
        // A settle that finds the provider already ended everything, a stop
        // that finds nothing running, or a clear of a context that is already
        // clear has nothing to record. That is its expected outcome, not a failure.
        planned.events.length > 0 ||
        command.type === "delegated_task.attention-changed" ||
        command.type === "delegated_task.question-handoff" ||
        command.type === "delegated_task.question.receive" ||
        command.type === "delegated_task.question-delivery" ||
        (command.type === "message.dispatch" && command.delegatedQuestion !== undefined) ||
        command.type === "thread.background-work.settle" ||
        command.type === "thread.stop" ||
        command.type === "queue.wake" ||
        command.type === "message.rewrite.record" ||
        command.type === "pending-steer.expire" ||
        command.type === "run.interrupt" ||
        command.type === "thread.execution-pause" ||
        command.type === "thread.clear_context" ||
        command.type === "thread.promote_side_chat" ||
        command.type === "runtime-request.respond" ||
        command.type === "subagent.stop" ||
        command.type === "background.stop" ||
        command.type === "background-task.settle" ||
        command.type === "subagent.settle" ||
        command.type === "run.recover" ||
        command.type === "run.recover-now" ||
        command.type === "run.workspace-missing.retry"
          ? Effect.succeed(planned)
          : Effect.fail(
              new OrchestratorDispatchError({
                commandId: command.commandId,
                commandType: command.type,
                cause: "Command produced no domain events.",
              }),
            ),
      ),
      Effect.catch((cause) =>
        Effect.gen(function* () {
          // An unadmitted message never reached this Thread, so its identity stays free: the same
          // submission can ask again once the Host answers or the reason for the refusal is gone.
          if (
            cause._tag === "OrchestratorDispatchError" &&
            (cause.reason === "member_admission_unavailable" ||
              cause.reason === "member_admission_refused" ||
              cause.reason === "message_held")
          )
            return yield* cause;
          const rejectedAt = yield* DateTime.now;
          const receipt = yield* eventSink
            .commitRejectedCommand({
              commandId: command.commandId,
              threadId: commandThreadId(command),
              commandType: command.type,
              rejectedAt,
              error: cause instanceof Error ? cause.message : String(cause),
            })
            .pipe(
              Effect.mapError(
                (receiptCause) =>
                  new OrchestratorDispatchError({
                    commandId: command.commandId,
                    commandType: command.type,
                    cause: receiptCause,
                  }),
              ),
            );
          if (
            command.type === "queued-run.edit" &&
            receipt.status === "rejected" &&
            cause._tag === "OrchestratorDispatchError"
          ) {
            return yield* new OrchestratorCommandRejectedError({
              commandId: cause.commandId,
              commandType: cause.commandType,
              cause: cause.cause,
            });
          }
          return yield* cause;
        }),
      ),
    );

    // A foreground Run paused before Stop can resume with the same identity. Keep an empty
    // interrupt out of the receipt store so a later Stop still reaches that resumed Run.
    if (command.type === "run.interrupt" && plan.events.length === 0 && plan.effects.length === 0)
      return {
        sequence: yield* eventSink.latestSequence().pipe(mapDispatchError(command)),
        storedEvents: [],
      };

    const commitPromotion = yield* CommitSideChatPromotion;
    const acceptedAt = plan.events.at(-1)?.occurredAt ?? (yield* DateTime.now);
    const commit = eventSink
      .commitCommand({
        commandId: command.commandId,
        threadId: commandThreadId(command),
        commandType: command.type,
        acceptedAt,
        events: plan.events,
        effects: plan.effects,
        ...(plan.updateDelegatedCompletionOnlyRunId === undefined
          ? {}
          : { updateDelegatedCompletionOnlyRunId: plan.updateDelegatedCompletionOnlyRunId }),
        ...(plan.cancelUnsettledEffects === undefined
          ? {}
          : { cancelUnsettledEffects: plan.cancelUnsettledEffects }),
        ...(plan.advanceEffectIds === undefined ? {} : { advanceEffectIds: plan.advanceEffectIds }),
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause,
            }),
        ),
      );

    // Once the host detaches the Session, finish the Runtime change even if the request disconnects.
    const committed = yield* command.type === "thread.promote_side_chat" &&
    commitPromotion &&
    plan.events.length > 0
      ? commitPromotion.pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorDispatchError({
                commandId: command.commandId,
                commandType: command.type,
                cause: cause.message,
              }),
          ),
          Effect.andThen(commit),
          Effect.uninterruptible,
        )
      : commit;
    if (committed.receipt.status === "rejected") {
      return yield* new OrchestratorCommandPreviouslyRejectedError({
        commandId: command.commandId,
        commandType: command.type,
        detail: committed.receipt.error ?? "Previously rejected.",
      });
    }
    if (command.type === "thread.stop" && command.delegatedConversation !== undefined) {
      yield* finalizeAppOwnedSubagent(command.threadId).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not settle stopped delegated turns", {
            threadId: command.threadId,
            cause,
          }),
        ),
      );
    }
    yield* resumeQueueAfterCommand(command, committed.storedEvents);
    if (command.type === "notification.delivery.accept") {
      yield* mapDispatchError(command)(offerDelegatedCompletionDeliveries(command.threadId));
    }
    if (command.type === "delegated_task.wake-policy") {
      yield* mapDispatchError(command)(offerDelegatedCompletionDeliveries(command.parentThreadId));
    }

    return {
      sequence: committed.receipt.resultSequence,
      storedEvents: committed.storedEvents,
    } satisfies OrchestratorV2DispatchResult;
  });

  const dispatchWithReceipt = (command: OrchestrationV2ServerCommand) =>
    Effect.gen(function* () {
      const dispatch = threadDispatch.withLock(
        commandThreadId(command),
        dispatchWithReceiptEffect(command),
      );
      if (command.type === "thread.stop" && command.delegatedConversation !== undefined)
        return yield* threadDispatch.withLock(
          command.delegatedConversation.parentThreadId,
          dispatch,
        );
      // Fork capture and source rewind share one revision boundary. The target is new;
      // use the same source-before-child lock order as parent-owned commands.
      if (command.type === "thread.fork" && command.sourceThreadId !== command.targetThreadId)
        return yield* threadDispatch.withLock(command.sourceThreadId, dispatch);
      // A message in the root can resolve a handed question at any depth.
      // Serialize child answers, dismissals and handoffs with that root before
      // taking the usual parent and child locks.
      if (
        command.type === "runtime-request.respond" ||
        command.type === "thread.user-input.dismiss" ||
        command.type === "delegated_task.question-handoff" ||
        command.type === "thread.settle"
      ) {
        const { lineage } = yield* projectionStore
          .getThread(command.threadId)
          .pipe(mapDispatchError(command));
        if (
          lineage.relationshipToParent !== "subagent" ||
          lineage.rootThreadId === command.threadId
        )
          return yield* dispatch;
        const parent = lineage.parentThreadId;
        const childDispatch =
          command.type === "runtime-request.respond" &&
          parent !== null &&
          parent !== lineage.rootThreadId
            ? threadDispatch.withLock(parent, dispatch)
            : dispatch;
        return yield* threadDispatch.withLock(lineage.rootThreadId, childDispatch);
      }
      if (
        command.type !== "queue.resume" &&
        (command.type !== "message.dispatch" || !canRecordSubagentFollowup(command))
      )
        return yield* dispatch;
      const parentThreadId = yield* appOwnedSubagentParentThreadId(command.threadId).pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
        ),
      );
      // Follow-up intake and Stop serialize on the parent before taking the child lock.
      return yield* parentThreadId === undefined
        ? dispatch
        : threadDispatch.withLock(parentThreadId, dispatch);
    });

  const reactToRunEvent = <A, E, R>(
    reaction: string,
    stored: OrchestrationV2StoredEvent,
    effect: Effect.Effect<A, E, R>,
  ) =>
    Effect.exit(effect).pipe(
      Effect.flatMap((exit) =>
        Exit.isFailure(exit) ? Effect.fail(exit.cause) : Effect.succeed(exit.value),
      ),
      Effect.retry(($) =>
        $(Schedule.exponential("100 millis")).pipe(
          Schedule.upTo({ times: 3 }),
          Schedule.while(
            ({ input }) => !Cause.hasInterruptsOnly(input) && isTransientObservationFailure(input),
          ),
        ),
      ),
      Effect.catch((cause) => Effect.failCause(cause)),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning("Failed to react to V2 run event", {
              reaction,
              threadId: stored.event.threadId,
              sequence: stored.sequence,
              cause,
            }),
      ),
    );

  const finalizeParentTask = Effect.fnUntraced(function* (threadId: ThreadId) {
    const parentThreadId = yield* appOwnedSubagentParentThreadId(threadId);
    if (parentThreadId === undefined) return;
    yield* threadDispatch.withLock(parentThreadId, finalizeAppOwnedSubagent(threadId));
  });

  const handleTerminalRun = Effect.fnUntraced(function* (stored: OrchestrationV2StoredEvent) {
    if (stored.event.type !== "run.updated") return;
    const { threadId, payload: run } = stored.event;
    if (run.status === "completed" && run.contextRecovery?.phase === "compact") {
      yield* reactToRunEvent(
        "context-recovery",
        stored,
        dispatchWithReceipt({
          type: "run.context-recover",
          commandId: CommandId.make(`context-recovery:${run.contextRecovery.failedRunId}:retry`),
          threadId,
          failedRunId: run.contextRecovery.failedRunId,
          compactRunId: run.id,
        }),
      );
    }
    // Delegation holds parent before child. These reactions release each lock before
    // taking the next, and no failed reaction may suppress an independent handoff.
    yield* reactToRunEvent(
      "completion-delivery",
      stored,
      threadDispatch.withLock(threadId, finalizeDelegatedCompletionDelivery(threadId, run.id)),
    );
    yield* reactToRunEvent("parent-finalization", stored, finalizeParentTask(threadId));
    yield* reactToRunEvent(
      "queued-run",
      stored,
      withQueuedRunStartLock(
        threadId,
        startNextQueuedRun(threadId, {
          endedRunId: run.id,
          ...(run.status === "failed" ? { failedRunId: run.id } : {}),
        }),
      ),
    );
  });

  const recoveryEventsAfterSequence = yield* eventSink.latestSequence().pipe(Effect.orDie);
  yield* eventSink
    .stream({ afterSequence: recoveryEventsAfterSequence, eventType: "run.updated" })
    .pipe(
      Stream.filter(
        (stored) =>
          stored.event.type === "run.updated" &&
          (stored.event.payload.status === "running" || stored.event.payload.status === "starting"),
      ),
      Stream.runForEach((stored) =>
        Effect.gen(function* () {
          const parentId = yield* appOwnedSubagentParentThreadId(stored.event.threadId);
          if (parentId !== undefined)
            yield* threadDispatch.withLock(
              parentId,
              syncAppOwnedSubagentRecovery(stored.event.threadId),
            );
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not update delegated recovery", { cause }),
          ),
        ),
      ),
      Effect.forkScoped,
    );

  // A running Run alone is not steerable. Observe the committed root provider Turn
  // so initial starts, replacement Attempts and recovery all use the same signal.
  yield* eventSink
    .stream({ afterSequence: recoveryEventsAfterSequence, eventType: "provider-turn.updated" })
    .pipe(
      Stream.runForEach((stored) => {
        const { event } = stored;
        if (
          event.type !== "provider-turn.updated" ||
          event.payload.status !== "running" ||
          event.runId == null ||
          event.payload.runAttemptId === null
        )
          return Effect.void;
        const { threadId, runId, payload: turn } = event;
        return reactToRunEvent(
          "queued-steer",
          stored,
          threadDispatch.withLock(
            threadId,
            Effect.gen(function* () {
              const { runs } = yield* projectionStore.getThreadRecords(threadId, ["runs"], {
                runStatuses: ["queued", "running"],
              });
              const pending = runs.filter(
                (run) =>
                  run.status === "queued" &&
                  run.queueHeld !== true &&
                  run.steerTargetRunId !== undefined &&
                  !runs.some(
                    (active) =>
                      active.status === "running" &&
                      active.id === run.steerTargetRunId &&
                      active.id !== runId,
                  ),
              );
              // Notices that arrived while this Run was starting, or between its Turns,
              // join the Turn that is now live, unless the person held them or this Turn
              // already declined them. Person messages are never promoted here, so a
              // person's queued Run needs no message read.
              const waiting = runs.filter(
                (run) =>
                  run.status === "queued" &&
                  run.queueHeld !== true &&
                  run.steerTargetRunId === undefined &&
                  run.startedByPerson !== true &&
                  run.declinedProviderTurnId !== turn.id,
              );
              if (pending.length === 0 && waiting.length === 0) return;
              const target = runs.find((run) => run.id === runId);
              if (
                target?.status !== "running" ||
                target.activeAttemptId !== turn.runAttemptId ||
                target.rootNodeId !== turn.nodeId ||
                (yield* projectionStore.isExecutionPaused(threadId))
              )
                return;
              const { messages } = yield* projectionStore.getThreadRecords(threadId, ["messages"], {
                messageIds: [...pending, ...(waiting.length === 0 ? [] : [...waiting, target])].map(
                  (run) => run.userMessageId,
                ),
              });
              for (const queuedRun of queuedRunsInDeliveryOrder({ runs: pending, messages })) {
                const command = {
                  type: "queued-message.promote-to-steer",
                  commandId: CommandId.make(`command:queued-steer:${queuedRun.id}:${turn.id}`),
                  threadId,
                  queuedRunId: queuedRun.id,
                  targetRunId: runId,
                } as const;
                const result = yield* dispatchWithReceiptEffect(command, turn.id).pipe(
                  Effect.result,
                );
                if (result._tag === "Failure") {
                  if (result.failure._tag !== "OrchestratorCommandPreviouslyRejectedError")
                    yield* Effect.logWarning("Queued message could not steer the Turn", {
                      threadId,
                      runId,
                      queuedRunId: queuedRun.id,
                      cause: result.failure,
                    });
                  const current = yield* projectionStore.getProviderControlContext(threadId, {
                    providerTurnId: turn.id,
                    providerThreadId: turn.providerThreadId,
                  });
                  if (
                    current.providerTurn?.status === "running" &&
                    current.run?.status === "running"
                  )
                    yield* dispatchWithReceiptEffect({
                      type: "queued-run.cancel-internal",
                      commandId: CommandId.make(`command:refused-steer:${queuedRun.id}`),
                      threadId,
                      runId: queuedRun.id,
                    }).pipe(Effect.ignore);
                  continue;
                }
                // Interrupt-and-restart replaces the live Attempt. Its new Turn
                // will offer the remaining queued steers in the same order.
                if (
                  result.success.storedEvents.some(
                    ({ event }) =>
                      event.type === "run.updated" &&
                      event.payload.id === runId &&
                      event.payload.status === "starting",
                  )
                )
                  return;
              }
              const notices = queuedRunsInDeliveryOrder({ runs: waiting, messages }).filter(
                (run) => {
                  const message = messages.find(({ id }) => id === run.userMessageId);
                  return message !== undefined && joinsRunningReply(message);
                },
              );
              if (notices.length === 0) return;
              const live = yield* projectionStore.getThreadRecords(
                threadId,
                ["providerThreads", "providerTurns"],
                {
                  providerThreadIds: [turn.providerThreadId],
                  providerTurnAttemptIds: turn.runAttemptId === null ? [] : [turn.runAttemptId],
                },
              );
              const entry = yield* noticeEntryTurn(threadId, {
                runs: [target],
                messages,
                providerThreads: live.providerThreads,
                providerTurns: live.providerTurns,
              });
              if (entry?.providerTurn.id !== turn.id) return;
              for (const queuedRun of notices) {
                // A notice this Turn cannot take keeps its place in the queue.
                yield* dispatchWithReceiptEffect(
                  {
                    type: "queued-message.promote-to-steer",
                    commandId: CommandId.make(`command:queued-notice:${queuedRun.id}:${turn.id}`),
                    threadId,
                    queuedRunId: queuedRun.id,
                    targetRunId: runId,
                  },
                  turn.id,
                ).pipe(
                  Effect.catch((cause) =>
                    cause._tag === "OrchestratorCommandPreviouslyRejectedError"
                      ? Effect.void
                      : Effect.logInfo("A waiting notice stays queued behind the Turn", {
                          threadId,
                          runId,
                          queuedRunId: queuedRun.id,
                          cause,
                        }),
                  ),
                );
              }
            }),
          ),
        );
      }),
      Effect.forkScoped,
    );

  // A Run can end before its delegated work or native background tasks do.
  // Recheck when that work changes, even if the child never runs another turn.
  // Runless native records carry imported history or Workflow member state.
  for (const eventType of ["subagent.updated", "provider-thread.updated"] as const) {
    yield* eventSink.stream({ afterSequence: recoveryEventsAfterSequence, eventType }).pipe(
      Stream.filter(({ event }) =>
        event.type === "subagent.updated"
          ? (event.payload.origin === "app_owned" || event.payload.runId !== null) &&
            (isTerminalDelegatedTaskStatus(event.payload.status) || event.payload.status === "idle")
          : event.type === "provider-thread.updated" && event.backgroundTasksOnly === true,
      ),
      Stream.runForEach((stored) =>
        reactToRunEvent(
          "delegated-work-settlement",
          stored,
          finalizeParentTask(stored.event.threadId),
        ),
      ),
      Effect.forkScoped,
    );
  }

  // Historical terminal events are already represented by the projections
  // below. Replaying the full event table on every server start delays live
  // queue promotion in proportion to the lifetime size of the database.
  const terminalEventsAfterSequence = yield* eventSink.latestSequence().pipe(Effect.orDie);
  // Queue promotion can wait on a provider or a thread lock. Subscribe to run
  // updates before buffering so that wait never retains unrelated tool bodies.
  yield* eventSink
    .stream({ afterSequence: terminalEventsAfterSequence, eventType: "run.updated" })
    .pipe(
      Stream.filter(
        (stored) =>
          stored.event.type === "run.updated" &&
          !String(stored.commandId).startsWith("command:runtime-reconcile:") &&
          (stored.event.payload.status === "completed" ||
            stored.event.payload.status === "interrupted" ||
            stored.event.payload.status === "failed" ||
            stored.event.payload.status === "cancelled" ||
            stored.event.payload.status === "rolled_back"),
      ),
      Stream.runForEach(handleTerminalRun),
      Effect.forkScoped,
    );

  // Resume durable maintenance only after restart reconciliation, before the effect worker.
  const recoverContextRequests = Effect.gen(function* () {
    for (const threadId of yield* projectionStore.getRecoveryThreadIds("context-recoveries")) {
      const records = yield* projectionStore.getThreadRecords(threadId, ["runs"], {
        runOrder: "desc",
        runLimit: 1,
      });
      const run = records.runs[0];
      if (run?.status !== "completed" || run.contextRecovery?.phase !== "compact") continue;
      yield* dispatchWithReceipt({
        type: "run.context-recover",
        threadId,
        failedRunId: run.contextRecovery.failedRunId,
        compactRunId: run.id,
        commandId: CommandId.make(`context-recovery:${run.contextRecovery.failedRunId}:retry`),
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not recover compacted request", { threadId, cause }),
        ),
      );
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not inspect pending context recovery", { cause }),
    ),
  );

  // Indexed unresolved-task and open-delivery candidates keep each repair pass
  // proportional to unfinished work. Startup and live signals share one sweep.
  const delegatedRecoveryPermit = yield* Semaphore.make(1);
  const recoverDelegatedTasks = delegatedRecoveryPermit.withPermit(
    Effect.gen(function* () {
      yield* projectionStore.getRecoveryThreadIds("subagent-results").pipe(
        Effect.flatMap((threadIds) =>
          Effect.forEach(
            threadIds,
            (threadId) =>
              Effect.gen(function* () {
                const thread = yield* projectionStore.getThreadShell(threadId);
                const parentThreadId = thread?.lineage.parentThreadId;
                if (parentThreadId === undefined || parentThreadId === null) return;
                yield* threadDispatch.withLock(parentThreadId, finalizeAppOwnedSubagent(threadId));
              }).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("Failed to recover terminal app-owned subagent", {
                    childThreadId: threadId,
                    cause,
                  }),
                ),
              ),
            { concurrency: 8, discard: true },
          ),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("Failed to inspect app-owned subagents during recovery", {
            cause,
          }),
        ),
      );
      yield* projectionStore.getRecoveryThreadIds("delegated-completions").pipe(
        Effect.flatMap((threadIds) =>
          Effect.forEach(
            threadIds,
            (threadId) =>
              threadDispatch
                .withLock(
                  threadId,
                  Effect.gen(function* () {
                    // Only open cohorts can own an unsettled delivery; each names its message.
                    const open = yield* projectionStore.getThreadRecords(threadId, ["runs"], {
                      runOpenDelivery: true,
                    });
                    let finalized = false;
                    for (const parentRun of open.runs) {
                      const delivery = parentRun.delegatedCompletion?.delivery;
                      if (delivery === null || delivery === undefined) continue;
                      const records = yield* readCompletionDeliveryRecords(threadId, parentRun);
                      const deliveryRun = completionDeliveryRun(records, delivery);
                      if (
                        deliveryRun === undefined ||
                        deliveryRun.userMessageId !== delivery.messageId ||
                        delegatedTaskTerminalStatus(deliveryRun.status) === null
                      )
                        continue;
                      yield* finalizeDelegatedCompletionDelivery(threadId, deliveryRun.id);
                      finalized = true;
                    }
                    const refreshed = finalized
                      ? yield* projectionStore.getThreadRecords(threadId, ["runs"], {
                          runOpenDelivery: true,
                        })
                      : open;
                    for (const run of refreshed.runs) {
                      yield* offerDelegatedCompletionDelivery(threadId, run.id);
                    }
                  }),
                )
                .pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning("Failed to recover delegated completion delivery", {
                      threadId,
                      cause,
                    }),
                  ),
                ),
            { concurrency: 8, discard: true },
          ),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("Failed to inspect delegated completion delivery during recovery", {
            cause,
          }),
        ),
      );
    }),
  );

  yield* forkParked(
    Effect.sleep("1 minute").pipe(Effect.andThen(recoverDelegatedTasks), Effect.forever),
  );
  const delegatedSignalsAfterSequence = yield* eventSink.latestSequence().pipe(Effect.orDie);
  yield* forkParked(
    eventSink
      .stream({
        afterSequence: delegatedSignalsAfterSequence,
        eventType: "provider-session.updated",
      })
      .pipe(
        Stream.filter(
          ({ event }) =>
            event.type === "provider-session.updated" &&
            (event.payload.status === "error" || event.payload.status === "stopped"),
        ),
        Stream.runForEach(() => recoverDelegatedTasks),
        Effect.catchCause((cause) =>
          Effect.logWarning("Delegated task recovery signals failed", { cause }),
        ),
      ),
  );

  const getDelegatedTaskResultRun = (childThreadId: ThreadId, taskId: NodeId) =>
    Effect.gen(function* () {
      const child = yield* projectionStore.getThreadRecords(
        childThreadId,
        ["runs", "messages", "subagents"],
        { messageRoles: ["user"], taskLifecycleInputs: true },
      );
      return yield* taskResultRun(child, taskId);
    }).pipe(
      Effect.mapError(
        (cause) => new OrchestratorProjectionError({ threadId: childThreadId, cause }),
      ),
    );

  const recoverDelegatedTask = (threadId: ThreadId, sourceRunId: RunId) =>
    Effect.gen(function* () {
      const parentThreadId = yield* appOwnedSubagentParentThreadId(threadId);
      if (parentThreadId === undefined) return;
      yield* threadDispatch.withLock(
        parentThreadId,
        finalizeAppOwnedSubagent(threadId, { settledContinuationOf: sourceRunId }),
      );
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to recover delegated task after restart", {
          childThreadId: threadId,
          cause,
        }),
      ),
    );

  const shellProjectionError = (cause: unknown) =>
    new OrchestratorProjectionError({ threadId: ThreadId.make("thread:shell"), cause });

  return OrchestratorV2.of({
    resumeThreadQueue: (threadId) =>
      withQueuedRunStartLock(threadId, startNextQueuedRun(threadId)).pipe(
        mapDispatchError({
          commandId: CommandId.make(`queue:${threadId}`),
          threadId,
          type: "queue.resume",
        }),
      ),
    resumeQueuedRuns,
    recoverDelegatedTasks,
    recoverContextRequests,
    recoverDelegatedTask,
    settleDelegatedTask: (childThreadId) =>
      finalizeParentTask(childThreadId).pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: childThreadId, cause }),
        ),
      ),
    getDelegatedTaskResultRun,
    dispatch: dispatchWithReceipt,
    searchThreadStream: (input) =>
      projectionStore
        .searchThreadStream(input)
        .pipe(
          Stream.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: input.threadId, cause }),
          ),
        ),
    searchThread: (input) =>
      projectionStore
        .searchThread(input)
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: input.threadId, cause }),
          ),
        ),
    getThreadHistoryPage: (threadId, cursor, throughEntryId, conversationOnly) =>
      projectionStore
        .getThreadHistoryPage(threadId, cursor, throughEntryId, conversationOnly)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getTimelinePage: (threadId, options) =>
      projectionStore
        .getTimelinePage(threadId, options)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getTimelineMetadataPage: (threadId, options) =>
      projectionStore
        .getTimelineMetadataPage(threadId, options)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getVisibleTurnItem: (input) =>
      projectionStore
        .getVisibleTurnItem(input)
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: input.threadId, cause }),
          ),
        ),
    getVisibleTurnItemRecord: (input) =>
      projectionStore
        .getVisibleTurnItemRecord(input)
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: input.threadId, cause }),
          ),
        ),
    getMessageCount: (threadId) =>
      projectionStore
        .getMessageCount(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getTurnItem: (input) =>
      projectionStore
        .getTurnItem(input)
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: input.threadId, cause }),
          ),
        ),
    getRuntimeResponseContext: (threadId, requestId) =>
      projectionStore
        .getRuntimeResponseContext(threadId, requestId)
        .pipe(Effect.mapError(() => new OrchestratorProjectionError({ threadId }))),
    getRunningTurnContext: (threadId) =>
      projectionStore
        .getRunningTurnContext(threadId)
        .pipe(Effect.mapError(() => new OrchestratorProjectionError({ threadId }))),
    getThreadRecords: (threadId, fields, filter) =>
      projectionStore
        .getThreadRecords(threadId, fields, filter)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getThreadProjection: (threadId) =>
      projectionStore
        .getThreadProjection(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getThreadForkSource: (threadId, runId) =>
      readSourcePointRun(
        threadId,
        runId === undefined ? { type: "latest_stable" } : { type: "run", runId },
        "fork",
      ).pipe(
        Effect.map((run) =>
          run !== undefined && isForkableSourceRunStatus(run.status) ? run.id : null,
        ),
      ),
    getCheckpointContext: (threadId) =>
      projectionStore
        .getCheckpointContext(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getThreadSnapshot: (threadId) =>
      projectionStore
        .getThreadSnapshot(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getThreadSnapshotWindow: (threadId, options) =>
      projectionStore
        .getThreadSnapshotWindow(threadId, options)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getShellSnapshot: (options) =>
      projectionStore.getShellSnapshot(options).pipe(Effect.mapError(shellProjectionError)),
    readShellSnapshot: (options) =>
      projectionStore
        .readShellSnapshot(options)
        .pipe(
          Effect.mapError(shellProjectionError),
          Effect.map(Effect.mapError(shellProjectionError)),
        ),
    getReceipt: commandReceipts.getByCommandId,
    getThreadCounts: (threadId) =>
      projectionStore.getThreadCounts(threadId).pipe(Effect.mapError(shellProjectionError)),
    getTaskOwner: (taskId) =>
      projectionStore.getTaskOwner(taskId).pipe(Effect.mapError(shellProjectionError)),
    getThreadShell: (threadId) =>
      projectionStore
        .getThreadShell(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getThreadEventSequence: (threadId) =>
      eventSink
        .latestSequence({ threadId })
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    streamStoredEvents: eventSink.stream().pipe(
      Stream.mapError(
        (cause) =>
          new OrchestratorDomainEventStreamError({
            cause,
          }),
      ),
    ),
    streamStoredEventsFrom: (input) =>
      eventSink.stream({ ...input, bounded: true }).pipe(
        Stream.mapError(
          (cause) =>
            new OrchestratorDomainEventStreamError({
              cause,
            }),
        ),
      ),
    // Live tail only. eventSink.stream() with no cursor replays the whole
    // store from genesis first; domain-event subscribers (the awareness relay)
    // react to new activity, and startup replay made them grind through the
    // entire event history doing per-event work after every boot.
    streamDomainEvents: Stream.unwrap(
      eventSink
        .latestSequence()
        .pipe(Effect.map((latest) => eventSink.stream({ afterSequence: latest }))),
    ).pipe(
      Stream.map((stored) => stored.event),
      Stream.mapError(
        (cause) =>
          new OrchestratorDomainEventStreamError({
            cause,
          }),
      ),
    ),
  });
});

export const layer: Layer.Layer<
  OrchestratorV2,
  never,
  | CheckpointServiceV2
  | FileSystem.FileSystem
  | Path.Path
  | ServerConfig.ServerConfig
  | CommandPolicyV2
  | CommandReceiptStoreV2
  | ContextHandoffServiceV2
  | EffectOutbox.EffectOutboxV2
  | EventSinkV2
  | IdAllocator.IdAllocatorV2
  | ProjectStore.ProjectStoreV2
  | ProviderAdapterRegistryV2
  | ProviderSessionManagerV2
  | ProviderSwitchServiceV2
  | ProjectionStoreV2
  | RuntimePolicyV2
  | ServerSettings.ServerSettingsService
  | ThreadForkServiceV2
> = Layer.effect(OrchestratorV2, makeOrchestrator()).pipe(
  Layer.provide(ThreadCommandExecutor.layer),
);
