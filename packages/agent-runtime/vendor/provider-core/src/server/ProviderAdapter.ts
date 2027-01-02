import { encodedBytes } from "@nodex/runtime-shared/BoundedQueue";
import path from "node:path";
import type { OrchestrationV2HistoricalMessage } from "@nodex/runtime-contracts";
import {
  ChatAttachment,
  CheckpointId,
  MessageId,
  ModelSelection,
  NodeId,
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2MessageDeliveryReceipt,
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProviderSession,
  OrchestrationV2PlanArtifact,
  type OrchestrationV2PendingBackgroundTask,
  OrchestrationV2ProviderCapabilities,
  OrchestrationV2ProviderFailure,
  OrchestrationV2ProviderRetry,
  OrchestrationV2ProviderGoal,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2Subagent,
  OrchestrationV2SystemPrompt,
  OrchestrationV2TurnItem,
  ProviderApprovalDecision,
  ProviderInteractionMode,
  ProviderDriverKind,
  ProviderInstanceId,
  NonNegativeInt,
  PositiveInt,
  ProviderUserInputAnswers,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RuntimeMode,
  RuntimeRequestId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@nodex/runtime-contracts";
import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import type * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type * as Stream from "effect/Stream";

import type {
  ProviderSelectionTransitionInput,
  ProviderSelectionTransitionPlan,
} from "./selectionTransition.ts";

export const ProviderAdapterV2RuntimePolicy = Schema.Struct({
  runtimeMode: RuntimeMode,
  maxRuntimeMode: Schema.optional(RuntimeMode),
  interactionMode: ProviderInteractionMode,
  cwd: Schema.NullOr(Schema.String),

  reasoningEffort: Schema.optional(Schema.String),
  /** The chat's own system prompt. Absent is the standard prompt. */
  systemPrompt: Schema.optional(OrchestrationV2SystemPrompt),
});
export type ProviderAdapterV2RuntimePolicy = typeof ProviderAdapterV2RuntimePolicy.Type;

export const ProviderAdapterV2TurnMessage = Schema.Struct({
  skillInvocations: OrchestrationV2ConversationMessage.fields.skillInvocations,
  messageId: MessageId,
  text: Schema.String,
  attachments: Schema.Array(ChatAttachment),
  createdBy: OrchestrationV2ConversationMessage.fields.createdBy,
  creationSource: OrchestrationV2ConversationMessage.fields.creationSource,
  scheduledTaskId: OrchestrationV2ConversationMessage.fields.scheduledTaskId,
  senderThreadId: OrchestrationV2ConversationMessage.fields.senderThreadId,
  /**
   * Set when the message is a Nodex notice: an event the Agent could not see for itself.
   * Adapters deliver it through their native non-user channel instead of as the person's words.
   */
  notice: Schema.optional(
    Schema.Struct({
      source: Schema.Literals(["delegated_task", "wait", "followed_thread", "command"]),
    }),
  ),
});
export type ProviderAdapterV2TurnMessage = typeof ProviderAdapterV2TurnMessage.Type;
export type ProviderAdapterV2NoticeSource = NonNullable<
  ProviderAdapterV2TurnMessage["notice"]
>["source"];
/**
 * A message whose native delivery Nodex has not confirmed, with the turn-message fields an
 * adapter rebuilds what it sent for it from, so resume can recognize it in native history.
 */
export type ProviderAdapterV2PendingDelivery = Pick<
  ProviderAdapterV2TurnMessage,
  "messageId" | "text" | "attachments" | "notice"
>;

export const ProviderAdapterV2SessionStatus = Schema.Literals([
  "starting",
  "ready",
  "running",
  "waiting",
  "stopped",
  "error",
]);
export type ProviderAdapterV2SessionStatus = typeof ProviderAdapterV2SessionStatus.Type;

export const ProviderAdapterV2ModelRequestTokens = Schema.Struct({
  /** Input the model read for the first time, outside its cache. */
  uncachedInput: NonNegativeInt,
  cachedInput: NonNegativeInt,
  cacheCreation: NonNegativeInt,
  /** Includes reasoning. */
  output: NonNegativeInt,
  reasoning: NonNegativeInt,
});
export type ProviderAdapterV2ModelRequestTokens = typeof ProviderAdapterV2ModelRequestTokens.Type;

/** What one model request processed and, where the adapter saw its answer arrive, when. */
export const ProviderAdapterV2ModelRequest = Schema.Struct({
  /** Names the request within its provider turn; reporting it again replaces what it said. */
  key: Schema.String,
  /**
   * `remainder` carries tokens the Agent counted beyond the requests it showed, such as a
   * subagent's full output. It adds to the totals and is not a request.
   */
  kind: Schema.Literals(["request", "remainder"]),
  /** Made by a subagent without turns of its own, and so recorded under the turn it works for. */
  subagent: Schema.Boolean,
  model: Schema.String,
  speed: Schema.Literals(["standard", "fast", "ultrafast"]),
  tokens: ProviderAdapterV2ModelRequestTokens,
  /** False while the Agent has told only part of the answer's tokens. */
  complete: Schema.Boolean,
  /** Null when the adapter saw the answer only once it was whole. */
  timing: Schema.NullOr(
    Schema.Struct({
      startedAt: Schema.DateTimeUtc,
      firstOutputAt: Schema.NullOr(Schema.DateTimeUtc),
    }),
  ),
  completedAt: Schema.DateTimeUtc,
});
export type ProviderAdapterV2ModelRequest = typeof ProviderAdapterV2ModelRequest.Type;

/**
 * The reply that a subagent works for, told with everything about that subagent. Its own row names
 * one only in the chat itself: what a subagent starts is listed in a conversation without replies.
 */
const SubagentSource = { sourceRunId: Schema.optional(RunId) };

export const ProviderAdapterV2Event = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("app_thread.created"),
    driver: ProviderDriverKind,
    appThread: OrchestrationV2AppThread,
  }),
  Schema.Struct({
    type: Schema.Literal("provider_session.updated"),
    driver: ProviderDriverKind,
    providerSession: OrchestrationV2ProviderSession,
  }),
  Schema.Struct({
    type: Schema.Literal("provider_thread.updated"),
    driver: ProviderDriverKind,
    providerThread: OrchestrationV2ProviderThread,
    /**
     * Set when the provider rewound its own conversation outside Nodex, for
     * example a Pi extension moving the session-tree leaf back. Lists every
     * native turn id still on the active branch; the ingestor rolls back
     * earlier runs whose turns fell off it.
     */
    retainedNativeTurnIds: Schema.optional(Schema.Array(Schema.String)),
  }),
  Schema.Struct({
    type: Schema.Literal("provider_turn.updated"),
    driver: ProviderDriverKind,
    threadId: Schema.optional(ThreadId),
    providerTurn: OrchestrationV2ProviderTurn,
  }),
  Schema.Struct({
    type: Schema.Literal("node.updated"),
    driver: ProviderDriverKind,
    node: OrchestrationV2ExecutionNode,
    ...SubagentSource,
  }),
  Schema.Struct({
    type: Schema.Literal("subagent.updated"),
    driver: ProviderDriverKind,
    subagent: OrchestrationV2Subagent,
    ...SubagentSource,
    /** New member threads that must exist as soon as the coordinator names them. */
    workflowMemberThreads: Schema.optional(Schema.Array(OrchestrationV2AppThread)),
  }),
  Schema.Struct({
    type: Schema.Literal("message.updated"),
    driver: ProviderDriverKind,
    message: OrchestrationV2ConversationMessage,
  }),
  Schema.Struct({
    type: Schema.Literal("message.delivery.updated"),
    driver: ProviderDriverKind,
    threadId: ThreadId,
    ...OrchestrationV2MessageDeliveryReceipt.fields,
  }),
  Schema.Struct({
    type: Schema.Literal("turn_item.updated"),
    driver: ProviderDriverKind,
    turnItem: OrchestrationV2TurnItem,
    ...SubagentSource,
    // Native streams can vouch for this suffix without re-reading the accumulated item.
    textAppend: Schema.optional(Schema.Struct({ offset: Schema.Int, text: Schema.String })),
  }),
  Schema.Struct({
    type: Schema.Literal("runtime_request.updated"),
    driver: ProviderDriverKind,
    threadId: Schema.optional(ThreadId),
    /** Can be answered as soon as it is recorded, so a new request's node and card go first. */
    runtimeRequest: OrchestrationV2RuntimeRequest,
  }),
  Schema.Struct({
    type: Schema.Literal("plan.updated"),
    driver: ProviderDriverKind,
    plan: OrchestrationV2PlanArtifact,
  }),
  /** A measurement beside the conversation: it is recorded once and never changes the turn. */
  Schema.Struct({
    type: Schema.Literal("model_request.reported"),
    driver: ProviderDriverKind,
    /** The conversation that made the request. */
    threadId: ThreadId,
    providerTurnId: ProviderTurnId,
    /** The turn of the reply it served; the same as `providerTurnId` outside a subagent. */
    rootProviderTurnId: ProviderTurnId,
    request: ProviderAdapterV2ModelRequest,
  }),
  Schema.Struct({
    type: Schema.Literal("turn.terminal"),
    driver: ProviderDriverKind,
    providerThreadId: ProviderThreadId,
    providerTurnId: ProviderTurnId,
    runOrdinal: PositiveInt,
    status: Schema.Literals(["completed", "interrupted", "cancelled"]),
    failure: Schema.Null,
    threadDisposition: Schema.Literals(["reusable", "broken"]),
  }),
  Schema.Struct({
    type: Schema.Literal("turn.terminal"),
    driver: ProviderDriverKind,
    providerThreadId: ProviderThreadId,
    providerTurnId: ProviderTurnId,
    runOrdinal: PositiveInt,
    failureItemOrdinal: PositiveInt,
    status: Schema.Literal("failed"),
    failure: OrchestrationV2ProviderFailure,
    retry: Schema.optional(OrchestrationV2ProviderRetry),
    retryStartedAt: Schema.optional(Schema.DateTimeUtc),
    threadDisposition: Schema.Literals(["reusable", "broken"]),
  }),
]);
export type ProviderAdapterV2Event = typeof ProviderAdapterV2Event.Type;

