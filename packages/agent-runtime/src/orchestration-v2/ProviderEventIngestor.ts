import * as Option from "effect/Option";
import { DesktopTools } from "../desktopTools/DesktopTools.ts";
import { delegatedResultReceipts, observedTaskResults } from "./DelegatedResultReceipt.ts";
import {
  NodeId,
  CommandId,
  OrchestrationV2DomainEvent,
  OrchestrationV2StoredEvent,
  type OrchestrationV2AppThread,
  type OrchestrationV2PlanArtifact,
  type OrchestrationV2Run,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Subagent,
  type OrchestrationV2TurnItem,
  type OrchestrationV2ThreadProjection,
  type ModelSelection,
  type RuntimeMode,
  type ProviderInteractionMode,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RawEventId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@nodex/runtime-contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { AgentScope } from "@nodex/runtime-shared/AgentScope";
import {
  getModelSelectionStringOptionValue,
  modelSelectionsEqual,
} from "@nodex/runtime-shared/model";
import * as AnalyticsService from "../telemetry/AnalyticsService.ts";
import { withoutAutoDeclineDeadline } from "./ApprovalDeadline.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as IdAllocator from "@nodex/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import { makeProviderFailureTurnItem } from "@nodex/provider-core/server/failure";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import { stripUnservedToolOutputImageBytes } from "./toolOutputImageBytes.ts";
import { isNativeCompactCommand } from "./nativeMaintenanceCommand.ts";
import { retryObservation } from "./ProviderObservation.ts";
import { isTurnItemText } from "./turnItemStorage.ts";

export class ProviderEventNormalizeError extends Schema.TaggedError<ProviderEventNormalizeError>()(
  "ProviderEventNormalizeError",
  {
    providerSessionId: ProviderSessionId,
    threadId: ThreadId,
    providerEvent: ProviderAdapter.ProviderAdapterV2Event,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to normalize provider event ${this.providerEvent.type} for thread ${this.threadId}.`;
  }
}

export class ProviderEventPublishError extends Schema.TaggedError<ProviderEventPublishError>()(
  "ProviderEventPublishError",
  {
    providerSessionId: ProviderSessionId,
    eventCount: Schema.Number,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to publish ${this.eventCount} normalized provider event(s).`;
  }
}

export const ProviderEventIngestorV2Error = Schema.Union([
  ProviderEventNormalizeError,
  ProviderEventPublishError,
]);
export type ProviderEventIngestorV2Error = typeof ProviderEventIngestorV2Error.Type;

export interface ProviderTurnAnalyticsContext {
  readonly modelSelection: ModelSelection;
  readonly runtimeMode?: RuntimeMode;
  readonly interactionMode?: ProviderInteractionMode;
}

export class ProviderTurnAnalytics extends Context.Reference<{
  readonly record: (properties: Readonly<Record<string, unknown>>) => Effect.Effect<void>;
}>("nodex/runtime/orchestration-v2/ProviderTurnAnalytics", {
  defaultValue: () => ({ record: () => Effect.void }),
}) {}

export const layerAnalytics = Layer.effect(
  ProviderTurnAnalytics,
  Effect.gen(function* () {
    const analytics = yield* AnalyticsService.AnalyticsService;
    return {
      record: (properties: Readonly<Record<string, unknown>>) =>
        analytics.record("provider.turn.completed", properties),
    };
  }),
);

function providerTurnAnalyticsProperties(input: {
  readonly driver: ProviderAdapter.ProviderAdapterV2Event["driver"];
  readonly providerTurn: OrchestrationV2ProviderTurn;
  readonly context?: ProviderTurnAnalyticsContext;
}): Readonly<Record<string, unknown>> {
  const usage = input.providerTurn.turnTokenUsage;
  const modelSelection = input.context?.modelSelection;
  const effort = modelSelection
    ? (getModelSelectionStringOptionValue(modelSelection, "reasoningEffort") ??
      getModelSelectionStringOptionValue(modelSelection, "effort"))
    : undefined;
  return {
    provider: input.driver,
    terminalStatus: input.providerTurn.status,
    usageStatus: usage?.usageStatus ?? "unavailable",
    usageScope: usage?.usageScope ?? "main_agent",
    ...(usage ? { hasSubagents: usage.hasSubagents } : {}),
    ...(usage?.inputTokens === undefined ? {} : { inputTokens: usage.inputTokens }),
    ...(usage?.cachedInputTokens === undefined
      ? {}
      : { cachedInputTokens: usage.cachedInputTokens }),
    ...(usage?.cacheCreationTokens === undefined
      ? {}
      : { cacheCreationTokens: usage.cacheCreationTokens }),
    ...(usage?.outputTokens === undefined ? {} : { outputTokens: usage.outputTokens }),
    ...(usage?.reasoningTokens === undefined ? {} : { reasoningTokens: usage.reasoningTokens }),
    ...(modelSelection ? { model: modelSelection.model, mixedModels: false } : {}),
    ...(effort ? { effort } : {}),
    ...(input.context?.runtimeMode ? { runtimeMode: input.context.runtimeMode } : {}),
    ...(input.context?.interactionMode ? { interactionMode: input.context.interactionMode } : {}),
    ...(input.providerTurn.startedAt && input.providerTurn.completedAt
      ? {
          durationMs: Math.max(
            0,
            DateTime.toEpochMillis(input.providerTurn.completedAt) -
              DateTime.toEpochMillis(input.providerTurn.startedAt),
          ),
        }
      : {}),
  };
}

type TodoListPlan = Extract<OrchestrationV2PlanArtifact, { readonly kind: "todo_list" }>;

function withPlanStepDurations(
  plan: TodoListPlan,
  previous: TodoListPlan | undefined,
  occurredAt: DateTime.Utc,
): TodoListPlan {
  const occurredAtIso = DateTime.formatIso(occurredAt);
  const occurredAtMs = DateTime.toEpochMillis(occurredAt);
  const previousById = new Map(previous?.steps.map((step) => [step.id, step]));
  // Provider step IDs may be positional. Changed text must not inherit another task's timing.
  const previousStep = (step: TodoListPlan["steps"][number]) => {
    const prior = previousById.get(step.id);
    return prior?.text === step.text ? prior : undefined;
  };
  const hasNewCompletion = plan.steps.some((step) => {
    const prior = previousStep(step);
    return step.status === "completed" && prior?.status !== "completed";
  });
  let fallbackCompletionConsumed = false;

  return {
    ...plan,
    steps: plan.steps.map((step) => {
      const prior = previousStep(step);
      const baseStep = { id: step.id, text: step.text, status: step.status };
      if (step.status === "completed") {
        if (prior?.status === "completed") {
          return {
            ...baseStep,
            ...(prior.durationMs === undefined ? {} : { durationMs: prior.durationMs }),
          };
        }
        const durationAnchorAt =
          prior?.status === "running" || !fallbackCompletionConsumed
            ? prior?.durationAnchorAt
            : occurredAtIso;
        fallbackCompletionConsumed = true;
        const anchorMs =
          durationAnchorAt === undefined ? occurredAtMs : Date.parse(durationAnchorAt);
        const durationMs = Number.isFinite(anchorMs) ? Math.max(0, occurredAtMs - anchorMs) : 0;
        return {
          ...baseStep,
          ...(durationMs > 0 ? { durationMs } : {}),
        };
      }
      if (step.status === "running") {
        return {
          ...baseStep,
          durationAnchorAt:
            prior?.status === "running" ? (prior.durationAnchorAt ?? occurredAtIso) : occurredAtIso,
        };
      }
      return {
        ...baseStep,
        durationAnchorAt:
          hasNewCompletion || prior?.status !== "pending"
            ? occurredAtIso
            : (prior.durationAnchorAt ?? occurredAtIso),
      };
    }),
  };
}

/** Settled runs that carried conversation to the provider. */
const CONVERSATION_RUN_STATUSES = new Set<OrchestrationV2Run["status"]>([
  "completed",
  "interrupted",
  "failed",
]);

/**
 * Settled runs on a provider thread that a native rewind left off the active
 * branch. A run whose provider turn has a strong native ref is judged by that
 * ref. A run without one cannot be located, so it falls with everything after
 * the last run still on the branch.
 */
function runsOffNativeBranch(input: {
  readonly projection: Pick<OrchestrationV2ThreadProjection, "runs" | "attempts" | "providerTurns">;
  readonly providerThreadId: ProviderThreadId;
  readonly retainedNativeTurnIds: ReadonlySet<string>;
  readonly reportingRunId: RunId | undefined;
}): ReadonlyArray<OrchestrationV2Run> {
  const { attempts, providerTurns, runs } = input.projection;
  const nativeTurnId = (run: OrchestrationV2Run) => {
    const attempt = attempts.find((candidate) => candidate.id === run.activeAttemptId);
    if (attempt === undefined) return null;
    const ref = providerTurns.find(
      (turn) => turn.id === attempt.providerTurnId || turn.runAttemptId === attempt.id,
    )?.nativeTurnRef;
    return ref?.strength === "strong" ? ref.nativeId : null;
  };
  const settled = runs.flatMap((run) =>
    run.providerThreadId === input.providerThreadId &&
    run.id !== input.reportingRunId &&
    CONVERSATION_RUN_STATUSES.has(run.status)
      ? [{ run, nativeTurnId: nativeTurnId(run) }]
      : [],
  );
  const lastRetainedOrdinal = settled.reduce(
    (last, { run, nativeTurnId }) =>
      nativeTurnId !== null && input.retainedNativeTurnIds.has(nativeTurnId)
        ? Math.max(last, run.ordinal)
        : last,
    0,
  );
  return settled
    .filter(({ run, nativeTurnId }) =>
      nativeTurnId === null
        ? run.ordinal > lastRetainedOrdinal
        : !input.retainedNativeTurnIds.has(nativeTurnId),
    )
    .map(({ run }) => run);
}

export interface ProviderEventIngestInput {
  readonly providerSessionId: ProviderSessionId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly commandId?: CommandId;
  readonly threadId: ThreadId;
  readonly runId?: RunId;
  readonly nodeId?: NodeId;
  readonly rawEventId?: RawEventId;
  readonly event: ProviderAdapter.ProviderAdapterV2Event;
  /** The Run owner has resolved a native suffix against its paragraph boundary. */
  readonly paragraphText?: true;
  readonly analyticsContext?: ProviderTurnAnalyticsContext;
}

export interface ProviderEventIngestorV2Shape {
  readonly declineUnansweredApproval: (
    input: ProviderAdapter.ProviderAdapterV2AutomaticApprovalDecline & {
      readonly driver: ProviderAdapter.ProviderAdapterV2Event["driver"];
      readonly providerSessionId: ProviderSessionId;
      readonly providerInstanceId: ProviderInstanceId;
    },
  ) => Effect.Effect<"declined" | "answered" | "cancelled", ProviderEventIngestorV2Error>;
  readonly normalize: (
    input: ProviderEventIngestInput,
  ) => Effect.Effect<ReadonlyArray<OrchestrationV2DomainEvent>, ProviderEventIngestorV2Error>;
  readonly ingestNormalized: (
    input: ProviderEventIngestInput & {
      /**
       * Atomically reject mutable provider state emitted by an attempt that
       * lost ownership while the adapter event was in flight.
       */
      readonly writeIfRunCurrent?: {
        readonly runId: RunId;
        readonly activeAttemptId: RunAttemptId;
        readonly expectedStatus: OrchestrationV2Run["status"];
      };
      /**
       * Atomically reject provider-thread snapshots from an attempt that no
       * longer owns the run or from a run that no longer owns the thread.
       */
      readonly writeIfProviderThreadOwner?: {
        readonly providerThreadId: ProviderThreadId;
        readonly runId: RunId;
        readonly activeAttemptId: RunAttemptId;
        readonly expectedLastRunOrdinal: number;
      };
    },
  ) => Effect.Effect<ReadonlyArray<OrchestrationV2StoredEvent>, ProviderEventIngestorV2Error>;
}

export class ProviderEventIngestorV2 extends Context.Service<
  ProviderEventIngestorV2,
  ProviderEventIngestorV2Shape
>()("nodex/runtime/orchestration-v2/ProviderEventIngestor/ProviderEventIngestorV2") {}

function compactUndefined<T extends Record<string, unknown>>(record: T): T {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined)) as T;
}