/** Only the coordinator's own referenced subagent children can travel with its update. */
export function workflowMemberThreads(
  event: Extract<ProviderAdapterV2Event, { type: "subagent.updated" }>,
): readonly OrchestrationV2AppThread[] {
  const { subagent, workflowMemberThreads: threads } = event;
  if (
    !threads?.length ||
    subagent.origin !== "provider_native" ||
    subagent.childThreadId === null ||
    subagent.workflow === undefined
  )
    return [];
  const memberIds = new Set(subagent.workflow.agents.map((member) => member.childThreadId));
  return threads.filter(
    (thread) =>
      thread.lineage.relationshipToParent === "subagent" &&
      thread.lineage.parentThreadId === subagent.childThreadId &&
      memberIds.delete(thread.id),
  );
}

/** Bound retained text from the known suffix, or from the size of an unverified snapshot. */
export function providerEventBytes(event: ProviderAdapterV2Event): number {
  if (event.type === "turn_item.updated") {
    const item = event.turnItem;
    if ((item.type === "reasoning" || item.type === "assistant_message") && item.streaming) {
      const textBytes = (event.textAppend?.text.length ?? item.text.length) * 3;
      return textBytes + encodedBytes({ ...event, textAppend: undefined, turnItem: { ...item, text: "" } });
    }
  }
  return encodedBytes(event);
}

/** Flushes of one streaming text that wait for the same reader are one flush. */
function joinStreamedText(
  waiting: Extract<ProviderAdapterV2Event, { type: "turn_item.updated" }>,
  next: Extract<ProviderAdapterV2Event, { type: "turn_item.updated" }>,
): ProviderAdapterV2Event | undefined {
  const { textAppend: before } = waiting;
  const { textAppend: added } = next;
  if (before === undefined || added === undefined) return undefined;
  if (before.offset + before.text.length !== added.offset) return undefined;
  return { ...next, textAppend: { offset: before.offset, text: before.text + added.text } };
}

/** Both records tell how one stretch of a subagent's work stands, so the later says it all. */
function isSameSubagentWork(
  waiting: Pick<OrchestrationV2Subagent, "status" | "runId" | "childThreadId">,
  next: Pick<OrchestrationV2Subagent, "status" | "runId" | "childThreadId">,
): boolean {
  return (
    waiting.status === "running" &&
    next.status === "running" &&
    waiting.runId === next.runId &&
    waiting.childThreadId === next.childThreadId
  );
}

/**
 * What a busy reader has yet to take in shrinks to what still matters: streamed text joins the
 * text before it, and a subagent's progress replaces the progress it had reported before.
 */
export const joiningProgress = {
  keyOf: (event: ProviderAdapterV2Event): string | undefined =>
    event.type === "turn_item.updated"
      ? `item:${event.turnItem.threadId}:${event.turnItem.id}`
      : event.type === "subagent.updated"
        ? `subagent:${event.subagent.threadId}:${event.subagent.id}`
        : undefined,
  join: (
    waiting: ProviderAdapterV2Event,
    next: ProviderAdapterV2Event,
  ): ProviderAdapterV2Event | undefined => {
    if (waiting.type === "turn_item.updated" && next.type === "turn_item.updated") {
      return waiting.turnItem.type === "subagent" && next.turnItem.type === "subagent"
        ? isSameSubagentWork(waiting.turnItem, next.turnItem)
          ? next
          : undefined
        : joinStreamedText(waiting, next);
    }
    if (waiting.type !== "subagent.updated" || next.type !== "subagent.updated") return undefined;
    if (!isSameSubagentWork(waiting.subagent, next.subagent)) return undefined;
    // Each new member's thread is announced once, whichever update carries it.
    const members = [
      ...(waiting.workflowMemberThreads ?? []),
      ...(next.workflowMemberThreads ?? []),
    ];
    return members.length === 0 ? next : { ...next, workflowMemberThreads: members };
  },
};

export class ProviderAdapterCapabilitiesError extends Schema.TaggedError<ProviderAdapterCapabilitiesError>()(
  "ProviderAdapterCapabilitiesError",
  {
    driver: ProviderDriverKind,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to read ${this.driver} provider capabilities.`;
  }
}

export class ProviderAdapterOpenSessionError extends Schema.TaggedError<ProviderAdapterOpenSessionError>()(
  "ProviderAdapterOpenSessionError",
  {
    requiresSignIn: Schema.optional(Schema.Boolean),
    driver: ProviderDriverKind,
    providerSessionId: ProviderSessionId,
    /** False when another startup attempt cannot recover the captured native session. */
    retryable: Schema.optional(Schema.Boolean),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to open ${this.driver} provider session ${this.providerSessionId}.`;
  }
}

export class ProviderAdapterCloseSessionError extends Schema.TaggedError<ProviderAdapterCloseSessionError>()(
  "ProviderAdapterCloseSessionError",
  {
    driver: ProviderDriverKind,
    providerSessionId: ProviderSessionId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to close ${this.driver} provider session ${this.providerSessionId}.`;
  }
}

export class ProviderAdapterResumeThreadError extends Schema.TaggedError<ProviderAdapterResumeThreadError>()(
  "ProviderAdapterResumeThreadError",
  {
    driver: ProviderDriverKind,
    providerSessionId: ProviderSessionId,
    providerThreadId: ProviderThreadId,
    /** False when another startup attempt cannot recover the captured native session. */
    retryable: Schema.optional(Schema.Boolean),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to resume ${this.driver} provider thread ${this.providerThreadId}.`;
  }
}

export class ProviderAdapterEnsureThreadError extends Schema.TaggedError<ProviderAdapterEnsureThreadError>()(
  "ProviderAdapterEnsureThreadError",
  {
    driver: ProviderDriverKind,
    threadId: ThreadId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to ensure ${this.driver} provider thread for app thread ${this.threadId}.`;
  }
}

export class ProviderAdapterReadThreadSnapshotError extends Schema.TaggedError<ProviderAdapterReadThreadSnapshotError>()(
  "ProviderAdapterReadThreadSnapshotError",
  {
    driver: ProviderDriverKind,
    providerThreadId: ProviderThreadId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to read ${this.driver} provider thread snapshot ${this.providerThreadId}.`;
  }
}

export class ProviderAdapterRollbackThreadError extends Schema.TaggedError<ProviderAdapterRollbackThreadError>()(
  "ProviderAdapterRollbackThreadError",
  {
    driver: ProviderDriverKind,
    providerThreadId: ProviderThreadId,
    checkpointId: Schema.optional(CheckpointId),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to roll back ${this.driver} provider thread ${this.providerThreadId}.`;
  }
}

export class ProviderAdapterForkThreadError extends Schema.TaggedError<ProviderAdapterForkThreadError>()(
  "ProviderAdapterForkThreadError",
  {
    driver: ProviderDriverKind,
    providerThreadId: ProviderThreadId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to fork ${this.driver} provider thread ${this.providerThreadId}.`;
  }
}

export class ProviderAdapterTurnStartError extends Schema.TaggedError<ProviderAdapterTurnStartError>()(
  "ProviderAdapterTurnStartError",
  {
    driver: ProviderDriverKind,
    threadId: ThreadId,
    providerThreadId: ProviderThreadId,
    runId: RunId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to start run ${this.runId} on ${this.driver} provider thread ${this.providerThreadId}.`;
  }
}

export class ProviderAdapterSteerRunUnsupportedError extends Schema.TaggedError<ProviderAdapterSteerRunUnsupportedError>()(
  "ProviderAdapterSteerRunUnsupportedError",
  {
    driver: ProviderDriverKind,
    providerThreadId: ProviderThreadId,
  },
) {
  override get message(): string {
    return `${this.driver} provider thread ${this.providerThreadId} does not support active-run steering.`;
  }
}

export class ProviderAdapterSteerRunError extends Schema.TaggedError<ProviderAdapterSteerRunError>()(
  "ProviderAdapterSteerRunError",
  {
    driver: ProviderDriverKind,
    providerThreadId: ProviderThreadId,
    providerTurnId: ProviderTurnId,
    /** The adapter has definite evidence that the addressed Turn no longer accepts input. */
    targetEnded: Schema.optional(Schema.Literal(true)),
    /** Unknown delivery must never be resent as another Turn. */
    delivery: Schema.optional(Schema.Literals(["not_dispatched", "rejected", "unknown"])),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to steer active run ${this.providerTurnId} on ${this.driver} provider thread ${this.providerThreadId}.`;
  }
}