const decodeDomainEvent = Schema.decodeUnknownEffect(OrchestrationV2DomainEvent);

export const layer: Layer.Layer<
  ProviderEventIngestorV2,
  never,
  | EventSink.EventSinkV2
  | IdAllocator.IdAllocatorV2
  | ProjectionStore.ProjectionStoreV2
  | ThreadCommandExecutor.ThreadCommandExecutor
> = Layer.effect(
  ProviderEventIngestorV2,
  Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
    const analytics = yield* ProviderTurnAnalytics;
    const agentScope = yield* AgentScope;
    const completedTurnAnalytics = new Set<string>();
    const desktopTools = Option.getOrUndefined(yield* Effect.serviceOption(DesktopTools));

    const enrichDesktopTool = Effect.fn("ProviderEventIngestor.enrichDesktopTool")(function* (
      item: OrchestrationV2TurnItem,
    ) {
      if (
        !desktopTools?.hasCaptures(item.threadId) ||
        item.type !== "dynamic_tool" ||
        !item.runId ||
        !item.providerTurnId ||
        !["completed", "failed", "cancelled", "interrupted"].includes(item.status)
      )
        return item;
      const state = yield* projections
        .getHostToolAuthorityContext(item.threadId, item.runId)
        .pipe(Effect.orElseSucceed(() => undefined));
      const turn = state?.providerTurns.find((turn) => turn.id === item.providerTurnId);
      return desktopTools.enrich(item, turn?.runAttemptId ?? null);
    });

    const retainViewedImage = Effect.fnUntraced(function* (item: OrchestrationV2TurnItem) {
      if (
        item.type !== "dynamic_tool" ||
        item.status !== "completed" ||
        (item.viewedImagePath === undefined && item.toolName !== "imageGeneration") ||
        item.attachments?.some((attachment) => attachment.type === "image")
      )
        return item;
      const previous = yield* projections.getTurnItem({ threadId: item.threadId, itemId: item.id });
      if (
        previous?.type !== "dynamic_tool" ||
        previous.status !== "completed" ||
        previous.toolName !== item.toolName ||
        previous.viewedImagePath !== item.viewedImagePath
      )
        return item;
      const picture = previous.attachments?.find((attachment) => attachment.type === "image");
      if (!picture) return item;
      // ACP can recap a completed step after its source file has disappeared.
      const unavailableImages = item.unavailableImages?.filter(
        (image) => image.name !== picture.name,
      );
      return {
        ...item,
        attachments: [...(item.attachments ?? []), picture],
        unavailableImages: unavailableImages?.length ? unavailableImages : undefined,
      };
    });

    /** Providers do not say why they compacted; the Run that asked for it does. */
    const withCompactionTrigger = Effect.fn("ProviderEventIngestor.withCompactionTrigger")(
      function* (turnItem: OrchestrationV2TurnItem) {
        if (turnItem.type !== "compaction") return turnItem;
        const message =
          turnItem.runId === null
            ? undefined
            : yield* projections.getRunMessage(turnItem.threadId, turnItem.runId);
        return {
          ...turnItem,
          trigger:
            message !== undefined && isNativeCompactCommand(message)
              ? ("manual" as const)
              : ("automatic" as const),
        };
      },
    );

    const makeDomainEvent = (
      input: ProviderEventIngestInput,
      payloadInput: {
        readonly type: OrchestrationV2DomainEvent["type"];
        readonly payload: OrchestrationV2DomainEvent["payload"];
        readonly threadId?: ThreadId;
        readonly runId?: RunId | null;
        readonly nodeId?: NodeId | null;
        readonly occurredAt?: DateTime.Utc;
      },
    ) =>
      Effect.gen(function* () {
        const threadId = payloadInput.threadId ?? input.threadId;
        const eventId = yield* idAllocator.allocate.event({
          threadId,
          providerSessionId: input.providerSessionId,
        });
        const occurredAt = payloadInput.occurredAt ?? (yield* DateTime.now);
        return yield* decodeDomainEvent(
          compactUndefined({
            id: eventId,
            type: payloadInput.type,
            threadId,
            runId: payloadInput.runId ?? input.runId,
            nodeId: payloadInput.nodeId ?? input.nodeId,
            driver: input.event.driver,
            providerInstanceId: input.providerInstanceId,
            rawEventId: input.rawEventId,
            occurredAt,
            payload: payloadInput.payload,
          }),
        );
      });

    const dismissNativeRequests = Effect.fn("ProviderEventIngestor.dismissNativeRequests")(
      function* (
        input: ProviderEventIngestInput,
        providerTurnId: ProviderTurnId,
        threadId = input.threadId,
      ) {
        const pending = yield* projections.getPendingNativeRequests(threadId, providerTurnId);
        const now = yield* DateTime.now;
        const events: Array<OrchestrationV2DomainEvent> = [];
        for (const request of pending.runtimeRequests) {
          events.push(
            yield* makeDomainEvent(input, {
              type: "runtime-request.updated",
              threadId,
              nodeId: request.nodeId,
              payload: {
                ...request,
                status: "cancelled",
                resolvedAt: now,
                responseCapability: {
                  type: "not_resumable",
                  reason: "The provider turn ended before this request was answered.",
                },
              },
            }),
          );
        }
        for (const node of pending.nodes) {
          events.push(
            yield* makeDomainEvent(input, {
              type: "node.updated",
              threadId,
              nodeId: node.id,
              runId: node.runId,
              payload: { ...node, status: "cancelled", completedAt: now },
            }),
          );
        }
        for (const item of pending.turnItems) {
          events.push(
            yield* makeDomainEvent(input, {
              type: "turn-item.updated",
              threadId,
              nodeId: item.nodeId,
              runId: item.runId,
              payload: {
                ...withoutAutoDeclineDeadline(item),
                status: "cancelled",
                completedAt: now,
                updatedAt: now,
              },
            }),
          );
        }
        return events;
      },
    );

    /**
     * A native subagent's thread starts on the parent's model when the
     * provider names the real one later (a Claude agent file's model arrives
     * with the subagent's first reply). Clients read the thread's model and
     * effort, so move the thread to the reported selection, or to the reported
     * model alone when the provider reports no selection. Thread commands
     * rewrite the whole thread row under the thread's lock, so this read and
     * write take it too.
     */
    const syncSubagentThreadModel = Effect.fn("ProviderEventIngestor.syncSubagentThreadModel")(
      function* (input: ProviderEventIngestInput, subagent: OrchestrationV2Subagent) {
        const { childThreadId, model } = subagent;
        if (
          subagent.origin !== "provider_native" ||
          childThreadId === null ||
          (model === null && subagent.modelSelection === undefined)
        ) {
          return [];
        }
        const reportedSelection = ({ modelSelection }: { modelSelection: ModelSelection }) =>
          subagent.modelSelection ??
          (model === null || model === modelSelection.model
            ? modelSelection
            : // The parent's options belong to the parent's model.
              { instanceId: modelSelection.instanceId, model });
        const staleThread = projections.getThread(childThreadId).pipe(
          Effect.map((thread) =>
            modelSelectionsEqual(thread.modelSelection, reportedSelection(thread)) ? null : thread,
          ),
          Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed(null) }),
        );
        // Nearly every update already matches; only a mismatch takes the lock.
        if ((yield* staleThread) === null) return [];
        return yield* threadCommands.withLock(
          childThreadId,
          Effect.gen(function* () {
            const thread = yield* staleThread;
            if (thread === null) return [];
            const now = yield* DateTime.now;
            const event = yield* makeDomainEvent(input, {
              type: "thread.model-selection-updated",
              threadId: thread.id,
              payload: {
                ...thread,
                modelSelection: reportedSelection(thread),
                updatedAt: now,
              },
              occurredAt: now,
            });
            return yield* eventSink.write({ events: [event] });
          }),
        );
      },
    );

    /**
     * The provider rewound its conversation outside Nodex. Retire the runs that
     * fell off its active branch with the same run, root-node, and checkpoint
     * updates CheckpointRollbackService writes for a Nodex revert. The run
     * reporting the rewind performed it and stays, so it keeps lastRunOrdinal.
     */
    const rollBackRewoundRuns = Effect.fn("ProviderEventIngestor.rollBackRewoundRuns")(function* (
      input: ProviderEventIngestInput,
      rewind: {
        readonly threadId: ThreadId;
        readonly providerThreadId: ProviderThreadId;
        readonly retainedNativeTurnIds: ReadonlySet<string>;
      },
    ) {
      const projection = yield* projections.getThreadRecords(rewind.threadId, [
        "runs",
        "attempts",
        "providerTurns",
        "providerThreads",
        "nodes",
        "checkpoints",
      ]);
      if (
        projection.providerThreads.some(
          (thread) => thread.id === rewind.providerThreadId && thread.status === "closed",
        )
      )
        return [];
      const runs = runsOffNativeBranch({
        projection,
        providerThreadId: rewind.providerThreadId,
        retainedNativeTurnIds: rewind.retainedNativeTurnIds,
        reportingRunId: input.runId,
      });
      if (runs.length === 0) return [];
      const now = yield* DateTime.now;
      const historyRevision = (projection.thread.historyRevision ?? 0) + 1;
      const eventId = () =>
        idAllocator.allocate.event({
          threadId: rewind.threadId,
          providerSessionId: input.providerSessionId,
        });
      const runIds = new Set(runs.map((run) => run.id));
      const events: Array<OrchestrationV2DomainEvent> = [];
      for (const checkpoint of projection.checkpoints) {
        if (checkpoint.status !== "ready" || checkpoint.runId === null) continue;
        if (!runIds.has(checkpoint.runId)) continue;
        events.push({
          id: yield* eventId(),
          type: "checkpoint.captured",
          threadId: rewind.threadId,
          runId: checkpoint.runId,
          nodeId: checkpoint.nodeId,
          providerInstanceId: input.providerInstanceId,
          occurredAt: now,
          payload: { ...checkpoint, status: "stale" },
        });
      }
      for (const run of runs) {
        const rootNode = projection.nodes.find((node) => node.id === run.rootNodeId);
        events.push({
          id: yield* eventId(),
          type: "run.updated",
          threadId: rewind.threadId,
          runId: run.id,
          ...(rootNode === undefined ? {} : { nodeId: rootNode.id }),
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: {
            ...run,
            status: "rolled_back",
            rolledBackAtRevision: historyRevision,
            completedAt: now,
          },
        });
        if (rootNode !== undefined) {
          events.push({
            id: yield* eventId(),
            type: "node.updated",
            threadId: rewind.threadId,
            runId: run.id,
            nodeId: rootNode.id,
            providerInstanceId: run.providerInstanceId,
            occurredAt: now,
            payload: { ...rootNode, status: "rolled_back", completedAt: now },
          });
        }
      }
      events.push({
        id: yield* eventId(),
        type: "thread.metadata-updated",
        threadId: rewind.threadId,
        occurredAt: now,
        payload: { ...projection.thread, historyRevision, updatedAt: now },
      });
      return events;
    });

    const normalizeAppThread = Effect.fnUntraced(function* (
      input: ProviderEventIngestInput,
      offered: OrchestrationV2AppThread,
    ) {
      const existing = yield* projections.getThread(offered.id).pipe(
        Effect.catchTags({
          ProjectionStoreThreadNotFoundError: () => Effect.succeed(null),
        }),
      );
      if (
        existing !== null &&
        existing.title === offered.title &&
        modelSelectionsEqual(existing.modelSelection, offered.modelSelection)
      )
        return [];
      const now = yield* DateTime.now;
      return [
        yield* makeDomainEvent(input, {
          type: existing === null ? "thread.created" : "thread.metadata-updated",
          threadId: offered.id,
          payload:
            existing === null
              ? offered
              : {
                  ...existing,
                  title: offered.title,
                  modelSelection: offered.modelSelection,
                  updatedAt: now,
                },
          occurredAt: now,
        }),
      ];
    });

    const normalize: ProviderEventIngestorV2Shape["normalize"] = (input) =>
      Effect.gen(function* () {
        switch (input.event.type) {
          case "app_thread.created":
            return yield* normalizeAppThread(input, input.event.appThread);
          case "provider_session.updated":
            return [
              yield* makeDomainEvent(input, {
                type: "provider-session.updated",
                payload: input.event.providerSession,
              }),
            ];
          case "provider_thread.updated": {
            const { providerThread } = input.event;
            const threadId = providerThread.appThreadId ?? input.threadId;
            const decoded = yield* makeDomainEvent(input, {
              type: "provider-thread.updated",
              threadId,
              payload: providerThread,
            });
            // The snapshot codec defaults an absent roster to empty. Metadata
            // observations leave it omitted so the writer preserves the live level.
            const updated =
              providerThread.pendingBackgroundTasks === undefined &&
              decoded.type === "provider-thread.updated"
                ? {
                    ...decoded,
                    payload: { ...decoded.payload, pendingBackgroundTasks: undefined },
                  }
                : decoded;
            return input.event.retainedNativeTurnIds === undefined
              ? [updated]
              : [
                  ...(yield* rollBackRewoundRuns(input, {
                    threadId,
                    providerThreadId: input.event.providerThread.id,
                    retainedNativeTurnIds: new Set(input.event.retainedNativeTurnIds),
                  })),
                  updated,
                ];
          }
          case "provider_turn.updated":
            return [
              ...(["completed", "interrupted", "failed", "cancelled"].includes(
                input.event.providerTurn.status,
              )
                ? yield* dismissNativeRequests(
                    input,
                    input.event.providerTurn.id,
                    input.event.threadId,
                  )
                : []),
              yield* makeDomainEvent(input, {
                type: "provider-turn.updated",
                ...(input.event.threadId === undefined ? {} : { threadId: input.event.threadId }),
                payload: input.event.providerTurn,
                nodeId: input.event.providerTurn.nodeId,
              }),
            ];
          case "node.updated":
            return [
              yield* makeDomainEvent(input, {
                type: "node.updated",
                threadId: input.event.node.threadId,
                payload: input.event.node,
                runId: input.event.node.runId,
                nodeId: input.event.node.id,
              }),
            ];
          case "subagent.updated": {
            const memberEvents = yield* Effect.forEach(
              ProviderAdapter.workflowMemberThreads(input.event),
              (thread) => normalizeAppThread(input, thread),
            );
            return [
              ...memberEvents.flat(),
              yield* makeDomainEvent(input, {
                type: "subagent.updated",
                threadId: input.event.subagent.threadId,
                payload: input.event.subagent,
                runId: input.event.subagent.runId,
                nodeId: input.event.subagent.id,
              }),
            ];
          }
          case "message.delivery.updated":
            return [
              yield* makeDomainEvent(input, {
                type: "message.delivery.updated",
                threadId: input.event.threadId,
                payload: {
                  messageId: input.event.messageId,
                  delivery: input.event.delivery,
                  ...(input.event.nativeItemRef === undefined
                    ? {}
                    : { nativeItemRef: input.event.nativeItemRef }),
                },
              }),
            ];
          case "message.updated":
            return [
              yield* makeDomainEvent(input, {
                type: "message.updated",
                threadId: input.event.message.threadId,
                payload: input.event.message,
                runId: input.event.message.runId,
                nodeId: input.event.message.nodeId,
              }),
            ];
          case "turn_item.updated": {
            const offered = input.event.turnItem;
            const append = input.event.textAppend;
            if (
              input.paragraphText &&
              input.commandId === undefined &&
              append !== undefined &&
              isTurnItemText(offered) &&
              offered.streaming
            ) {
              const head = yield* projections.getTurnItemTextHead(offered.threadId, offered.id);
              if (head !== null && head.offset === append.offset) {
                const appended: OrchestrationV2DomainEvent[] = [];
                // A late paragraph boundary can release a large suffix at once.
                // Keep each event under the public frame budget while committing the flush atomically.
                for (let start = 0; start < append.text.length;) {
                  let end = Math.min(start + 64 * 1024, append.text.length);
                  const last = append.text.charCodeAt(end - 1);
                  if (end < append.text.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
                  appended.push(
                    yield* makeDomainEvent(input, {
                      type: "turn-item.text-appended",
                      threadId: offered.threadId,
                      runId: offered.runId,
                      nodeId: offered.nodeId,
                      payload: {
                        itemId: offered.id,
                        text: append.text.slice(start, end),
                        offset: append.offset + start,
                        revision: head.revision + appended.length + 1,
                        updatedAt: offered.updatedAt,
                      },
                    }),
                  );
                  start = end;
                }
                return appended;
              }
            }
            const item = yield* retainViewedImage(input.event.turnItem).pipe(
              Effect.flatMap(enrichDesktopTool),
            );
            const results = observedTaskResults(item);
            const receipts =
              item.runId === null || results === undefined
                ? { handoffs: [] }
                : yield* delegatedResultReceipts({
                    store: projections,
                    threadId: input.threadId,
                    observedByRunId: item.runId,
                    taskIds: results.results.map((result) => result.taskId),
                    transferIds: results.results.map((result) => result.transferId),
                    observation: results,
                    providerTurnId: item.providerTurnId,
                  });
            return [
              ...(yield* Effect.forEach(receipts.handoffs, (handoff) =>
                makeDomainEvent(input, {
                  type: "context-handoff.updated",
                  payload: handoff,
                  runId: item.runId,
                }),
              )),
              yield* makeDomainEvent(input, {
                type: "turn-item.updated",
                threadId: input.event.turnItem.threadId,
                payload: stripUnservedToolOutputImageBytes(yield* withCompactionTrigger(item)),
                runId: input.event.turnItem.runId,
                nodeId: input.event.turnItem.nodeId,
              }),
            ];
          }
          case "runtime_request.updated": {
            const request = input.event.runtimeRequest;
            const previous = yield* projections.getRuntimeRequest(
              input.event.threadId ?? input.threadId,
              request.id,
            );
            return [
              yield* makeDomainEvent(input, {
                type: "runtime-request.updated",
                ...(input.event.threadId === undefined ? {} : { threadId: input.event.threadId }),
                // Question ownership belongs to the Runtime, independently of provider refreshes.
                payload: { ...request, questionHandoff: previous?.questionHandoff },
                nodeId: request.nodeId,
              }),
            ];
          }
          case "plan.updated": {
            const occurredAt = yield* DateTime.now;
            const plan = input.event.plan;
            const previous =
              plan.kind === "todo_list"
                ? yield* projections.getPlan(plan.threadId, plan.id)
                : undefined;
            const payload =
              plan.kind === "todo_list"
                ? withPlanStepDurations(
                    plan,
                    previous?.kind === "todo_list" ? previous : undefined,
                    occurredAt,
                  )
                : plan;
            return [
              yield* makeDomainEvent(input, {
                type: "plan.updated",
                threadId: plan.threadId,
                payload,
                runId: plan.runId,
                nodeId: plan.nodeId,
                occurredAt,
              }),
            ];
          }
          case "turn.terminal":
            const dismissed = yield* dismissNativeRequests(input, input.event.providerTurnId);
            if (input.event.status !== "failed") {
              return dismissed;
            }
            const occurredAt = yield* DateTime.now;
            // A turn that failed because systemd killed the agent's scope for
            // memory would otherwise read as a plain provider crash.
            const failure = (yield* agentScope.oomKilled(input.threadId))
              ? { ...input.event.failure, message: "Killed: out of memory.", code: "oom_kill" }
              : input.event.failure;
            return [
              ...dismissed,
              yield* makeDomainEvent(input, {
                type: "turn-item.updated",
                payload: makeProviderFailureTurnItem({
                  driver: input.event.driver,
                  threadId: input.threadId,
                  runId: input.runId ?? null,
                  nodeId: input.nodeId ?? null,
                  providerThreadId: input.event.providerThreadId,
                  providerTurnId: input.event.providerTurnId,
                  itemOrdinal: input.event.failureItemOrdinal,
                  failure,
                  ...(input.event.retry === undefined ? {} : { retry: input.event.retry }),
                  ...(input.event.retryStartedAt === undefined
                    ? {}
                    : { retryStartedAt: input.event.retryStartedAt }),
                  occurredAt,
                }),
              }),
            ];
        }
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderEventNormalizeError({
              providerSessionId: input.providerSessionId,
              threadId: input.threadId,
              providerEvent: input.event,
              cause,
            }),
        ),
      );

    return ProviderEventIngestorV2.of({
      declineUnansweredApproval: (input) => {
        const { attemptId, signal, driver, request, node, turnItem } = input;
        const { threadId, runId, id: nodeId } = node;
        const source = {
          threadId,
          providerSessionId: input.providerSessionId,
          providerInstanceId: input.providerInstanceId,
        };
        const events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event> = [
          { type: "node.updated", driver, node },
          { type: "turn_item.updated", driver, turnItem },
          { type: "runtime_request.updated", driver, runtimeRequest: request },
        ];
        return threadCommands
          .withLock(
            threadId,
            Effect.gen(function* () {
              if (runId === null || signal.aborted) return "cancelled" as const;
              // A person's answer is durable before the outbox delivers it to the adapter.
              const current = yield* projections.getRuntimeRequest(threadId, request.id);
              if (current?.status === "resolved") return "answered" as const;
              if (current !== undefined && current.status !== "pending")
                return "cancelled" as const;
              const batches = yield* Effect.forEach(events, (event) =>
                normalize({ ...source, runId, nodeId, event }),
              );
              const result = yield* eventSink.writeIfRunCurrent({
                threadId,
                runId,
                activeAttemptId: attemptId,
                expectedStatus: "running",
                requireApprovalOwner: true,
                guardProviderRequestUpdates: true,
                signal,
                events: batches.flat(),
              });
              return result.storedEvents.length > 0
                ? ("declined" as const)
                : ("cancelled" as const);
            }),
          )
          .pipe(
            Effect.mapError(
              (cause) =>
                new ProviderEventPublishError({
                  providerSessionId: input.providerSessionId,
                  eventCount: events.length,
                  cause,
                }),
            ),
            retryObservation,
          );
      },
      normalize,
      ingestNormalized: (input) =>
        Effect.gen(function* () {
          const events = yield* normalize(input);
          if (events.length === 0) {
            return [];
          }
          const mapWriteError = (cause: unknown) =>
            new ProviderEventPublishError({
              providerSessionId: input.providerSessionId,
              eventCount: events.length,
              cause,
            });
          if (input.writeIfProviderThreadOwner !== undefined) {
            const ownerResult = yield* eventSink
              .writeIfProviderThreadOwner({
                guardProviderRequestUpdates: true,
                ...(input.commandId === undefined ? {} : { commandId: input.commandId }),
                ...input.writeIfProviderThreadOwner,
                events,
              })
              .pipe(Effect.mapError(mapWriteError));
            return ownerResult.storedEvents;
          }
          if (input.writeIfRunCurrent === undefined) {
            return yield* eventSink
              .write({
                guardProviderRequestUpdates: true,
                ...(input.commandId === undefined ? {} : { commandId: input.commandId }),
                events,
              })
              .pipe(Effect.mapError(mapWriteError));
          }
          const result = yield* eventSink
            .writeIfRunCurrent({
              guardProviderRequestUpdates: true,
              ...(input.commandId === undefined ? {} : { commandId: input.commandId }),
              threadId: input.threadId,
              ...input.writeIfRunCurrent,
              events,
            })
            .pipe(Effect.mapError(mapWriteError));
          return result.storedEvents;
        }).pipe(
          Effect.flatMap((storedEvents) =>
            storedEvents.length === 0 || input.event.type !== "subagent.updated"
              ? Effect.succeed(storedEvents)
              : syncSubagentThreadModel(input, input.event.subagent).pipe(
                  Effect.map((synced) => [...storedEvents, ...synced]),
                  Effect.mapError(
                    (cause) =>
                      new ProviderEventPublishError({
                        providerSessionId: input.providerSessionId,
                        eventCount: 1,
                        cause,
                      }),
                  ),
                ),
          ),
          Effect.tap((storedEvents) =>
            Effect.gen(function* () {
              if (storedEvents.length === 0 || input.event.type !== "provider_turn.updated") return;
              const providerTurn = input.event.providerTurn;
              if (
                providerTurn.status !== "completed" &&
                providerTurn.status !== "failed" &&
                providerTurn.status !== "interrupted" &&
                providerTurn.status !== "cancelled"
              )
                return;
              const key = `${input.providerInstanceId}:${providerTurn.id}`;
              if (completedTurnAnalytics.has(key)) return;
              completedTurnAnalytics.add(key);
              if (completedTurnAnalytics.size > 4096) {
                const oldest = completedTurnAnalytics.values().next().value;
                if (oldest !== undefined) completedTurnAnalytics.delete(oldest);
              }
              yield* analytics.record(
                providerTurnAnalyticsProperties({
                  driver: input.event.driver,
                  providerTurn,
                  ...(input.analyticsContext === undefined
                    ? {}
                    : { context: input.analyticsContext }),
                }),
              );
            }),
          ),
          (effect) => {
            if (input.event.type === "app_thread.created")
              return threadCommands.withLock(input.event.appThread.id, effect);
            if (
              input.event.type === "provider_thread.updated" &&
              input.event.retainedNativeTurnIds !== undefined
            )
              return threadCommands.withLock(
                input.event.providerThread.appThreadId ?? input.threadId,
                effect,
              );
            return effect;
          },
        ),
    });
  }),
);