export class ProviderAdapterInterruptError extends Schema.TaggedError<ProviderAdapterInterruptError>()(
  "ProviderAdapterInterruptError",
  {
    driver: ProviderDriverKind,
    providerThreadId: ProviderThreadId,
    providerTurnId: ProviderTurnId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to interrupt ${this.driver} provider turn ${this.providerTurnId}.`;
  }
}

export class ProviderAdapterRuntimeRequestResponseError extends Schema.TaggedError<ProviderAdapterRuntimeRequestResponseError>()(
  "ProviderAdapterRuntimeRequestResponseError",
  {
    driver: ProviderDriverKind,
    requestId: RuntimeRequestId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to respond to ${this.driver} runtime request ${this.requestId}.`;
  }
}

export class ProviderAdapterEventStreamError extends Schema.TaggedError<ProviderAdapterEventStreamError>()(
  "ProviderAdapterEventStreamError",
  {
    driver: ProviderDriverKind,
    providerSessionId: ProviderSessionId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed while streaming ${this.driver} provider session ${this.providerSessionId} events.`;
  }
}

export class ProviderAdapterProtocolError extends Schema.TaggedError<ProviderAdapterProtocolError>()(
  "ProviderAdapterProtocolError",
  {
    driver: ProviderDriverKind,
    detail: Schema.String,
    reason: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
    payload: Schema.optional(Schema.Unknown),
  },
) {
  override get message(): string {
    return `${this.driver} provider protocol error: ${this.detail}.`;
  }
}

export class ProviderTurnOwnershipConflictError extends Schema.TaggedError<ProviderTurnOwnershipConflictError>()(
  "ProviderTurnOwnershipConflictError",
  {
    providerTurnId: ProviderTurnId,
    ownerRunId: RunId,
    runId: RunId,
  },
) {
  override get message(): string {
    return `The native turn ${this.providerTurnId} already belongs to the active Run ${this.ownerRunId}; Run ${this.runId} cannot claim it.`;
  }
}

export class ProviderCompactionUnsupportedError extends Schema.TaggedError<ProviderCompactionUnsupportedError>()(
  "ProviderCompactionUnsupportedError",
  {
    driver: ProviderDriverKind,
    providerThreadId: ProviderThreadId,
  },
) {
  override get message(): string {
    return "This Agent does not support compaction. Start a new chat to continue with a fresh context.";
  }
}

export class ProviderAdapterSteerDeclinedError extends Schema.TaggedError<ProviderAdapterSteerDeclinedError>()(
  "ProviderAdapterSteerDeclinedError",
  {
    driver: ProviderDriverKind,
    providerThreadId: ProviderThreadId,
    providerTurnId: ProviderTurnId,
  },
) {}

export class ProviderAdapterInterruptTimeoutError extends Schema.TaggedError<ProviderAdapterInterruptTimeoutError>()(
  "ProviderAdapterInterruptTimeoutError",
  {
    driver: ProviderDriverKind,
    providerThreadId: ProviderThreadId,
    providerTurnId: ProviderTurnId,
    timeoutMs: Schema.Number,
  },
) {
  override get message(): string {
    return `The ${this.driver} provider did not confirm stopping turn ${this.providerTurnId} within ${this.timeoutMs} ms.`;
  }
}

export const ProviderAdapterV2Error = Schema.Union([
  ProviderAdapterInterruptTimeoutError,
  ProviderAdapterSteerDeclinedError,
  ProviderCompactionUnsupportedError,
  ProviderTurnOwnershipConflictError,
  ProviderAdapterCapabilitiesError,
  ProviderAdapterOpenSessionError,
  ProviderAdapterCloseSessionError,
  ProviderAdapterResumeThreadError,
  ProviderAdapterEnsureThreadError,
  ProviderAdapterReadThreadSnapshotError,
  ProviderAdapterRollbackThreadError,
  ProviderAdapterForkThreadError,
  ProviderAdapterTurnStartError,
  ProviderAdapterSteerRunUnsupportedError,
  ProviderAdapterSteerRunError,
  ProviderAdapterInterruptError,
  ProviderAdapterRuntimeRequestResponseError,
  ProviderAdapterEventStreamError,
  ProviderAdapterProtocolError,
]);
export type ProviderAdapterV2Error = typeof ProviderAdapterV2Error.Type;

/** What is recorded of a subagent that a provider started on its own. */
export interface ProviderAdapterV2RecordedSubagent {
  readonly task: OrchestrationV2Subagent;
  readonly childThread: OrchestrationV2AppThread;
  readonly providerThread: OrchestrationV2ProviderThread;
  /** Where its row stands in its parent's chat. */
  readonly turnItemOrdinal: number;
  /** The number of the last turn in its own chat. */
  readonly lastTurnOrdinal: number;
}

export interface ProviderAdapterV2OpenSessionInput {
  /** Commit this session's roster. False means the provider thread is not bound yet. */
  readonly reportBackgroundTasks?: (
    providerThread: OrchestrationV2ProviderThread,
  ) => Effect.Effect<boolean>;
  /**
   * Looks a subagent up by its own chat. An Agent can go back to one that it started before this
   * session loaded its conversation, after a restart or a long rest.
   */
  readonly recordedSubagent?: (
    childThreadId: ThreadId,
  ) => Effect.Effect<ProviderAdapterV2RecordedSubagent | undefined>;
  readonly threadId: ThreadId;
  readonly providerSessionId: ProviderSessionId;
  readonly modelSelection: ModelSelection;
  readonly runtimePolicy: ProviderAdapterV2RuntimePolicy;
  readonly resumeFromSession?: OrchestrationV2ProviderSession;
  /** Native thread to activate while an eager adapter opens its provider process. */
  readonly initialNativeThreadId?: string;
  /** Preserves provider item identity across eager activation of a persisted thread. */
  readonly initialProviderItemIdentityVersion?: 2;
}

export interface ProviderAdapterV2EnsureThreadInput {
  readonly forceNewNativeThread?: boolean;
  readonly threadId: ThreadId;
  /** Temporary conversations may not enter the provider's ordinary saved history. */
  readonly ephemeral?: boolean;
  /** The app thread's title, for providers that name their native sessions. */
  readonly title?: string;
  readonly modelSelection: ModelSelection;
  readonly runtimePolicy: ProviderAdapterV2RuntimePolicy;
  readonly providerSessionId?: ProviderSessionId;
  readonly existingProviderThread?: OrchestrationV2ProviderThread;
}

export type ProviderNativeStart = "warm" | "prewarmed" | "cold";

export interface ProviderNativeStartObservation {
  readonly nativeStart: ProviderNativeStart;
}

export type ProviderAdapterV2LaunchContext = Pick<
  ProviderAdapterV2TurnInput,
  "hostInstructions" | "hostOrchestrationInstructions" | "hostCliShell" | "hostSourceRoots"
>;

export type ProviderAdapterV2PrewarmInput = Pick<
  ProviderAdapterV2TurnInput,
  "appThread" | "threadId" | "providerThread" | "modelSelection" | "runtimePolicy"
> & {
  readonly nativeThreadHasTurns: boolean;
  readonly isStillIdle: Effect.Effect<boolean, unknown>;
  readonly isExecutionAllowed: Effect.Effect<boolean, unknown>;
  readonly loadLaunchContext: Effect.Effect<
    ProviderAdapterV2LaunchContext & { readonly pluginProjectId?: string },
    unknown
  >;
};

export interface ProviderAdapterV2TurnInput {
  /** Report the physical startup decision before offering the native prompt. */
  readonly reportNativeStart?: (observation: ProviderNativeStartObservation) => void;
  /** Live host policy for the model that the native session will use. */
  readonly assertModelAdmission?: (model: string) => Effect.Effect<void, unknown>;
  /** Report optional skills that failed the provider's final availability check. */
  readonly reportUnavailableSkills?: (names: readonly string[]) => Effect.Effect<void>;
  /** Durable ownership probe; absent means another Run must be treated as live. */
  /** Automatic same-Run recovery input; separate from runtime restart continuation. */
  readonly continuation?: "resend" | "empty" | "prompt";
  readonly isRunTerminal?: (runId: RunId) => Effect.Effect<boolean, unknown>;
  readonly nativeInput?: import("@nodex/runtime-contracts").OrchestrationV2Run["nativeInput"];
  readonly hostExecutionIdentity?: import("./ExecutionHost.ts").HostTurnIdentity;
  /** Trusted execution-host context supplied after Turn admission. */
  readonly hostInstructions?: string;
  readonly hostCliShell?: import("./ExecutionHost.ts").HostCliShell;
  /** Current Project Sources supplied by the host for this admitted Turn. */
  readonly hostSourceRoots?: readonly string[];
  /** Record the mode confirmed by the native adapter before it runs the prompt. */
  readonly prepareDesktopToolPolicy?: (runtimeMode: RuntimeMode) => Effect.Effect<void>;
  readonly hostOrchestrationInstructions?: string;
  /**
   * The unfinished steps this Turn keeps with `update_steps`, for its Agent to read once its
   * conversation was compacted; undefined when none are left.
   */
  readonly stepsReminder?: Effect.Effect<string | undefined>;
  readonly appThread: OrchestrationV2AppThread;
  readonly threadId: ThreadId;
  readonly modelPolicyOrigin?: "person" | "nodex-agent" | "agent" | "automatic" | undefined;
  readonly runId: RunId;
  readonly runOrdinal: number;
  /** Whether the current native session has an accepted turn; omitted when unknown. */
  readonly nativeThreadHasTurns?: boolean;
  readonly providerTurnOrdinal: number;
  readonly restartContinuationOfRunId?: RunId;
  readonly attemptId: RunAttemptId;
  readonly rootNodeId: NodeId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly message: ProviderAdapterV2TurnMessage;
  readonly modelSelection: ModelSelection;
  readonly runtimePolicy: ProviderAdapterV2RuntimePolicy;
  /**
   * What the thread's MCP Apps want the agent to know (`ui/update-model-context`),
   * latest per app, keyed stably per app. Adapters that host apps deliver it as
   * application context; others never receive any.
   */
  readonly appContext?: ReadonlyArray<{ readonly key: string; readonly text: string }>;
}

/** A managed Page checkout can contain the reviewed Project skill at the same relative path. */
export function matchesSkillInvocation(
  invocation: NonNullable<ProviderAdapterV2TurnMessage["skillInvocations"]>[number],
  available: { readonly name: string; readonly path: string },
  instanceId: string,
  cwd: string | null | undefined,
  placement?: Partial<Pick<ProviderAdapterV2TurnInput, "appThread" | "hostSourceRoots">>,
): boolean {
  if (invocation.instanceId !== instanceId || invocation.name !== available.name || !cwd)
    return false;
  if (invocation.path === available.path) return true;
  const worktree =
    placement?.appThread?.executionLocation?.managedWorktreePath ??
    placement?.appThread?.worktreePath;
  if (!worktree || !placement?.hostSourceRoots?.includes(invocation.cwd)) return false;
  const checkout = path.relative(worktree, cwd);
  if (path.isAbsolute(checkout) || checkout === ".." || checkout.startsWith(`..${path.sep}`))
    return false;
  const relative = path.relative(invocation.cwd, invocation.path);
  const [directory, kind] = relative.split(path.sep);
  if (![".agents", ".claude", ".opencode"].includes(directory ?? "") || kind !== "skills")
    return false;
  return path.join(cwd, relative) === available.path;
}

/**
 * A wake Run takes over a turn the Agent began on its own, so it sends the Agent
 * nothing. Continuing a Run has no such turn to take over: the one it follows has
 * ended, and the Agent stays idle until it is told to continue.
 */
export function attachesToAgentWake(
  input: Pick<ProviderAdapterV2TurnInput, "message" | "continuation">,
): boolean {
  return (
    input.message.createdBy === "agent" &&
    input.message.creationSource === "provider" &&
    input.continuation !== "prompt" &&
    input.continuation !== "empty"
  );
}

export interface ProviderAdapterV2SteerInput {
  readonly delivery: "prompt" | "boundary";
  readonly modelPolicyOrigin?: "person" | "nodex-agent" | "agent" | "automatic";
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly providerTurnId: ProviderTurnId;
  readonly message: ProviderAdapterV2TurnMessage;
}

export interface ProviderAdapterV2InterruptInput {
  /** Orphan cleanup may stop only the attempt it reconciled, never a subsequent adopter. */
  readonly expectedRunAttemptId?: RunAttemptId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly providerTurnId: ProviderTurnId;
  /** When true, the next `startTurn` may respawn the provider runtime (Grok Stop recovery). */
  readonly requestRuntimeRestart?: boolean;
  /** Workspace retirement requires native terminal evidence and preserves failed-stop handles. */
  readonly requireTerminalAcknowledgement?: true;
}

export interface ProviderAdapterV2RuntimeRequestResponseInput {
  readonly modelPolicyOrigin?: "person" | "nodex-agent" | "agent" | "automatic";
  readonly requestId: RuntimeRequestId;
  readonly decision?: ProviderApprovalDecision;
  readonly optionId?: string;
  /** Decline feedback for a live request that advertises `supportsFeedback`. */
  readonly feedback?: string;
  readonly answers?: ProviderUserInputAnswers;
  readonly response?: unknown;
}

export interface ProviderAdapterV2ThreadSnapshot {
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly providerTurns: ReadonlyArray<OrchestrationV2ProviderTurn>;
  readonly messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
  readonly runtimeRequests: ReadonlyArray<OrchestrationV2RuntimeRequest>;
  readonly providerPayload?: unknown;
}

export interface ProviderAdapterV2ReadThreadSnapshotInput {
  readonly providerThread: OrchestrationV2ProviderThread;
}

export type ProviderAdapterV2RollbackTarget =
  | {
      readonly type: "thread_start";
      readonly checkpointId: CheckpointId;
      readonly appRunOrdinal: 0;
    }
  | {
      readonly type: "provider_turn";
      readonly checkpointId: CheckpointId;
      readonly appRunOrdinal: number;
      readonly providerTurn: OrchestrationV2ProviderTurn;
    };

/** The model and policy of the chat a request is for, which may not be the one that opened the session. */
export interface ProviderAdapterV2ThreadLaunch {
  readonly modelSelection?: ModelSelection;
  readonly runtimePolicy?: ProviderAdapterV2RuntimePolicy;
}

export interface ProviderAdapterV2RollbackThreadInput extends ProviderAdapterV2ThreadLaunch {
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly target: ProviderAdapterV2RollbackTarget;
  readonly providerThreadTurns: ReadonlyArray<OrchestrationV2ProviderTurn>;
}

export interface ProviderAdapterV2ForkThreadInput {
  readonly ephemeral?: boolean;
  readonly sourceProviderThread: OrchestrationV2ProviderThread;
  readonly sourceProviderTurns?: ReadonlyArray<OrchestrationV2ProviderTurn>;
  /** Exact persisted terminal-turn count beyond the captured source boundary. */
  readonly sourceRollbackTurnCount?: number;
  /** Reads only the next retained native turn and any unsafe boundary evidence. */
  readonly loadSourceFollowingTurns?: (input: {
    readonly nativeTurnIds: ReadonlyArray<string>;
    readonly promptPrefix: string;
    readonly continuationMarker: string;
  }) => Effect.Effect<ReadonlyArray<OrchestrationV2ProviderTurn>, ProviderAdapterV2Error>;
  readonly providerTurnId?: ProviderTurnId;
  readonly targetThreadId: ThreadId;
  readonly ownerNodeId?: NodeId;
  readonly modelSelection?: ModelSelection;
  readonly runtimePolicy?: ProviderAdapterV2RuntimePolicy;
}

/** A conversation Nodex started, to delete from the Agent's own history once it has stopped. */
export interface ProviderAdapterV2DiscardThreadInput {
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly runtimePolicy: ProviderAdapterV2RuntimePolicy;
}

export interface ProviderAdapterV2EventSubscription {
  readonly events: Stream.Stream<ProviderAdapterV2Event, ProviderAdapterV2Error>;
  readonly close: Effect.Effect<void>;
}

export interface ProviderAdapterV2HistoricalContext {
  readonly messages: ReadonlyArray<OrchestrationV2HistoricalMessage>;
  readonly context: string;
}

/** An MCP tool as the provider's MCP client lists it. */
export interface ProviderAdapterV2McpTool {
  readonly name: string;
  readonly _meta?: unknown;
  readonly annotations?: unknown;
}

/** MCP `CallToolResult` / `ReadResourceResult` shapes, passed through unchanged. */
export interface ProviderAdapterV2McpCallToolResult {
  readonly content: ReadonlyArray<unknown>;
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
  readonly _meta?: unknown;
}

export interface ProviderAdapterV2McpApps {
  readonly listTools: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly server: string;
  }) => Effect.Effect<ReadonlyArray<ProviderAdapterV2McpTool>, ProviderAdapterV2Error>;
  readonly callTool: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly server: string;
    readonly tool: string;
    readonly arguments: Record<string, unknown>;
  }) => Effect.Effect<ProviderAdapterV2McpCallToolResult, ProviderAdapterV2Error>;
  readonly readResource: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly server: string;
    readonly uri: string;
  }) => Effect.Effect<{ readonly contents: ReadonlyArray<unknown> }, ProviderAdapterV2Error>;
}

export interface ProviderAdapterV2TurnReconciliation {
  readonly status:
    | "active"
    | "completed"
    | "failed"
    | "interrupted"
    | "cancelled"
    | "unknown"
    | "process_gone";
  /** Idempotent snapshots normalized exactly like live events, in delivery order. */
  readonly events: ReadonlyArray<ProviderAdapterV2Event>;
  /**
   * What each subagent of the turn did, to be taken in before the turn's end. Every subagent is a
   * read of its own, because a turn can have dozens and one answer must not wait for all. A read
   * can be repeated, and is once part of its output was unavailable.
   */
  readonly subagentOutput?: ReadonlyArray<ProviderAdapterV2SubagentRead>;
  /** The status is certain, but output the caller missed could not be read. */
  readonly outputUnavailable?: true;
  readonly failure?: import("@nodex/runtime-contracts").OrchestrationV2ProviderFailure;
}

/** Reads what one subagent did, normalized like live events and in delivery order. */
export type ProviderAdapterV2SubagentRead = Effect.Effect<
  Pick<ProviderAdapterV2TurnReconciliation, "events" | "outputUnavailable">,
  ProviderAdapterV2Error
>;

/** What asking a runtime to stop one native child found. */
export type ProviderAdapterV2SubagentStop =
  /** It was at work and was told to stop. Its own end, reported as an event, is the outcome. */
  | { readonly type: "stopping" }
  /**
   * Nothing runs that will report its end. `output` holds what the runtime still knows of how it
   * ended, and is empty when it knows nothing.
   */
  | { readonly type: "ended"; readonly output: ReadonlyArray<ProviderAdapterV2SubagentRead> };

/** Observation loss is control metadata, never a provider outcome. */
export type ProviderAdapterV2Observation =
  | { readonly type: "event"; readonly event: ProviderAdapterV2Event }
  | {
      readonly type: "observation_loss";
      readonly threadId: ThreadId | undefined;
      readonly cause: ProviderAdapterV2Error;
    };

export interface ProviderAdapterV2SessionRuntime {
  readonly canResumeAfterRestart?: boolean;
  readonly awaitBackgroundTasks?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly taskIds: ReadonlyArray<string>;
    readonly awaited: boolean;
  }) => Effect.Effect<{ readonly matched: ReadonlyArray<string> }, ProviderAdapterV2Error>;
  /**
   * Asks the Agent what became of a turn. It fails when the Agent does not answer;
   * `unknown` means the Agent answered that it has no such turn.
   */
  readonly reconcileTurn?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly providerTurnId: ProviderTurnId;
    /** Whether a turn still running must also return the output its observer may have missed. */
    readonly outputMissed?: boolean;
  }) => Effect.Effect<ProviderAdapterV2TurnReconciliation, ProviderAdapterV2Error>;
  /** Resolves the exact attempt even when its opening event never reached the Run observer. */
  readonly reconcileTurnByAttempt?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly attemptId: RunAttemptId;
    readonly outputMissed?: boolean;
    /** The turn its observer had reached when output went missing; null when it had reached none. */
    readonly sinceTurnId?: ProviderTurnId | null;
  }) => Effect.Effect<ProviderAdapterV2TurnReconciliation, ProviderAdapterV2Error>;
  readonly codexNative?: import("./nativeInteraction.ts").CodexNativeInteraction;
  /** Manager-observed incarnation of this native session within the daemon. */
  readonly nativeGeneration?: number;
  /** A native cancellation ended this incarnation; the manager must retire its credentials and scope. */
  readonly nativeSessionRetired?: Effect.Effect<boolean>;
  /** An unavailable captured session must fail instead of silently replacing its native identity. */
  readonly nativeResumeFailurePolicy?: "fail" | "portable-context";
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly providerSessionId: ProviderSessionId;
  readonly providerSession: OrchestrationV2ProviderSession;
  /** Physical transport loss, independent of local observation and persistence. */
  readonly termination?: Effect.Effect<never, ProviderAdapterV2Error>;
  readonly observations?: Stream.Stream<ProviderAdapterV2Observation, ProviderAdapterV2Error>;
  readonly events: Stream.Stream<ProviderAdapterV2Event, ProviderAdapterV2Error>;
  /**
   * Manager-owned runtimes expose a synchronous subscription to one app thread's events,
   * including its native descendants', so a process serving many chats gives each reply
   * only its own. Adapter runtimes may omit this and expose only their single-consumer
   * event stream.
   */
  readonly subscribeEvents?: (
    threadId: ThreadId,
  ) => Effect.Effect<ProviderAdapterV2EventSubscription>;
  /**
   * Adapters whose native runtime can hold pending work outside an active
   * turn (for example Claude background tasks and their wake turns) report it
   * here so the session manager defers idle release while it is pending.
   */
  readonly hasPendingBackgroundWork?: Effect.Effect<boolean>;
  /**
   * Per-provider-thread pending work for root-run ingestion stop gates. When
   * present, RunExecutionService uses only this probe (never the session-wide
   * hasPendingBackgroundWork) so sibling native threads cannot pin an
   * unrelated root subscription open.
   */
  readonly hasPendingBackgroundWorkForThread?: (
    providerThread: Pick<
      OrchestrationV2ProviderThread,
      "id" | "nativeThreadRef" | "pendingBackgroundTasks"
    >,
  ) => Effect.Effect<boolean>;
  /**
   * Capacity for the requested model/options, independent of native thread usage.
   * `cwd` is the thread's working directory, for providers whose project config
   * can change a model's limits.
   */
  readonly getModelContextWindow?: (
    modelSelection: ModelSelection,
    cwd?: string | null,
  ) => number | undefined;
  /** Whether an option-only change preserves measured native usage and capacity.
   * Compaction thresholds are still discarded. Unknown transitions invalidate usage.
   */
  readonly canReuseContextUsage?: (previous: ModelSelection, next: ModelSelection) => boolean;
  readonly ensureThread: (
    input: ProviderAdapterV2EnsureThreadInput,
  ) => Effect.Effect<OrchestrationV2ProviderThread, ProviderAdapterV2Error>;
  readonly resumeThread: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly pendingDeliveries?: ReadonlyArray<ProviderAdapterV2PendingDelivery>;
    readonly threadId?: ThreadId;
    readonly modelSelection?: ModelSelection;
    readonly runtimePolicy?: ProviderAdapterV2RuntimePolicy;
  }) => Effect.Effect<OrchestrationV2ProviderThread, ProviderAdapterV2Error>;
  /** Change a native goal without admitting a Turn. Idle callers persist the returned sample. */
  readonly controlGoal?: (input: ProviderAdapterV2ThreadLaunch & {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly action: "pause" | "clear";
  }) => Effect.Effect<{
    readonly changed: boolean;
    readonly goal: OrchestrationV2ProviderGoal | null;
  }, ProviderAdapterV2Error>;
  /** False means the native protocol explicitly does not support history injection. */
  readonly injectHistory?: (
    input: ProviderAdapterV2HistoricalContext & {
      readonly providerThread: OrchestrationV2ProviderThread;
    },
  ) => Effect.Effect<boolean, ProviderAdapterV2Error>;
  /** Open a native process without creating, preparing or sending a Turn. */
  readonly prewarm?: (
    input: ProviderAdapterV2PrewarmInput,
  ) => Effect.Effect<void, unknown>;
  readonly startTurn: (
    input: ProviderAdapterV2TurnInput,
  ) => Effect.Effect<void, ProviderAdapterV2Error>;
  readonly compactThread?: (
    input: ProviderAdapterV2TurnInput,
  ) => Effect.Effect<void, ProviderAdapterV2Error>;
  readonly steerTurn: (
    input: ProviderAdapterV2SteerInput,
  ) => Effect.Effect<void, ProviderAdapterV2Error>;
  readonly stopTask?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly taskId: string;
    readonly kind?: OrchestrationV2PendingBackgroundTask["kind"];
  }) => Effect.Effect<void, ProviderAdapterV2Error>;
  /** Bounded native output tail; absence means this provider cannot read it. */
  readonly readTaskOutput?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly taskId: string;
    /** Exact projected item named by the roster; callers never load transcript history. */
    readonly turnItem?: OrchestrationV2TurnItem | null;
  }) => Effect.Effect<
    { readonly text: string; readonly truncated: boolean; readonly totalBytes: number } | null,
    ProviderAdapterV2Error
  >;
  readonly interruptTurn: (
    input: ProviderAdapterV2InterruptInput,
  ) => Effect.Effect<void, ProviderAdapterV2Error>;
  /** Stops one native child through its owning runtime; the owner keeps running. */
  readonly stopSubagent?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly nativeTaskId: string;
  }) => Effect.Effect<ProviderAdapterV2SubagentStop, ProviderAdapterV2Error>;
  /**
   * Lets a runtime shared by several app threads unload one provider thread's
   * native state (and its MCP servers) when that app thread detaches, while
   * the runtime keeps serving the others. A later resume reloads it.
   */
  readonly unloadThread?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
  }) => Effect.Effect<void, ProviderAdapterV2Error>;
  /** Reject one unpersistable native request without closing its session. */
  readonly rejectRuntimeRequest?: (
    requestId: RuntimeRequestId,
    cause: unknown,
  ) => Effect.Effect<void>;
  readonly respondToRuntimeRequest: (
    input: ProviderAdapterV2RuntimeRequestResponseInput,
  ) => Effect.Effect<void, ProviderAdapterV2Error>;
  readonly readThreadSnapshot: (
    input: ProviderAdapterV2ReadThreadSnapshotInput,
  ) => Effect.Effect<ProviderAdapterV2ThreadSnapshot, ProviderAdapterV2Error>;
  /**
   * Providers that accept product feedback for a thread (#7949, Codex → OpenAI)
   * expose it here; absent means the driver has no feedback channel.
   */
  readonly uploadFeedback?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly reason?: string;
  }) => Effect.Effect<{ readonly feedbackId: string }, ProviderAdapterV2Error>;
  /** Desktop tools configured for this native Thread in this provider session. */
  readonly desktopToolAttachment?: (nativeThreadId: string) => {
    browserBackends: ("iab" | "chrome")[];
    computerUse: boolean;
  } | null;
  /**
   * MCP Apps host operations through the provider's own MCP client, for
   * drivers whose protocol exposes them (Codex). Absent means apps from this
   * provider are not interactive and their tool calls stay plain tool rows.
   */
  readonly mcpApps?: ProviderAdapterV2McpApps;
  readonly rollbackThread: (
    input: ProviderAdapterV2RollbackThreadInput,
  ) => Effect.Effect<ProviderAdapterV2ThreadSnapshot, ProviderAdapterV2Error>;
  readonly forkThread: (
    input: ProviderAdapterV2ForkThreadInput,
  ) => Effect.Effect<OrchestrationV2ProviderThread, ProviderAdapterV2Error>;
}

export class ProviderAdapterV2 extends Context.Service<
  ProviderAdapterV2,
  {
    readonly checksVersionAtHandshake?: boolean;
    readonly instanceId: ProviderInstanceId;
    readonly driver: ProviderDriverKind;
    readonly getCapabilities: () => Effect.Effect<
      OrchestrationV2ProviderCapabilities,
      ProviderAdapterV2Error
    >;
    readonly planSelectionTransition: (
      input: ProviderSelectionTransitionInput,
    ) => Effect.Effect<ProviderSelectionTransitionPlan, ProviderAdapterV2Error>;
    /** Absent when the Agent cannot delete a conversation from its own history. */
    readonly discardThread?: (
      input: ProviderAdapterV2DiscardThreadInput,
    ) => Effect.Effect<void, ProviderAdapterV2Error>;
    /** Its protocol leaves deletion to each Agent, and only a running one says whether it can. */
    readonly discardMayBeUnsupported?: true;
    readonly openSession: (
      input: ProviderAdapterV2OpenSessionInput,
    ) => Effect.Effect<ProviderAdapterV2SessionRuntime, ProviderAdapterV2Error, Scope.Scope>;
  }
>()("@nodex/provider-core/server/ProviderAdapter/ProviderAdapterV2") {}
