import { timedDeliveryPhase, type DeliveryAttempt } from "./MessageDeliveryTiming.ts";
import type { ManagedProviderSession } from "./ProviderSessionManager.ts";
import { stopUnfinishedWorkflowMembers } from "@nodex/provider-core/server/workflowRunState";
import { summarizeWorkflowRun } from "./workflowRunPresentation.ts";
import { RuntimeModelPolicy } from "../nodex/ModelPolicy.ts";
import { nodexCreditFailure, nodexProviderEvent } from "../nodex/NodexModelPolicy.ts";
import { makeAssistantStreamingFilter } from "./assistantStreaming.ts";
import { isNativeCompactCommand } from "./nativeMaintenanceCommand.ts";
import { resolveProjectSettings } from "@nodex/runtime-shared/projectSettings";
import {
  isOrchestrationV2WorkActive,
  CommandId,
  type EventId,
  type ModelSelection,
  type NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2CheckpointScope,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2Subagent,
  type OrchestrationV2TurnItem,
  type ProviderSessionId,
  type ProviderThreadId,
  type ProviderTurnId,
  type RunAttemptId,
  type RunId,
  type ThreadId,
  type TurnItemId,
} from "@nodex/runtime-contracts";
import * as Context from "effect/Context";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import type * as Arr from "effect/Array";
import * as Pull from "effect/Pull";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as PubSub from "effect/PubSub";
import {
  answerInTime,
  askAboutAttempt,
  isOutputOverflow,
  retryObservation,
  UNREACHABLE_AGENT_MS,
} from "./ProviderObservation.ts";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CheckpointService from "./CheckpointService.ts";
import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "@nodex/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import { NODEX_FAILURE_CODES } from "@nodex/provider-core/failureCause";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import type { ProjectionStoreV2Error } from "./ProjectionStore.ts";
import {
  makeProviderFailure,
  makeProviderFailureTurnItem,
} from "@nodex/provider-core/server/failure";
import { finishListByReply, stepListEvents } from "./runSteps.ts";
import {
  openRetryRow,
  settleFailedRunAttempt,
  takeOverRetryRow,
  type RunFailureItem,
  withoutRunRecovery,
  type RunRecoveryContext,
} from "./RunRecovery.ts";
import { recoveryStreakAfterItem } from "./RunRecoveryPolicy.ts";
import type { ThreadCommandExecutor } from "./ThreadCommandExecutor.ts";
import * as RunFinalizationService from "./RunFinalization.ts";

export interface ProviderEventRoutingState {
  readonly ownedThreadIds: ReadonlySet<ThreadId>;
  // Set once this run's root turn ended. A child thread created after that
  // belongs to the run that is live then, so this one no longer adopts it,
  // except a workflow member enrolled below: its coordinator keeps this run
  // open, so the member is this run's to follow.
  readonly rootTurnEnded: boolean;
  /** Member thread id to the coordinator child thread that spawned it. */
  readonly workflowMemberParents: ReadonlyMap<ThreadId, ThreadId>;
  /**
   * Subagent nodes this run carries. The conversation forked from one is this run's to follow
   * whenever it starts: a subagent that another subagent launches while the root is idle joins
   * the run that follows its launcher.
   */
  readonly subagentNodeIds: ReadonlySet<NodeId>;
  readonly ownedProviderThreadIds: ReadonlySet<ProviderThreadId>;
  readonly handedOffThreadIds: ReadonlySet<ThreadId>;
  readonly handedOffProviderThreadIds: ReadonlySet<ProviderThreadId>;
  readonly ownedProviderTurnIds: ReadonlySet<ProviderTurnId>;
  readonly inheritedBackgroundTurnItems: ReadonlyMap<TurnItemId, OrchestrationV2Run["id"]>;
  readonly rootProviderTurnId: ProviderTurnId | null;
}

export interface ProviderEventRouteIdentity {
  readonly threadId: ThreadId;
  readonly runId: OrchestrationV2Run["id"];
  readonly attemptId: RunAttemptId;
  readonly providerThreadId: ProviderThreadId;
}

export interface InheritedBackgroundTurnItemRoute {
  readonly id: TurnItemId;
  readonly runId: OrchestrationV2Run["id"];
}

type ProviderTerminalEvent = Extract<
  ProviderAdapter.ProviderAdapterV2Event,
  { readonly type: "turn.terminal" }
>;

function isTerminalProviderTurnStatus(status: OrchestrationV2ProviderTurn["status"]): boolean {
  return (
    status === "completed" ||
    status === "interrupted" ||
    status === "failed" ||
    status === "cancelled"
  );
}

function isSettledSubagentStatus(status: OrchestrationV2Subagent["status"]): boolean {
  return !isOrchestrationV2WorkActive(status);
}

// Turn item types whose lifecycle can outlive the root turn (background
// commands, monitors/dynamic tools, subagent rows). Ingestion must not stop
// while one of these is still non-terminal, or the late completion event is
// dropped and the item spins forever in the projection.
const backgroundCapableTurnItemTypes: ReadonlySet<OrchestrationV2TurnItem["type"]> = new Set([
  "command_execution",
  "dynamic_tool",
  "subagent",
]);

function isSettledTurnItemStatus(status: OrchestrationV2TurnItem["status"]): boolean {
  return !isOrchestrationV2WorkActive(status);
}

function isSettledRunEligibleForInheritedBackground(status: OrchestrationV2Run["status"]): boolean {
  return status === "interrupted" || status === "failed" || status === "cancelled";
}

/**
 * Transfer delivery permission for exact live background items whose original
 * run no longer has a subscriber. Provider sessions are runtime containers and
 * can host multiple provider threads, so the durable provider-thread lineage is
 * the discriminator. Completed, rolled-back, and already-terminal items remain
 * excluded.
 */
export function selectInheritedBackgroundTurnItems(input: {
  readonly threadId: ThreadId;
  readonly currentProviderThreadId: ProviderThreadId;
  readonly currentRunOrdinal: number;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
}): ReadonlyArray<InheritedBackgroundTurnItemRoute> {
  const settledPriorRunIds = new Set(
    input.runs
      .filter(
        (run) =>
          run.threadId === input.threadId &&
          run.ordinal < input.currentRunOrdinal &&
          isSettledRunEligibleForInheritedBackground(run.status),
      )
      .map((run) => run.id),
  );
  return input.turnItems.flatMap((turnItem) =>
    turnItem.threadId === input.threadId &&
    turnItem.providerThreadId === input.currentProviderThreadId &&
    turnItem.runId !== null &&
    settledPriorRunIds.has(turnItem.runId) &&
    backgroundCapableTurnItemTypes.has(turnItem.type) &&
    !isSettledTurnItemStatus(turnItem.status)
      ? [{ id: turnItem.id, runId: turnItem.runId }]
      : [],
  );
}

type SubagentTurnItem = Extract<OrchestrationV2TurnItem, { readonly type: "subagent" }>;

type OpenRunOwnedSubagentProjection = {
  readonly subagents: ReadonlyMap<NodeId, OrchestrationV2Subagent>;
  readonly turnItems: ReadonlyMap<NodeId, SubagentTurnItem>;
  readonly childTurnItems: ReadonlyMap<TurnItemId, OrchestrationV2TurnItem>;
  readonly nodes: ReadonlyMap<NodeId, OrchestrationV2ExecutionNode>;
  /** Child threads once linked by a root-run subagent row; kept for cascade. */
  readonly linkedChildThreadIds: ReadonlySet<ThreadId>;
};

type RunOwnedSubagentTerminalStatus = Extract<
  OrchestrationV2Subagent["status"],
  "interrupted" | "failed" | "cancelled"
>;

function isOpenExecutionNodeStatus(status: OrchestrationV2ExecutionNode["status"]): boolean {
  return status === "pending" || status === "running" || status === "waiting";
}

function isRunOwnedSubagentTerminalStatus(
  status: ProviderTerminalEvent["status"],
): status is RunOwnedSubagentTerminalStatus {
  return status === "interrupted" || status === "failed" || status === "cancelled";
}

function emptyOpenRunOwnedSubagentProjection(): OpenRunOwnedSubagentProjection {
  return {
    subagents: new Map(),
    turnItems: new Map(),
    childTurnItems: new Map(),
    nodes: new Map(),
    linkedChildThreadIds: new Set(),
  };
}

function withLinkedChildThreadId(
  current: OpenRunOwnedSubagentProjection,
  childThreadId: ThreadId | null,
): OpenRunOwnedSubagentProjection {
  if (childThreadId === null || current.linkedChildThreadIds.has(childThreadId)) {
    return current;
  }
  const linkedChildThreadIds = new Set(current.linkedChildThreadIds);
  linkedChildThreadIds.add(childThreadId);
  return { ...current, linkedChildThreadIds };
}

export function cascadeTerminalizeRunOwnedSubagents(input: {
  readonly run: OrchestrationV2Run;
  readonly open: OpenRunOwnedSubagentProjection;
  readonly status: RunOwnedSubagentTerminalStatus;
  readonly completedAt: DateTime.Utc;
  readonly allocateEventId: () => Effect.Effect<EventId, IdAllocator.IdAllocatorV2AllocationError>;
}): Effect.Effect<
  ReadonlyArray<OrchestrationV2DomainEvent>,
  IdAllocator.IdAllocatorV2AllocationError
> {
  return Effect.gen(function* () {
    const events: Array<OrchestrationV2DomainEvent> = [];
    // Prefer lifetime linkage over currently-open rows: subagent/turn-item
    // snapshots may terminalize before the linked child-thread node settles.
    const childThreadIds = new Set(input.open.linkedChildThreadIds);
    for (const item of [...input.open.subagents.values(), ...input.open.turnItems.values()]) {
      if (item.childThreadId !== null) {
        childThreadIds.add(item.childThreadId);
      }
    }
    const memberThreads = new Set(
      [...input.open.subagents.values()].flatMap((task) =>
        (task.workflow?.agents ?? []).flatMap((agent) => agent.childThreadId ?? []),
      ),
    );
    const memberTasks = new Set(
      [...input.open.subagents.values()]
        .filter((task) => task.childThreadId !== null && memberThreads.has(task.childThreadId))
        .map(({ id }) => id),
    );
    const keys = new Set<NodeId>([
      ...input.open.subagents.keys(),
      ...input.open.turnItems.keys(),
      ...input.open.nodes.keys(),
    ]);
    for (const key of keys) {
      const subagent = input.open.subagents.get(key);
      const workflow =
        subagent?.workflow === undefined
          ? undefined
          : stopUnfinishedWorkflowMembers(subagent.workflow);
      if (subagent !== undefined && !isSettledSubagentStatus(subagent.status)) {
        events.push({
          id: yield* input.allocateEventId(),
          type: "subagent.updated",
          threadId: subagent.threadId,
          runId: input.run.id,
          nodeId: subagent.id,
          driver: subagent.driver,
          providerInstanceId: subagent.providerInstanceId,
          occurredAt: input.completedAt,
          payload: {
            ...subagent,
            ...(workflow === undefined ? {} : { workflow }),
            status: memberTasks.has(key) ? "interrupted" : input.status,
            completedAt: input.completedAt,
            updatedAt: input.completedAt,
          },
        });
      }
      const node = input.open.nodes.get(key);
      if (
        node !== undefined &&
        ((node.threadId === input.run.threadId && node.runId === input.run.id) ||
          childThreadIds.has(node.threadId)) &&
        isOpenExecutionNodeStatus(node.status)
      ) {
        events.push({
          id: yield* input.allocateEventId(),
          type: "node.updated",
          threadId: node.threadId,
          runId: node.runId ?? input.run.id,
          nodeId: node.id,
          providerInstanceId: input.run.providerInstanceId,
          occurredAt: input.completedAt,
          payload: {
            ...node,
            status:
              memberTasks.has(key) || memberThreads.has(node.threadId)
                ? "interrupted"
                : input.status,
            completedAt: input.completedAt,
          },
        });
      }
      const turnItem = input.open.turnItems.get(key);
      if (
        turnItem !== undefined &&
        turnItem.runId === input.run.id &&
        !isSettledTurnItemStatus(turnItem.status)
      ) {
        events.push({
          id: yield* input.allocateEventId(),
          type: "turn-item.updated",
          threadId: turnItem.threadId,
          runId: input.run.id,
          ...(turnItem.nodeId === null ? {} : { nodeId: turnItem.nodeId }),
          providerInstanceId: input.run.providerInstanceId,
          occurredAt: input.completedAt,
          payload: {
            ...turnItem,
            ...(workflow !== undefined && turnItem.type === "subagent"
              ? { workflow: summarizeWorkflowRun(workflow) }
              : {}),
            status: input.status,
            completedAt: input.completedAt,
            updatedAt: input.completedAt,
          },
        });
      }
    }
    for (const turnItem of input.open.childTurnItems.values()) {
      if (!childThreadIds.has(turnItem.threadId) || isSettledTurnItemStatus(turnItem.status)) {
        continue;
      }
      events.push({
        id: yield* input.allocateEventId(),
        type: "turn-item.updated",
        threadId: turnItem.threadId,
        runId: turnItem.runId ?? input.run.id,
        ...(turnItem.nodeId === null ? {} : { nodeId: turnItem.nodeId }),
        providerInstanceId: input.run.providerInstanceId,
        occurredAt: input.completedAt,
        payload: {
          ...turnItem,
          ...("streaming" in turnItem ? { streaming: false } : {}),
          status: input.status,
          completedAt: input.completedAt,
          updatedAt: input.completedAt,
        },
      });
    }
    return events;
  });
}

export function finalProviderThreadStatus(
  disposition: ProviderTerminalEvent["threadDisposition"],
): OrchestrationV2ProviderThread["status"] {
  return disposition === "broken" ? "error" : "idle";
}

export function makeProviderEventRoutingState(input: {
  readonly identity: ProviderEventRouteIdentity;
  readonly inheritedBackgroundTurnItems?: ReadonlyArray<InheritedBackgroundTurnItemRoute>;
  readonly providerTurnId: ProviderTurnId | null;
}): ProviderEventRoutingState {
  return {
    ownedThreadIds: new Set([input.identity.threadId]),
    rootTurnEnded: false,
    workflowMemberParents: new Map(),
    subagentNodeIds: new Set(),
    ownedProviderThreadIds: new Set([input.identity.providerThreadId]),
    handedOffThreadIds: new Set(),
    handedOffProviderThreadIds: new Set(),
    ownedProviderTurnIds:
      input.providerTurnId === null ? new Set() : new Set([input.providerTurnId]),
    inheritedBackgroundTurnItems: new Map(
      (input.inheritedBackgroundTurnItems ?? []).map((item) => [item.id, item.runId]),
    ),
    rootProviderTurnId: input.providerTurnId,
  };
}

function followRelatedNativeThread(
  state: ProviderEventRoutingState,
  identity: ProviderEventRouteIdentity,
  related: { readonly threadId: ThreadId; readonly providerThreadId: ProviderThreadId | null },
  follow: boolean,
): ProviderEventRoutingState {
  const changeThread =
    related.threadId !== identity.threadId &&
    (state.ownedThreadIds.has(related.threadId) !== follow ||
      state.handedOffThreadIds.has(related.threadId) === follow);
  const changeProvider =
    related.providerThreadId !== null &&
    related.providerThreadId !== identity.providerThreadId &&
    (state.ownedProviderThreadIds.has(related.providerThreadId) !== follow ||
      state.handedOffProviderThreadIds.has(related.providerThreadId) === follow);
  if (!changeThread && !changeProvider) return state;
  const ownedThreadIds = new Set(state.ownedThreadIds);
  const ownedProviderThreadIds = new Set(state.ownedProviderThreadIds);
  const handedOffThreadIds = new Set(state.handedOffThreadIds);
  const handedOffProviderThreadIds = new Set(state.handedOffProviderThreadIds);
  if (changeThread) {
    if (follow) {
      ownedThreadIds.add(related.threadId);
      handedOffThreadIds.delete(related.threadId);
    } else {
      ownedThreadIds.delete(related.threadId);
      handedOffThreadIds.add(related.threadId);
      for (const [memberId, parentId] of state.workflowMemberParents) {
        if (parentId !== related.threadId) continue;
        ownedThreadIds.delete(memberId);
        handedOffThreadIds.add(memberId);
      }
    }
  }
  if (changeProvider && related.providerThreadId !== null) {
    if (follow) {
      ownedProviderThreadIds.add(related.providerThreadId);
      handedOffProviderThreadIds.delete(related.providerThreadId);
    } else {
      ownedProviderThreadIds.delete(related.providerThreadId);
      handedOffProviderThreadIds.add(related.providerThreadId);
    }
  }
  return {
    ...state,
    ownedThreadIds,
    ownedProviderThreadIds,
    handedOffThreadIds,
    handedOffProviderThreadIds,
  };
}

/**
 * A provider's events with `wakeups` between them. Events are read only when the consumer asks
 * for the next one, as a plain consumer would, because a provider answers live questions about
 * its work, such as whether a Thread still has background work, and those answers must describe
 * what its consumer has seen rather than what a merge read ahead. `delivered` tells whether the
 * provider has already delivered an event the consumer has not read: a stop decided from a live
 * answer then waits for it. Ends with the provider's events.
 */
export const providerEventSource = <A, E, R, B, E2, R2>(
  events: Stream.Stream<A, E, R>,
  wakeups: Stream.Stream<B, E2, R2>,
) => {
  let delivered: Effect.Effect<boolean> = Effect.succeed(false);
  const stream: Stream.Stream<A | B, E | E2, R | R2> = Stream.unwrap(
    Effect.gen(function* () {
      const scope = yield* Effect.scope;
      const pullEvent = yield* Stream.toPull(events);
      const pullWakeup = yield* Stream.toPull(wakeups);
      let eventNext: Fiber.Fiber<Arr.NonEmptyReadonlyArray<A>, E | Cause.Done> | undefined;
      let wakeupNext: Fiber.Fiber<Arr.NonEmptyReadonlyArray<B>, E2 | Cause.Done> | undefined;
      let wakeupsEnded = false;
      // One read at a time; a read that finds an event waiting completes before its fork returns.
      const reading = yield* Semaphore.make(1);
      const readEvent = reading.withPermit(
        Effect.suspend(() =>
          eventNext === undefined
            ? Effect.forkIn(pullEvent, scope, { startImmediately: true }).pipe(
                Effect.map((fiber) => (eventNext = fiber)),
              )
            : Effect.succeed(eventNext),
        ),
      );
      delivered = readEvent.pipe(
        Effect.map((fiber) => {
          const exit = fiber.pollUnsafe();
          return exit !== undefined && !(Exit.isFailure(exit) && Pull.isDoneCause(exit.cause));
        }),
      );
      const pull: Pull.Pull<Arr.NonEmptyReadonlyArray<A | B>, E | E2> = Effect.gen(function* () {
        const event = yield* readEvent;
        if (!wakeupsEnded) wakeupNext ??= yield* Effect.forkIn(pullWakeup, scope);
        const woken =
          wakeupNext !== undefined &&
          (yield* Effect.raceFirst(
            Fiber.await(event).pipe(Effect.as(false)),
            Fiber.await(wakeupNext).pipe(Effect.as(true)),
          ));
        if (woken && wakeupNext !== undefined) {
          const exit = yield* Fiber.await(wakeupNext);
          wakeupNext = undefined;
          if (Exit.isSuccess(exit)) return exit.value;
          if (!Pull.isDoneCause(exit.cause)) return yield* exit;
          wakeupsEnded = true;
          return yield* pull;
        }
        const exit = yield* Fiber.await(event);
        eventNext = undefined;
        return yield* exit;
      });
      return Stream.fromPull(Effect.succeed(pull));
    }),
  );
  return { stream, delivered: Effect.suspend(() => delivered) };
};

export function routeProviderEvent(
  event: ProviderAdapter.ProviderAdapterV2Event,
  input: ProviderEventRouteIdentity,
  state: ProviderEventRoutingState,
): readonly [boolean, ProviderEventRoutingState] {
  const ownsThread = (threadId: ThreadId): boolean => state.ownedThreadIds.has(threadId);
  const ownsChildThread = (threadId: ThreadId): boolean =>
    threadId !== input.threadId && ownsThread(threadId);
  const ownsRun = (runId: string | null): boolean => runId === input.runId;
  const ownsRow = (
    row: { readonly threadId: ThreadId; readonly runId: RunId | null },
    sourceRunId: RunId | undefined,
  ): boolean =>
    sourceRunId === undefined
      ? ownsRun(row.runId) || ownsChildThread(row.threadId)
      : ownsRun(sourceRunId);
  const addProviderThread = (
    providerThreadId: ProviderThreadId,
    base: ProviderEventRoutingState = state,
  ): ProviderEventRoutingState => ({
    ...base,
    ownedProviderThreadIds: new Set([...base.ownedProviderThreadIds, providerThreadId]),
  });
  const addProviderTurn = (
    providerTurnId: ProviderTurnId,
    root: boolean,
  ): ProviderEventRoutingState => ({
    ...state,
    ownedProviderTurnIds: new Set([...state.ownedProviderTurnIds, providerTurnId]),
    rootProviderTurnId: root ? providerTurnId : state.rootProviderTurnId,
  });

  switch (event.type) {
    case "provider_session.updated":
    case "message.delivery.updated":
    case "model_request.reported":
      // The session owner persists status, delivery receipts and model requests once, including
      // those arriving after the original Run subscriber has ended.
      return [false, state];
    case "app_thread.created": {
      if (event.appThread.id === input.threadId) {
        return [true, state];
      }
      const { lineage, forkedFrom } = event.appThread;
      const isOwnedSubagent =
        lineage.relationshipToParent === "subagent" &&
        lineage.parentThreadId !== null &&
        ownsThread(lineage.parentThreadId) &&
        (!state.rootTurnEnded ||
          state.workflowMemberParents.get(event.appThread.id) === lineage.parentThreadId ||
          (forkedFrom?.type === "node" && state.subagentNodeIds.has(forkedFrom.nodeId)));
      if (!isOwnedSubagent) {
        return [false, state];
      }
      return [
        true,
        {
          ...state,
          ownedThreadIds: new Set([...state.ownedThreadIds, event.appThread.id]),
        },
      ];
    }
    case "provider_thread.updated": {
      const belongs =
        state.ownedProviderThreadIds.has(event.providerThread.id) ||
        (event.providerThread.appThreadId !== null && ownsThread(event.providerThread.appThreadId));
      return belongs ? [true, addProviderThread(event.providerThread.id)] : [false, state];
    }
    case "provider_turn.updated": {
      const isRoot = event.providerTurn.runAttemptId === input.attemptId;
      const belongs =
        isRoot ||
        (event.providerTurn.providerThreadId !== input.providerThreadId &&
          state.ownedProviderThreadIds.has(event.providerTurn.providerThreadId)) ||
        state.ownedProviderTurnIds.has(event.providerTurn.id) ||
        (event.threadId !== undefined && ownsChildThread(event.threadId));
      return belongs ? [true, addProviderTurn(event.providerTurn.id, isRoot)] : [false, state];
    }
    case "node.updated": {
      if (!ownsRow(event.node, event.sourceRunId)) return [false, state];
      const carried =
        event.node.kind === "subagent" &&
        ownsRun(event.sourceRunId ?? event.node.runId) &&
        !state.subagentNodeIds.has(event.node.id)
          ? { ...state, subagentNodeIds: new Set([...state.subagentNodeIds, event.node.id]) }
          : state;
      if (event.node.providerThreadId === null) return [true, carried];
      return [true, addProviderThread(event.node.providerThreadId, carried)];
    }
    case "subagent.updated": {
      const belongs = ownsRow(event.subagent, event.sourceRunId);
      const coordinator = event.subagent;
      const sourceRunId =
        event.sourceRunId ?? (coordinator.threadId === input.threadId ? coordinator.runId : null);
      const next =
        coordinator.origin === "provider_native" &&
        sourceRunId !== null &&
        coordinator.childThreadId !== null &&
        (ownsRun(sourceRunId) ||
          ownsChildThread(coordinator.childThreadId) ||
          (coordinator.providerThreadId !== null &&
            state.ownedProviderThreadIds.has(coordinator.providerThreadId))) &&
        isOrchestrationV2WorkActive(coordinator.status)
          ? followRelatedNativeThread(
              state,
              input,
              {
                threadId: coordinator.childThreadId,
                providerThreadId: coordinator.providerThreadId,
              },
              ownsRun(sourceRunId),
            )
          : state;
      if (
        !ownsRun(coordinator.runId) ||
        coordinator.origin !== "provider_native" ||
        coordinator.workflow === undefined ||
        coordinator.childThreadId === null ||
        !next.ownedThreadIds.has(coordinator.childThreadId)
      ) {
        return [belongs && event.workflowMemberThreads === undefined, next];
      }
      // While this run owns the coordinator, it also owns the member identities
      // the coordinator names, including those reported after the root turn ended.
      const workflowMemberParents = new Map(next.workflowMemberParents);
      const ownedThreadIds = new Set(next.ownedThreadIds);
      const handedOffThreadIds = new Set(next.handedOffThreadIds);
      for (const member of coordinator.workflow.agents) {
        if (member.childThreadId === undefined) continue;
        workflowMemberParents.set(member.childThreadId, coordinator.childThreadId);
        ownedThreadIds.add(member.childThreadId);
        handedOffThreadIds.delete(member.childThreadId);
      }
      return [true, { ...next, workflowMemberParents, ownedThreadIds, handedOffThreadIds }];
    }
    case "message.updated":
      return [ownsRun(event.message.runId) || ownsChildThread(event.message.threadId), state];
    case "turn_item.updated": {
      if (ownsRow(event.turnItem, event.sourceRunId)) return [true, state];
      const inheritedRunId = state.inheritedBackgroundTurnItems.get(event.turnItem.id);
      // Preserve the item's original ownership while allowing the one live run
      // to deliver an exact carryover identity selected from the projection.
      const isInheritedBackgroundItem =
        event.turnItem.threadId === input.threadId &&
        event.turnItem.runId !== null &&
        event.turnItem.runId === inheritedRunId &&
        backgroundCapableTurnItemTypes.has(event.turnItem.type);
      if (!isInheritedBackgroundItem) {
        return [false, state];
      }
      if (!isSettledTurnItemStatus(event.turnItem.status)) {
        return [true, state];
      }
      const inheritedBackgroundTurnItems = new Map(state.inheritedBackgroundTurnItems);
      inheritedBackgroundTurnItems.delete(event.turnItem.id);
      return [true, { ...state, inheritedBackgroundTurnItems }];
    }
    case "plan.updated":
      return [ownsRun(event.plan.runId) || ownsChildThread(event.plan.threadId), state];
    case "runtime_request.updated":
      return [
        (event.threadId !== undefined && ownsChildThread(event.threadId)) ||
          (event.runtimeRequest.providerTurnId !== null &&
            state.ownedProviderTurnIds.has(event.runtimeRequest.providerTurnId)),
        state,
      ];
    case "turn.terminal":
      return event.providerTurnId === state.rootProviderTurnId
        ? [true, { ...state, rootTurnEnded: true }]
        : [false, state];
  }
}

export interface RelatedNativeThreadAddress {
  readonly subagentId?: NodeId;
  readonly threadId?: ThreadId;
  readonly providerThreadId?: ProviderThreadId;
}

export type ResolveRelatedNativeThread = (address: RelatedNativeThreadAddress) => Effect.Effect<
  {
    readonly subagentId: NodeId;
    readonly threadId: ThreadId;
    readonly providerThreadId: ProviderThreadId | null;
    readonly sourceRunId: OrchestrationV2Run["id"];
  } | null,
  ProjectionStoreV2Error
>;

function relatedNativeAddress(
  event: ProviderAdapter.ProviderAdapterV2Event,
  identity: ProviderEventRouteIdentity,
): RelatedNativeThreadAddress | null {
  let threadId: ThreadId | null | undefined;
  let providerThreadId: ProviderThreadId | null | undefined;
  switch (event.type) {
    case "provider_thread.updated":
      threadId = event.providerThread.appThreadId;
      providerThreadId = event.providerThread.id;
      break;
    case "provider_turn.updated":
      threadId = event.threadId;
      providerThreadId = event.providerTurn.providerThreadId;
      break;
    case "node.updated":
      threadId = event.node.threadId;
      providerThreadId = event.node.providerThreadId;
      break;
    case "subagent.updated":
      threadId = event.subagent.threadId;
      providerThreadId = event.subagent.providerThreadId;
      break;
    case "message.updated":
      threadId = event.message.threadId;
      break;
    case "turn_item.updated":
      threadId = event.turnItem.threadId;
      providerThreadId = event.turnItem.providerThreadId;
      break;
    case "plan.updated":
      threadId = event.plan.threadId;
      break;
    case "runtime_request.updated":
      threadId = event.threadId;
      break;
    default:
      return null;
  }
  const childThread = threadId && threadId !== identity.threadId ? threadId : undefined;
  const childProviderThread =
    providerThreadId && providerThreadId !== identity.providerThreadId
      ? providerThreadId
      : undefined;
  if (!childThread && !childProviderThread) return null;
  return {
    ...(childThread === undefined ? {} : { threadId: childThread }),
    ...(childProviderThread === undefined ? {} : { providerThreadId: childProviderThread }),
  };
}

/** A resumed native child is resolved only when its actual event arrives. */
export const routeProviderEventWithLookup = Effect.fnUntraced(function* (
  event: ProviderAdapter.ProviderAdapterV2Event,
  identity: ProviderEventRouteIdentity,
  state: ProviderEventRoutingState,
  resolveRelatedNativeThread?: ResolveRelatedNativeThread,
): Effect.fn.Return<readonly [boolean, ProviderEventRoutingState], ProjectionStoreV2Error> {
  const routed = routeProviderEvent(event, identity, state);
  // An actual native resume names its new source before it emits runless child frames.
  // Its exact parent task node can precede the persisted subagent update.
  if (
    resolveRelatedNativeThread !== undefined &&
    event.type === "node.updated" &&
    event.node.kind === "subagent" &&
    event.node.threadId === identity.threadId &&
    event.node.runId !== null &&
    isOrchestrationV2WorkActive(event.node.status)
  ) {
    const related = yield* resolveRelatedNativeThread({ subagentId: event.node.id });
    if (related?.subagentId !== event.node.id) return routed;
    if (
      event.node.runId !== identity.runId &&
      related.sourceRunId !== identity.runId &&
      !state.ownedThreadIds.has(related.threadId) &&
      (related.providerThreadId === null ||
        !state.ownedProviderThreadIds.has(related.providerThreadId))
    )
      return routed;
    return [
      routed[0],
      followRelatedNativeThread(routed[1], identity, related, event.node.runId === identity.runId),
    ];
  }
  if (routed[0] || resolveRelatedNativeThread === undefined) return routed;
  const address = relatedNativeAddress(event, identity);
  if (address === null) return routed;
  if (
    (address.threadId !== undefined && state.handedOffThreadIds.has(address.threadId)) ||
    (address.providerThreadId !== undefined &&
      state.handedOffProviderThreadIds.has(address.providerThreadId))
  )
    return routed;
  const related = yield* resolveRelatedNativeThread(address);
  // A native session broadcasts to successive Run listeners. Only the original Run
  // may recover an unknown child; known background children keep their existing route.
  if (
    related === null ||
    related.sourceRunId !== identity.runId ||
    (address.threadId !== undefined && related.threadId !== address.threadId) ||
    (address.providerThreadId !== undefined &&
      related.providerThreadId !== address.providerThreadId)
  )
    return routed;
  return routeProviderEvent(
    event,
    identity,
    followRelatedNativeThread(routed[1], identity, related, true),
  );
});

/**
 * ERRORS
 */
export class RunExecutionStartError extends Schema.TaggedError<RunExecutionStartError>()(
  "RunExecutionStartError",
  {
    commandId: CommandId,
    runId: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to start orchestration V2 run execution ${this.runId}.`;
  }
}

export class RunExecutionIngestError extends Schema.TaggedError<RunExecutionIngestError>()(
  "RunExecutionIngestError",
  {
    runId: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed while ingesting orchestration V2 run execution ${this.runId}.`;
  }
}

export const RunExecutionServiceV2Error = Schema.Union([
  RunExecutionStartError,
  RunExecutionIngestError,
]);
export type RunExecutionServiceV2Error = typeof RunExecutionServiceV2Error.Type;

/**
 * SERVICE DEFINITION
 */
export interface RunExecutionServiceV2StartRootRunInput {
  readonly observeOnly?: true;
  readonly baseline?: Fiber.Fiber<void, CheckpointService.CheckpointServiceV2Error>;
  readonly timeline?: DeliveryAttempt;
  readonly continuation?: ProviderAdapter.ProviderAdapterV2TurnInput["continuation"];
  readonly recoveryControls?: {
    readonly read: () => Effect.Effect<RunRecoveryContext, ProjectionStoreV2Error>;
    readonly withLock: ThreadCommandExecutor["Service"]["withLock"];
  };
  readonly isRunTerminal?: ProviderAdapter.ProviderAdapterV2TurnInput["isRunTerminal"];
  readonly reportUnavailableSkills?: ProviderAdapter.ProviderAdapterV2TurnInput["reportUnavailableSkills"];
  readonly commandId: CommandId;
  readonly appThread: OrchestrationV2AppThread;
  readonly providerSessionId: ProviderSessionId;
  readonly session: ManagedProviderSession;
  readonly run: OrchestrationV2Run;
  readonly rootNode: OrchestrationV2ExecutionNode;
  readonly checkpointScope: OrchestrationV2CheckpointScope;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly attempt: OrchestrationV2RunAttempt;
  readonly attemptId: RunAttemptId;
  readonly providerTurnOrdinal: number;
  readonly nativeThreadHasTurns?: boolean;
  readonly loadInheritedBackgroundTurnItems?: () => Effect.Effect<
    ReadonlyArray<InheritedBackgroundTurnItemRoute>,
    unknown
  >;
  readonly resolveRelatedNativeThread?: ResolveRelatedNativeThread;
  readonly publishRunning?: Effect.Effect<boolean, EventSink.EventSinkV2Error>;
  readonly shouldStartProviderTurn?: () => Effect.Effect<boolean, ProjectionStoreV2Error>;
  readonly shouldFinalizeRun?: () => Effect.Effect<boolean, ProjectionStoreV2Error>;
  readonly hasUnpairedRunInterruptRequest?: () => Effect.Effect<boolean>;
  readonly message: ProviderAdapter.ProviderAdapterV2TurnMessage &
    Pick<OrchestrationV2ConversationMessage, "delivery">;
  readonly modelSelection: ModelSelection;
  readonly runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy;
}

export interface RunObserver {
  readonly runId: OrchestrationV2Run["id"];
  readonly attemptId: RunAttemptId;
}

interface OwnedRunObserver extends RunObserver {
  starting: boolean;
  stream: { fiber?: Fiber.Fiber<void, unknown> } | undefined;
}

export interface RunExecutionServiceV2Shape {
  /**
   * Stops following every reply and follows no other. It comes before any session closes: a reply
   * whose session closes while it is followed is recorded as ended, and an ended reply does not go
   * on after a restart.
   */
  readonly shutdown: Effect.Effect<void>;
  readonly stopObserving: (
    runId: OrchestrationV2Run["id"],
    attemptId: RunAttemptId,
  ) => Effect.Effect<void>;
  readonly observers: Effect.Effect<ReadonlyArray<RunObserver>>;
  readonly livenessSignals: Stream.Stream<void>;
  readonly startRootRun: (
    input: RunExecutionServiceV2StartRootRunInput,
  ) => Effect.Effect<void, RunExecutionServiceV2Error>;
}

export class RunExecutionServiceV2 extends Context.Service<
  RunExecutionServiceV2,
  RunExecutionServiceV2Shape
>()("nodex/runtime/orchestration-v2/RunExecutionService/RunExecutionServiceV2") {}

/**
 * IMPLEMENTATIONS
 */
export const layer: Layer.Layer<
  RunExecutionServiceV2,
  never,
  | CheckpointService.CheckpointServiceV2
  | EventSink.EventSinkV2
  | IdAllocator.IdAllocatorV2
  | ProviderEventIngestor.ProviderEventIngestorV2
  | ServerSettings.ServerSettingsService
  | McpAppModelContext.McpAppModelContext
> = Layer.effect(
  RunExecutionServiceV2,
  Effect.gen(function* () {
    const checkpointService = yield* CheckpointService.CheckpointServiceV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const providerEventIngestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    const mcpAppModelContext = yield* McpAppModelContext.McpAppModelContext;
    const finalizationObserver = yield* RunFinalizationService.RunFinalizationObserver;
    const modelPolicy = yield* RuntimeModelPolicy;
    // An adapter keeps a turn's input for as long as it keeps the turn. Built here, this check
    // holds on to nothing else of the reply that started it.
    const modelAdmission =
      (selection: ModelSelection, origin: NonNullable<OrchestrationV2Run["modelPolicyOrigin"]>) =>
      (model: string) =>
        modelPolicy.assert({ ...selection, model }, origin);

    // Every observer works in this scope, never beyond it.
    const observation = yield* Scope.fork(yield* Effect.scope, "parallel");
    const observers = yield* Ref.make(new Map<OrchestrationV2Run["id"], OwnedRunObserver>());
    const releaseObserverIfIdle = (owner: OwnedRunObserver) =>
      Ref.update(observers, (current) => {
        if (owner.starting || owner.stream !== undefined || current.get(owner.runId) !== owner)
          return current;
        const next = new Map(current);
        next.delete(owner.runId);
        return next;
      });
    const livenessSignals = yield* PubSub.unbounded<void>();

    // Root provider outcomes, including synthetic start/observation failures, converge here.
    // Recovery policy must decide whether to keep the Run live before building finalization events.
    const writeFinalRunEvents = (input: {
      readonly run: OrchestrationV2Run;
      readonly rootNode: OrchestrationV2ExecutionNode;
      readonly checkpointScope: OrchestrationV2CheckpointScope;
      readonly providerThread: OrchestrationV2ProviderThread;
      readonly attempt: OrchestrationV2RunAttempt;
      readonly shouldFinalizeRun?: () => Effect.Effect<boolean, ProjectionStoreV2Error>;
      readonly hasUnpairedRunInterruptRequest?: () => Effect.Effect<boolean>;
      readonly openRunOwnedSubagents?: OpenRunOwnedSubagentProjection;
      readonly terminal: ProviderTerminalEvent;
      readonly failureItemPersisted: boolean;
      readonly refreshAfterTurn: Effect.Effect<void>;
      readonly writeIfRunCurrent?: {
        readonly activeAttemptId: RunAttemptId;
        readonly expectedStatus: OrchestrationV2Run["status"];
      };
    }) =>
      Effect.gen(function* () {
        const completedAt = yield* DateTime.now;
        const finalizedAttempt: OrchestrationV2RunAttempt | null = {
          ...input.attempt,
          status: input.terminal.status,
          completedAt,
        };
        const shouldFinalizeRun =
          input.shouldFinalizeRun === undefined ? true : yield* input.shouldFinalizeRun();
        if (!shouldFinalizeRun) {
          // Superseded attempt (steer / selection restart). Emit
          // run_interrupt_result only when hard Stop left an unpaired request
          // for this run; plain steers and already-paired stops emit nothing.
          if (input.terminal.status === "interrupted") {
            const hasUnpairedRequest =
              input.hasUnpairedRunInterruptRequest === undefined
                ? false
                : yield* input.hasUnpairedRunInterruptRequest();
            if (hasUnpairedRequest) {
              yield* eventSink.writeWithEffects({
                effects: [],
                events: [
                  {
                    id: yield* idAllocator.allocate.event({ threadId: input.run.threadId }),
                    type: "turn-item.updated" as const,
                    threadId: input.run.threadId,
                    runId: input.run.id,
                    nodeId: input.rootNode.id,
                    providerInstanceId: input.run.providerInstanceId,
                    occurredAt: completedAt,
                    payload: makeInterruptResultTurnItem({
                      idAllocator,
                      run: input.run,
                      rootNode: input.rootNode,
                      providerThread: input.providerThread,
                      completedAt,
                    }),
                  },
                ],
              });
              yield* input.refreshAfterTurn;
            }
          }
          return;
        }
        const allocateEventId = () => idAllocator.allocate.event({ threadId: input.run.threadId });
        const open = input.openRunOwnedSubagents ?? emptyOpenRunOwnedSubagentProjection();
        const hasOpenSubagentProjection =
          open.subagents.size > 0 ||
          open.turnItems.size > 0 ||
          open.childTurnItems.size > 0 ||
          open.nodes.size > 0;
        const cascadedSubagentEvents =
          isRunOwnedSubagentTerminalStatus(input.terminal.status) && hasOpenSubagentProjection
            ? yield* cascadeTerminalizeRunOwnedSubagents({
                run: input.run,
                open,
                status: input.terminal.status,
                completedAt,
                allocateEventId,
              })
            : [];
        const persistedStatus =
          input.terminal.status === "completed" ? "waiting" : input.terminal.status;
        // Completion cohorts are advanced by Orchestrator while a provider
        // turn is in flight. Do not replay the run snapshot captured at start
        // over a newer acknowledgement, successor, or Stop barrier.
        const { delegatedCompletion: _delegatedCompletion, ...runWithoutDelegatedCompletion } =
          input.run;
        const finalizedRun: OrchestrationV2Run = {
          ...runWithoutDelegatedCompletion,
          status: persistedStatus,
          completedAt: input.terminal.status === "completed" ? null : completedAt,
        };
        const finalizedRootNode: OrchestrationV2ExecutionNode = {
          ...input.rootNode,
          status: persistedStatus,
          completedAt: input.terminal.status === "completed" ? null : completedAt,
          checkpointScopeId: input.checkpointScope.id,
        };
        const finalizedProviderThread: OrchestrationV2ProviderThread = {
          ...input.providerThread,
          pendingBackgroundTasks: undefined,
          status: finalProviderThreadStatus(input.terminal.threadDisposition),
          updatedAt: completedAt,
        };
        const runEventId = yield* allocateEventId();
        const nodeEventId = yield* allocateEventId();
        const providerThreadEventId = yield* allocateEventId();
        const checkpointCaptureCommandId = CommandId.make(
          `command:effect:checkpoint.capture:${input.run.id}`,
        );
        // Stopped runs capture too: their checkpoint is the rollback point for
        // the next message. The capture is enqueued with these terminal events,
        // ahead of any later run's start on this thread's effect lane.
        const finalization = {
          effects:
            input.terminal.status === "completed" ||
            input.terminal.status === "interrupted" ||
            input.terminal.status === "cancelled"
              ? [
                  {
                    id: `effect:checkpoint.capture:${input.run.id}`,
                    commandId: checkpointCaptureCommandId,
                    threadId: input.run.threadId,
                    request: {
                      type: "checkpoint.capture" as const,
                      runId: input.run.id,
                      scopeId: input.checkpointScope.id,
                    },
                  },
                ]
              : [],
          events: [
            // Terminalize open run-owned subagent rows before the root run
            // settles so projections never keep a forever-running subagent card.
            ...cascadedSubagentEvents,
            ...(finalizedAttempt === null
              ? []
              : [
                  {
                    id: yield* allocateEventId(),
                    type: "run-attempt.updated" as const,
                    threadId: input.run.threadId,
                    runId: input.run.id,
                    nodeId: input.rootNode.id,
                    providerInstanceId: input.run.providerInstanceId,
                    occurredAt: completedAt,
                    payload: finalizedAttempt,
                  },
                ]),
            ...(input.terminal.status === "interrupted"
              ? [
                  {
                    id: yield* allocateEventId(),
                    type: "turn-item.updated" as const,
                    threadId: input.run.threadId,
                    runId: input.run.id,
                    nodeId: input.rootNode.id,
                    providerInstanceId: input.run.providerInstanceId,
                    occurredAt: completedAt,
                    payload: makeInterruptResultTurnItem({
                      idAllocator,
                      run: input.run,
                      rootNode: input.rootNode,
                      providerThread: input.providerThread,
                      completedAt,
                    }),
                  },
                ]
              : []),
            ...(input.terminal.status === "failed" && !input.failureItemPersisted
              ? [
                  {
                    id: yield* allocateEventId(),
                    type: "turn-item.updated" as const,
                    threadId: input.run.threadId,
                    runId: input.run.id,
                    nodeId: input.rootNode.id,
                    providerInstanceId: input.run.providerInstanceId,
                    occurredAt: completedAt,
                    payload: makeProviderFailureTurnItem({
                      driver: input.terminal.driver,
                      threadId: input.run.threadId,
                      runId: input.run.id,
                      nodeId: input.rootNode.id,
                      providerThreadId: input.terminal.providerThreadId,
                      providerTurnId: input.terminal.providerTurnId,
                      itemOrdinal: input.terminal.failureItemOrdinal,
                      failure: nodexCreditFailure(
                        input.run.providerInstanceId,
                        input.terminal.failure,
                      ),
                      occurredAt: completedAt,
                    }),
                  },
                ]
              : []),
            {
              id: runEventId,
              type: "run.updated",
              threadId: input.run.threadId,
              runId: input.run.id,
              nodeId: input.rootNode.id,
              providerInstanceId: input.run.providerInstanceId,
              occurredAt: completedAt,
              payload: finalizedRun,
            },
            {
              id: nodeEventId,
              type: "node.updated",
              threadId: input.run.threadId,
              runId: input.run.id,
              nodeId: input.rootNode.id,
              providerInstanceId: input.run.providerInstanceId,
              occurredAt: completedAt,
              payload: finalizedRootNode,
            },
            {
              id: providerThreadEventId,
              type: "provider-thread.updated",
              threadId: input.run.threadId,
              providerInstanceId: input.run.providerInstanceId,
              occurredAt: completedAt,
              payload: finalizedProviderThread,
            },
          ],
        } satisfies Parameters<typeof eventSink.writeWithEffects>[0];
        if (input.writeIfRunCurrent !== undefined) {
          const result = yield* eventSink.writeIfRunCurrent({
            threadId: input.run.threadId,
            runId: input.run.id,
            activeAttemptId: input.writeIfRunCurrent.activeAttemptId,
            expectedStatus: input.writeIfRunCurrent.expectedStatus,
            events: finalization.events,
            effects: finalization.effects,
          });
          if (!result.committed) {
            return;
          }
        } else {
          yield* eventSink.writeWithEffects(finalization);
        }
        yield* input.refreshAfterTurn;
      });

    return RunExecutionServiceV2.of({
      shutdown: Scope.close(observation, Exit.void),
      stopObserving: (runId, attemptId) =>
        Ref.get(observers).pipe(
          Effect.flatMap((current) => {
            const observer = current.get(runId);
            const fiber = observer?.stream?.fiber;
            return observer?.attemptId === attemptId && fiber !== undefined
              ? Fiber.interrupt(fiber).pipe(Effect.asVoid)
              : Effect.void;
          }),
        ),
      observers: Ref.get(observers).pipe(Effect.map((entries) => [...entries.values()])),
      livenessSignals: Stream.fromPubSub(livenessSignals),
      startRootRun: (input) =>
        Effect.gen(function* () {
          const owner: OwnedRunObserver = {
            runId: input.run.id,
            attemptId: input.attempt.id,
            starting: true,
            stream: undefined,
          };
          const claimed = yield* Effect.acquireRelease(
            Ref.modify(observers, (current) =>
              current.get(owner.runId)?.attemptId === owner.attemptId
                ? ([false, current] as const)
                : ([true, new Map(current).set(owner.runId, owner)] as const),
            ),
            (claimed) =>
              Effect.suspend(() => {
                if (!claimed) return Effect.void;
                owner.starting = false;
                return releaseObserverIfIdle(owner);
              }),
          );
          if (!claimed) return;
          const published = yield* (input.publishRunning ?? Effect.succeed(true)).pipe(
            Effect.mapError(
              (cause) =>
                new RunExecutionStartError({
                  commandId: input.commandId,
                  runId: input.run.id,
                  cause,
                }),
            ),
          );
          if (!published) return;
          let boundProviderTurnId = input.attempt.providerTurnId;
          // Startup failure and stream shutdown can report the same attempt.
          const refreshAfterTurn = yield* Effect.cached(
            finalizationObserver.refreshAfterTurn(input.appThread.projectId).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("failed to refresh pull requests after run termination", {
                  threadId: input.run.threadId,
                  runId: input.run.id,
                  cause,
                }),
              ),
            ),
          );
          const makeFailedTerminalEvent = (
            failure: OrchestrationV2ProviderFailure,
            failureItemOrdinal: number,
          ): ProviderTerminalEvent => ({
            type: "turn.terminal",
            driver: input.providerThread.driver,
            providerThreadId: input.providerThread.id,
            providerTurnId:
              boundProviderTurnId ??
              idAllocator.derive.providerTurn({
                driver: input.providerThread.driver,
                nativeTurnId: `failed:${input.attempt.id}`,
              }),
            runOrdinal: input.run.ordinal,
            failureItemOrdinal,
            status: "failed",
            failure,
            threadDisposition: "reusable",
          });
          const responseStreamingMode = yield* Effect.gen(function* () {
            const responseStreamingMode = yield* serverSettings.getSettings.pipe(
              Effect.map(
                (settings) =>
                  resolveProjectSettings(settings, input.appThread.projectId).settings
                    .responseStreamingMode,
              ),
            );
            if (
              input.shouldStartProviderTurn !== undefined &&
              !(yield* input.shouldStartProviderTurn())
            ) {
              return null;
            }
            return responseStreamingMode;
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.gen(function* () {
                if (Cause.hasInterruptsOnly(cause)) {
                  return yield* Effect.failCause(cause);
                }
                yield* Effect.logError("orchestration V2 run preparation failed", {
                  runId: input.run.id,
                  cause,
                });
                yield* writeFinalRunEvents({
                  run: input.run,
                  rootNode: input.rootNode,
                  checkpointScope: input.checkpointScope,
                  providerThread: input.providerThread,
                  attempt: input.attempt,
                  terminal: makeFailedTerminalEvent(
                    makeProviderFailure({
                      cause: Cause.squash(cause),
                      message: "Run preparation failed.",
                      class: "unknown",
                    }),
                    input.providerTurnOrdinal * 100 + 1,
                  ),
                  failureItemPersisted: false,
                  refreshAfterTurn,
                  writeIfRunCurrent: {
                    activeAttemptId: input.attemptId,
                    expectedStatus: "running",
                  },
                });
                return null;
              }),
            ),
            Effect.mapError(
              (cause) =>
                new RunExecutionStartError({
                  commandId: input.commandId,
                  runId: input.run.id,
                  cause,
                }),
            ),
          );
          if (responseStreamingMode === null) {
            return;
          }
          let runSnapshot = input.run;
          const terminalEvent = yield* Ref.make<ProviderTerminalEvent | null>(null);
          const latestTurnItemOrdinal = yield* Ref.make(input.providerTurnOrdinal * 100);
          const latestProviderThread = yield* Ref.make(input.providerThread);
          const routeIdentity: ProviderEventRouteIdentity = {
            threadId: input.run.threadId,
            runId: input.run.id,
            attemptId: input.attempt.id,
            providerThreadId: input.providerThread.id,
          };
          let eventSubscription =
            input.session.subscribeEvents === undefined
              ? { events: input.session.events, close: Effect.void }
              : yield* input.session.subscribeEvents(input.run.threadId);
          const inheritedBackgroundTurnItems = yield* retryObservation(
            input.loadInheritedBackgroundTurnItems?.() ?? Effect.succeed([]),
          ).pipe(
            Effect.onError(() => eventSubscription.close),
            Effect.mapError(
              (cause) =>
                new RunExecutionStartError({
                  commandId: input.commandId,
                  runId: input.run.id,
                  cause,
                }),
            ),
          );
          const inheritedBackgroundTurnItemsById = new Map(
            inheritedBackgroundTurnItems.map((item) => [item.id, item.runId]),
          );
          const eventRouting = yield* Ref.make<ProviderEventRoutingState>(
            makeProviderEventRoutingState({
              identity: routeIdentity,
              inheritedBackgroundTurnItems,
              providerTurnId: input.attempt.providerTurnId,
            }),
          );
          const rootTerminalSeen = yield* Ref.make(false);
          const rootRunFinalized = yield* Ref.make(false);
          /** Set when a failed attempt leaves the reply to another attempt. */
          let recoveryScheduled = false;
          const providerThreadOwnerLost = yield* Ref.make(false);
          const activeChildProviderTurns = yield* Ref.make<ReadonlySet<ProviderTurnId>>(new Set());
          const activeChildSubagents = yield* Ref.make<ReadonlySet<NodeId>>(new Set());
          const activeBackgroundTurnItems = yield* Ref.make<
            ReadonlySet<OrchestrationV2TurnItem["id"]>
          >(new Set(inheritedBackgroundTurnItemsById.keys()));
          const openRunOwnedSubagents = yield* Ref.make(emptyOpenRunOwnedSubagentProjection());
          // All root outcomes pass here. A recovery policy can intercept a failed terminal
          // before writeFinalRunEvents commits the Run's final outcome.
          const finalizeRootRun = (
            terminal: ProviderTerminalEvent,
            failureItemPersisted = terminal.status === "failed",
            skipOwnershipRead = false,
          ) =>
            Effect.gen(function* () {
              if (yield* Ref.get(rootRunFinalized)) {
                return;
              }
              const providerThread = yield* Ref.get(latestProviderThread);
              const openSubagents = yield* Ref.get(openRunOwnedSubagents);
              const finishRun = Effect.gen(function* () {
                yield* writeFinalRunEvents({
                  run: runSnapshot,
                  rootNode: input.rootNode,
                  checkpointScope: input.checkpointScope,
                  providerThread,
                  attempt: { ...input.attempt, providerTurnId: boundProviderTurnId },
                  ...(input.shouldFinalizeRun === undefined || skipOwnershipRead
                    ? {}
                    : {
                        shouldFinalizeRun: input.shouldFinalizeRun,
                        // Stop may commit between the ownership read and this
                        // terminal write. Gate the events and checkpoint together.
                        writeIfRunCurrent: {
                          activeAttemptId: input.attempt.id,
                          expectedStatus: "running" as const,
                        },
                      }),
                  ...(input.hasUnpairedRunInterruptRequest === undefined
                    ? {}
                    : {
                        hasUnpairedRunInterruptRequest: input.hasUnpairedRunInterruptRequest,
                      }),
                  openRunOwnedSubagents: openSubagents,
                  terminal,
                  failureItemPersisted,
                  ...(skipOwnershipRead
                    ? {
                        writeIfRunCurrent: {
                          activeAttemptId: input.attempt.id,
                          expectedStatus: "running" as const,
                        },
                      }
                    : {}),
                  refreshAfterTurn,
                }).pipe(
                  Effect.mapError(
                    (cause) => new RunExecutionIngestError({ runId: input.run.id, cause }),
                  ),
                );
                if (isRunOwnedSubagentTerminalStatus(terminal.status)) {
                  yield* Ref.set(openRunOwnedSubagents, emptyOpenRunOwnedSubagentProjection());
                }
                yield* Ref.set(rootRunFinalized, true);
              });
              if (input.recoveryControls !== undefined) {
                const context = yield* input.recoveryControls.read();
                const current = context.runs.find((run) => run.id === input.run.id);
                if (current?.activeAttemptId !== input.attempt.id || current.status !== "running") {
                  yield* Ref.set(rootRunFinalized, true);
                  return;
                }
                runSnapshot = current;
                const alreadyFailedAttempt = context.attempts.some(
                  (attempt) =>
                    attempt.id === current.activeAttemptId && attempt.status === "failed",
                );
                // A missing/settled timer must not re-schedule the same failed attempt forever.
                // Liveness settles its recorded failure rather than consuming another retry budget.
                if (
                  alreadyFailedAttempt &&
                  current.recovery !== undefined &&
                  terminal.status === "failed"
                )
                  terminal = { ...terminal, failure: current.recovery.failure };
                const now = yield* DateTime.now;
                // Normalize before policy so OOM and provider evidence take the same path.
                const normalized = yield* providerEventIngestor.normalize({
                  providerSessionId: input.providerSessionId,
                  providerInstanceId: current.providerInstanceId,
                  threadId: current.threadId,
                  runId: current.id,
                  nodeId: input.rootNode.id,
                  event: terminal,
                });
                const failureEvent = normalized.find(
                  (event) => event.type === "turn-item.updated" && event.payload.type === "error",
                );
                const finalize = Effect.fnUntraced(function* (failureItem?: RunFailureItem) {
                  const retryRows = context.turnItems.filter(
                    (item) =>
                      item.id !== failureItem?.id &&
                      item.runId === current.id &&
                      item.type === "error" &&
                      item.retry !== undefined &&
                      item.status === "running",
                  );
                  const retryEvents = yield* Effect.forEach(retryRows, (item) =>
                    Effect.gen(function* () {
                      return {
                        id: yield* idAllocator.allocate.event({ threadId: current.threadId }),
                        type: "turn-item.updated" as const,
                        threadId: current.threadId,
                        runId: current.id,
                        ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
                        providerInstanceId: current.providerInstanceId,
                        occurredAt: now,
                        payload: {
                          ...item,
                          status:
                            terminal.status === "completed"
                              ? ("completed" as const)
                              : terminal.status === "failed"
                                ? ("failed" as const)
                                : ("cancelled" as const),
                          completedAt: now,
                          updatedAt: now,
                        },
                      };
                    }),
                  );
                  const list = context.turnItems.findLast(
                    (item) => item.type === "todo_list" && item.runId === current.id,
                  );
                  const finishedList =
                    terminal.status === "completed" && list?.type === "todo_list"
                      ? finishListByReply(list, now)
                      : null;
                  const listEvents = yield* Effect.forEach(
                    finishedList === null
                      ? []
                      : stepListEvents(finishedList, current.providerInstanceId, now),
                    (event) =>
                      idAllocator.allocate
                        .event({ threadId: current.threadId })
                        .pipe(Effect.map((id) => ({ ...event, id }))),
                  );
                  yield* eventSink.writeIfRunCurrent({
                    threadId: current.threadId,
                    runId: current.id,
                    activeAttemptId: input.attempt.id,
                    expectedStatus: "running",
                    events: [
                      ...normalized.filter((event) => event !== failureEvent),
                      ...listEvents,
                      ...(failureEvent?.type === "turn-item.updated" && failureItem !== undefined
                        ? [{ ...failureEvent, payload: failureItem }]
                        : []),
                      ...retryEvents,
                    ],
                  });
                  failureItemPersisted = failureEvent !== undefined;
                  runSnapshot = withoutRunRecovery(current);
                  yield* finishRun;
                });
                if (terminal.status !== "failed") {
                  yield* finalize();
                  return;
                }
                const failure =
                  failureEvent?.type === "turn-item.updated" &&
                  failureEvent.payload.type === "error"
                    ? failureEvent.payload.failure
                    : terminal.failure;
                terminal = { ...terminal, failure };
                const attemptItem =
                  failureEvent?.type === "turn-item.updated" &&
                  failureEvent.payload.type === "error"
                    ? failureEvent.payload
                    : makeProviderFailureTurnItem({
                        driver: terminal.driver,
                        threadId: current.threadId,
                        runId: current.id,
                        nodeId: input.rootNode.id,
                        providerThreadId: terminal.providerThreadId,
                        providerTurnId: terminal.providerTurnId,
                        itemOrdinal: terminal.failureItemOrdinal,
                        failure,
                        occurredAt: now,
                      });
                const item = continuedRetryRow
                  ? takeOverRetryRow(continuedRetryRow, attemptItem)
                  : attemptItem;
                const turn = context.providerTurns.find(
                  (turn) => turn.id === terminal.providerTurnId,
                );
                recoveryScheduled = yield* settleFailedRunAttempt({
                  ids: idAllocator,
                  sink: eventSink,
                  context,
                  run: current,
                  attempt: { ...input.attempt, providerTurnId: terminal.providerTurnId },
                  rootNode: input.rootNode,
                  failureItem: item,
                  now,
                  events: normalized.filter((event) => event !== failureEvent),
                  providerThread,
                  providerTurn: {
                    id: terminal.providerTurnId,
                    providerThreadId: terminal.providerThreadId,
                    nodeId: input.rootNode.id,
                    runAttemptId: input.attempt.id,
                    nativeTurnRef: turn?.nativeTurnRef ?? null,
                    ordinal: turn?.ordinal ?? input.providerTurnOrdinal,
                    startedAt: turn?.startedAt ?? input.attempt.startedAt,
                    status: "failed",
                    completedAt: now,
                  },
                  finalize,
                });
                // The durable timer or final outcome now owns liveness.
                yield* Ref.set(rootRunFinalized, true);
                return;
              }
              yield* finishRun;
            }).pipe(
              (effect) => input.recoveryControls?.withLock(input.run.threadId, effect) ?? effect,
            );
          // Undefined until this attempt first reports trouble of its own; null when no earlier
          // failure was still open then.
          let continuedRetryRow: RunFailureItem | null | undefined;
          // The row this attempt's output resolved, until the Agent reports new trouble.
          let resolvedRetryRow: RunFailureItem | undefined;
          const projectProviderRow = Effect.fnUntraced(function* (
            event: ProviderAdapter.ProviderAdapterV2Event,
          ) {
            if (event.type !== "turn_item.updated") return event;
            // Adapters report a live task before its row. Carry its Stop target with the row
            // so a transcript page needs no second read of the subagent.
            if (event.turnItem.type === "subagent") {
              const item = event.turnItem;
              const task = (yield* Ref.get(openRunOwnedSubagents)).subagents.get(item.subagentId);
              if (
                task?.stoppable === undefined ||
                task.runId !== item.runId ||
                task.threadId !== item.threadId
              )
                return event;
              return { ...event, turnItem: { ...item, stoppable: task.stoppable } };
            }
            // The Agent's own retries report in the row an earlier attempt left open.
            if (
              input.recoveryControls === undefined ||
              input.attempt.reason !== "provider_recovery" ||
              event.turnItem.type !== "error" ||
              event.turnItem.runId !== input.run.id ||
              event.turnItem.nodeId !== input.rootNode.id
            )
              return event;
            if (continuedRetryRow === undefined) {
              const { turnItems } = yield* input.recoveryControls.read();
              continuedRetryRow = openRetryRow(turnItems, input.run.id) ?? null;
            }
            // The Agent may settle its own retry only after the output that resolved the row.
            if (event.turnItem.status === "running") resolvedRetryRow = undefined;
            const row = continuedRetryRow ?? resolvedRetryRow;
            return row === undefined
              ? event
              : { ...event, turnItem: takeOverRetryRow(row, event.turnItem) };
          });
          // Only a provider recovery attempt with a recorded streak clears it, under the Thread lock.
          const recoveryStreakMayClear = () =>
            input.recoveryControls !== undefined &&
            runSnapshot.recovery !== undefined &&
            input.attempt.reason === "provider_recovery";
          const clearRecoveryAfterOutput = (event: ProviderAdapter.ProviderAdapterV2Event) =>
            Effect.gen(function* () {
              if (
                input.recoveryControls === undefined ||
                !recoveryStreakMayClear() ||
                event.type !== "turn_item.updated" ||
                event.turnItem.runId !== input.run.id ||
                event.turnItem.nodeId !== input.rootNode.id ||
                recoveryStreakAfterItem(input.run.recovery ?? null, event.turnItem) !== null
              )
                return;
              const context = yield* input.recoveryControls.read();
              const current = context.runs.find((run) => run.id === input.run.id);
              if (
                current?.activeAttemptId !== input.attempt.id ||
                current.status !== "running" ||
                current.recovery === undefined
              )
                return;
              const now = yield* DateTime.now;
              const items = context.turnItems.filter(
                (item) =>
                  item.runId === current.id &&
                  item.type === "error" &&
                  item.retry !== undefined &&
                  item.status === "running",
              );
              const events = yield* Effect.forEach(items, (item) =>
                Effect.gen(function* () {
                  return {
                    id: yield* idAllocator.allocate.event({ threadId: current.threadId }),
                    type: "turn-item.updated" as const,
                    threadId: current.threadId,
                    runId: current.id,
                    ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
                    providerInstanceId: current.providerInstanceId,
                    occurredAt: now,
                    payload: {
                      ...item,
                      status: "completed" as const,
                      completedAt: now,
                      updatedAt: now,
                    },
                  };
                }),
              );
              const clearedRun = withoutRunRecovery(current);
              yield* eventSink.writeIfRunCurrent({
                threadId: current.threadId,
                runId: current.id,
                activeAttemptId: input.attempt.id,
                expectedStatus: "running",
                events: [
                  ...events,
                  {
                    id: yield* idAllocator.allocate.event({ threadId: current.threadId }),
                    type: "run.updated",
                    threadId: current.threadId,
                    runId: current.id,
                    ...(input.rootNode.id === null ? {} : { nodeId: input.rootNode.id }),
                    providerInstanceId: current.providerInstanceId,
                    occurredAt: now,
                    payload: clearedRun,
                  },
                ],
              });
              // Keep the local streak until its durable clear succeeds so SQL retries can replay it.
              runSnapshot = clearedRun;
              // Trouble after this output is a new interruption, with a row of its own.
              resolvedRetryRow = continuedRetryRow ?? undefined;
              continuedRetryRow = null;
            }).pipe((effect) =>
              input.recoveryControls !== undefined && recoveryStreakMayClear()
                ? input.recoveryControls.withLock(input.run.threadId, effect)
                : effect,
            );
          const trackChildLifecycle = (
            event: ProviderAdapter.ProviderAdapterV2Event,
            deliverable: boolean,
          ) =>
            Effect.gen(function* () {
              const routing = yield* Ref.get(eventRouting);
              const inOwnedChildThread = (row: { readonly threadId: ThreadId }) =>
                row.threadId !== input.run.threadId &&
                (routing.ownedThreadIds.has(row.threadId) ||
                  ("sourceRunId" in event && event.sourceRunId === input.run.id));
              if (event.type === "provider_turn.updated") {
                const isRoot =
                  event.providerTurn.runAttemptId === input.attempt.id ||
                  event.providerTurn.id === routing.rootProviderTurnId;
                if (!isRoot) {
                  yield* Ref.update(activeChildProviderTurns, (current) => {
                    const next = new Set(current);
                    if (isTerminalProviderTurnStatus(event.providerTurn.status)) {
                      next.delete(event.providerTurn.id);
                    } else {
                      next.add(event.providerTurn.id);
                    }
                    return next;
                  });
                }
              }
              if (event.type === "subagent.updated") {
                const belongsToRootRun = event.subagent.runId === input.run.id;
                const belongsToOwnedChildThread = inOwnedChildThread(event.subagent);
                if (belongsToRootRun || belongsToOwnedChildThread) {
                  yield* Ref.update(activeChildSubagents, (current) => {
                    const next = new Set(current);
                    if (isSettledSubagentStatus(event.subagent.status)) {
                      next.delete(event.subagent.id);
                    } else {
                      next.add(event.subagent.id);
                    }
                    return next;
                  });
                }
                // Snapshot run-owned subagents for interrupt cascade.
                // Preserve childThreadId linkage for the root-run lifetime even
                // after the subagent row terminalizes, so open child-thread
                // nodes can still be proven linked on a later root interrupt.
                // A provider records nested native subagents on the child
                // thread, runless; they die with this run too.
                if (
                  belongsToRootRun ||
                  (belongsToOwnedChildThread &&
                    event.subagent.runId === null &&
                    event.subagent.origin === "provider_native")
                ) {
                  yield* Ref.update(openRunOwnedSubagents, (current) => {
                    const withLink = withLinkedChildThreadId(current, event.subagent.childThreadId);
                    const subagents = new Map(withLink.subagents);
                    if (isSettledSubagentStatus(event.subagent.status)) {
                      subagents.delete(event.subagent.id);
                    } else {
                      subagents.set(event.subagent.id, event.subagent);
                    }
                    return { ...withLink, subagents };
                  });
                }
              }
              if (event.type === "node.updated") {
                const belongsToRootSubagent =
                  event.node.kind === "subagent" && event.node.runId === input.run.id;
                if (
                  !belongsToRootSubagent &&
                  !(
                    inOwnedChildThread(event.node) &&
                    (event.node.runId === null || event.node.runId === input.run.id)
                  )
                ) {
                  return;
                }
                yield* Ref.update(openRunOwnedSubagents, (current) => {
                  const nodes = new Map(current.nodes);
                  if (isOpenExecutionNodeStatus(event.node.status)) {
                    nodes.set(event.node.id, event.node);
                  } else {
                    nodes.delete(event.node.id);
                  }
                  return { ...current, nodes };
                });
              }
              if (event.type === "turn_item.updated") {
                const belongsToRootRun = event.turnItem.runId === input.run.id;
                const belongsToOwnedChildThread = inOwnedChildThread(event.turnItem);
                const belongsToInheritedBackgroundItem =
                  event.turnItem.threadId === input.run.threadId &&
                  event.turnItem.runId !== null &&
                  inheritedBackgroundTurnItemsById.get(event.turnItem.id) === event.turnItem.runId;
                if (
                  backgroundCapableTurnItemTypes.has(event.turnItem.type) &&
                  (belongsToRootRun ||
                    belongsToOwnedChildThread ||
                    belongsToInheritedBackgroundItem)
                ) {
                  yield* Ref.update(activeBackgroundTurnItems, (current) => {
                    const next = new Set(current);
                    if (isSettledTurnItemStatus(event.turnItem.status)) {
                      next.delete(event.turnItem.id);
                    } else {
                      next.add(event.turnItem.id);
                    }
                    return next;
                  });
                }
                if (
                  belongsToOwnedChildThread &&
                  (event.turnItem.runId === null || belongsToRootRun) &&
                  deliverable
                ) {
                  yield* Ref.update(openRunOwnedSubagents, (current) => {
                    const childTurnItems = new Map(current.childTurnItems);
                    if (isSettledTurnItemStatus(event.turnItem.status)) {
                      childTurnItems.delete(event.turnItem.id);
                    } else {
                      childTurnItems.set(event.turnItem.id, event.turnItem);
                    }
                    return { ...current, childTurnItems };
                  });
                }
                if (belongsToRootRun && event.turnItem.type === "subagent") {
                  const subagentItem = event.turnItem;
                  yield* Ref.update(openRunOwnedSubagents, (current) => {
                    const withLink = withLinkedChildThreadId(current, subagentItem.childThreadId);
                    const turnItems = new Map(withLink.turnItems);
                    if (isSettledTurnItemStatus(subagentItem.status)) {
                      turnItems.delete(subagentItem.subagentId);
                    } else {
                      turnItems.set(subagentItem.subagentId, subagentItem);
                    }
                    return { ...withLink, turnItems };
                  });
                }
              }
            });
          const shouldStopProviderEventIngestion = Effect.gen(function* () {
            if (!(yield* Ref.get(rootTerminalSeen))) {
              return false;
            }
            const terminal = yield* Ref.get(terminalEvent);
            // Non-completed terminals drop background tracking immediately.
            if (terminal !== null && terminal.status !== "completed") {
              return true;
            }
            const childProviderTurns = yield* Ref.get(activeChildProviderTurns);
            if (childProviderTurns.size > 0) {
              return false;
            }
            const childSubagents = yield* Ref.get(activeChildSubagents);
            if (childSubagents.size > 0) {
              return false;
            }
            // Keep ingesting past root settlement while background-capable
            // items owned by this run (or an owned child thread) are still
            // non-terminal, so their late completion events reach the
            // projection (stuck-spinner fix). Only for completed runs:
            // interrupted/failed turns intentionally drop background tracking
            // rather than pinning the stream open. Newly owned items depend on
            // adapters emitting a non-terminal event before the root terminal.
            // Exact inherited items are seeded from their selected durable rows.
            //
            // Owner loss (a newer run claimed lastRunOrdinal) must not close
            // this stream while these sets are non-empty: turn_item.updated
            // writes are not ownership-gated, so late completions still land.
            const backgroundItems = yield* Ref.get(activeBackgroundTurnItems);
            if (backgroundItems.size > 0) {
              return false;
            }
            // Owner loss means do not hold the stream open solely for the
            // roster probe; once background sets are empty, release.
            if (yield* Ref.get(providerThreadOwnerLost)) {
              return true;
            }
            // Keep observing late item and subagent events from the native thread.
            // The session writes the background roster independently.
            // Use only the thread-scoped probe: session-wide pending work
            // (siblings, wake buffers, session subagents) must not pin this
            // root subscription. Session idle release still uses
            // hasPendingBackgroundWork via ProviderSessionManager.
            const latestProviderThreadSnapshot = yield* Ref.get(latestProviderThread);
            if (input.session.hasPendingBackgroundWorkForThread !== undefined) {
              const hasPendingWork = yield* input.session
                .hasPendingBackgroundWorkForThread(latestProviderThreadSnapshot)
                .pipe(Effect.catchCause(() => Effect.succeed(false)));
              if (hasPendingWork) {
                return false;
              }
            }
            return true;
          });
          const assistantStreaming = makeAssistantStreamingFilter(responseStreamingMode);
          const streamingTime = Clock.monotonicTimeNanos.pipe(
            Effect.map((nanos) => Number(nanos / 1_000_000n)),
          );
          let lastHeardAt = yield* streamingTime;
          /** Set while output may be missing that the Agent has not yet accounted for. */
          let observationLoss:
            | { readonly cause: unknown; readonly sinceTurnId: ProviderTurnId | null }
            | undefined;
          /** Subagents whose work the Agent has not handed over yet, after output was missed. */
          let unread: NonNullable<
            ProviderAdapter.ProviderAdapterV2TurnReconciliation["subagentOutput"]
          > = [];
          let unreadSince = lastHeardAt;
          // A paragraph held inside a streaming window lands when the window ends. Its deadline
          // wakes the provider stream, so held paragraphs reach the read model in stream order.
          const heldDeadlines = yield* Queue.sliding<number>(1);
          let heldDelivery = false;
          const scheduleHeldDelivery = Effect.suspend(() => {
            const dueAt = assistantStreaming.nextDueAt();
            if (dueAt === null || heldDelivery) return Effect.void;
            heldDelivery = true;
            return Queue.offer(heldDeadlines, dueAt);
          });
          const deliverHeldParagraphs = Effect.gen(function* () {
            heldDelivery = false;
            for (const event of assistantStreaming.takeDue(yield* streamingTime))
              yield* retryObservation(
                providerEventIngestor.ingestNormalized({
                  analyticsContext: {
                    modelSelection: input.modelSelection,
                    runtimeMode: input.runtimePolicy.runtimeMode,
                    interactionMode: input.runtimePolicy.interactionMode,
                  },
                  providerSessionId: input.providerSessionId,
                  providerInstanceId: input.run.providerInstanceId,
                  threadId: input.run.threadId,
                  runId: input.run.id,
                  nodeId: input.rootNode.id,
                  paragraphText: true,
                  event,
                }),
              );
            // A timer can wake before the deadline, or other items may still be held.
            yield* scheduleHeldDelivery;
          });
          const heldParagraphTicks = Stream.fromQueue(heldDeadlines).pipe(
            Stream.mapEffect((dueAt) =>
              Effect.gen(function* () {
                yield* Effect.sleep(Math.max(1, dueAt - (yield* streamingTime)));
                return { type: "held-paragraphs-due" } as const;
              }),
            ),
          );
          const processEvent = (
            rawEvent: ProviderAdapter.ProviderAdapterV2Event,
            recovered = false,
          ) =>
            Effect.gen(function* () {
              const state = yield* Ref.get(eventRouting);
              const [accepted, next] = yield* retryObservation(
                routeProviderEventWithLookup(
                  rawEvent,
                  routeIdentity,
                  state,
                  input.resolveRelatedNativeThread,
                ),
              );
              yield* Ref.set(eventRouting, next);
              boundProviderTurnId = next.rootProviderTurnId;
              if (!accepted) return;
              const event = yield* retryObservation(
                projectProviderRow(nodexProviderEvent(input.run.providerInstanceId, rawEvent)),
              );
              yield* Effect.gen(function* () {
                let storedEventCount = 0;
                const acceptedAt = yield* streamingTime;
                const deliveredEvent = assistantStreaming.accept(event, acceptedAt);
                yield* scheduleHeldDelivery;
                if (
                  deliveredEvent &&
                  !(input.recoveryControls !== undefined && event.type === "turn.terminal")
                ) {
                  // Root provider_thread.updated always uses an ownership gate:
                  // pre-terminal writeIfRunCurrent (attempt still running), or
                  // post-terminal writeIfProviderThreadOwner while this attempt
                  // owns the run and this run owns lastRunOrdinal.
                  const rootTerminalAlreadySeen = yield* Ref.get(rootTerminalSeen);
                  const isRootProviderThreadUpdate =
                    event.type === "provider_thread.updated" &&
                    event.providerThread.id === input.providerThread.id;
                  const storedEvents = yield* retryObservation(
                    providerEventIngestor.ingestNormalized({
                      analyticsContext: {
                        modelSelection: input.modelSelection,
                        runtimeMode: input.runtimePolicy.runtimeMode,
                        interactionMode: input.runtimePolicy.interactionMode,
                      },
                      providerSessionId: input.providerSessionId,
                      providerInstanceId: input.run.providerInstanceId,
                      threadId: input.run.threadId,
                      runId: input.run.id,
                      nodeId: input.rootNode.id,
                      paragraphText: true,
                      ...(recovered ? { recovered } : {}),
                      event: deliveredEvent,
                      ...(isRootProviderThreadUpdate
                        ? rootTerminalAlreadySeen
                          ? {
                              writeIfProviderThreadOwner: {
                                providerThreadId: input.providerThread.id,
                                runId: input.run.id,
                                activeAttemptId: input.attempt.id,
                                expectedLastRunOrdinal: input.run.ordinal,
                              },
                            }
                          : {
                              writeIfRunCurrent: {
                                runId: input.run.id,
                                activeAttemptId: input.attempt.id,
                                expectedStatus: "running" as const,
                              },
                            }
                        : {}),
                    }),
                  );
                  storedEventCount = storedEvents.length;
                  if (
                    isRootProviderThreadUpdate &&
                    rootTerminalAlreadySeen &&
                    storedEventCount === 0
                  ) {
                    // Ownership lost (or thread row missing). Stop pinning the
                    // stream on this run's background probe.
                    yield* Ref.set(providerThreadOwnerLost, true);
                  }
                }
                if (event.type === "provider_thread.updated") {
                  if (event.providerThread.id === input.providerThread.id && storedEventCount > 0) {
                    yield* Ref.set(latestProviderThread, event.providerThread);
                  }
                }
                if (
                  event.type === "turn_item.updated" &&
                  event.turnItem.providerTurnId ===
                    (yield* Ref.get(eventRouting)).rootProviderTurnId
                ) {
                  yield* Ref.update(latestTurnItemOrdinal, (current) =>
                    Math.max(current, event.turnItem.ordinal),
                  );
                }
                yield* retryObservation(clearRecoveryAfterOutput(event));
                if (event.type === "turn.terminal") {
                  yield* Ref.set(terminalEvent, event);
                  yield* Ref.set(rootTerminalSeen, true);
                  yield* retryObservation(finalizeRootRun(event));
                }
                yield* trackChildLifecycle(event, deliveredEvent !== null);
              });
            });
          const startSettled = yield* Deferred.make<void>();
          const finalizeReconciled = (terminal: ProviderTerminalEvent) =>
            Ref.set(terminalEvent, terminal).pipe(
              Effect.andThen(Ref.set(rootTerminalSeen, true)),
              Effect.andThen(finalizeRootRun(terminal, false, true)),
            );
          const takeIn = Effect.fnUntraced(function* (
            events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>,
          ) {
            for (const event of events) yield* processEvent(event, true);
          });
          /** Takes in the work of the unread subagents and leaves those that gave no answer. */
          const readSubagents = Effect.gen(function* () {
            const unanswered: Array<(typeof unread)[number]> = [];
            yield* Stream.fromIterable(unread).pipe(
              Stream.mapEffect(
                (read) =>
                  Effect.map(answerInTime(read, input.attempt.id), (output) => ({ read, output })),
                { concurrency: 4 },
              ),
              Stream.runForEach(({ read, output }) =>
                Effect.gen(function* () {
                  if (output === undefined || output.outputUnavailable === true)
                    unanswered.push(read);
                  if (output === undefined) return;
                  lastHeardAt = yield* streamingTime;
                  yield* takeIn(output.events);
                }),
              ),
            );
            const lostTouch = (yield* streamingTime) - unreadSince >= UNREACHABLE_AGENT_MS;
            if (lostTouch && unanswered.length > 0)
              yield* Effect.logWarning("Some work of subagents could not be read back", {
                runId: input.run.id,
                subagents: unanswered.length,
              });
            unread = lostTouch ? [] : unanswered;
          });
          /** Whether nothing more is to come of the reply or of work it left running. */
          const isOver = Effect.gen(function* () {
            return (
              (yield* Ref.get(rootRunFinalized)) &&
              unread.length === 0 &&
              (yield* shouldStopProviderEventIngestion)
            );
          });
          /** Asks the Agent about this reply and takes in what it answers. */
          const askAgent = Effect.gen(function* () {
            const answer = yield* askAboutAttempt(input.session, {
              providerThread: yield* Ref.get(latestProviderThread),
              attemptId: input.attempt.id,
              providerTurnId: boundProviderTurnId,
              outputMissed: observationLoss !== undefined || boundProviderTurnId === null,
              sinceTurnId:
                observationLoss === undefined ? boundProviderTurnId : observationLoss.sinceTurnId,
            });
            if (answer === undefined) return undefined;
            lastHeardAt = yield* streamingTime;
            const terminal = answer.events.find((event) => event.type === "turn.terminal");
            yield* takeIn(answer.events.filter((event) => event !== terminal));
            if (answer.outputUnavailable !== true) observationLoss = undefined;
            if (answer.subagentOutput !== undefined) {
              unread = answer.subagentOutput;
              unreadSince = lastHeardAt;
              yield* readSubagents;
            }
            // The end settles the reply, so it comes after everything the reply did.
            if (terminal !== undefined && !(yield* Ref.get(rootRunFinalized)))
              yield* processEvent(terminal);
            return answer;
          });
          /** The end settles the reply, so output still missing is asked for before it. */
          const receiveEvent = (event: ProviderAdapter.ProviderAdapterV2Event) =>
            Effect.gen(function* () {
              if (event.type === "turn.terminal" && observationLoss !== undefined) {
                yield* askAgent;
                if (yield* Ref.get(rootRunFinalized)) return;
              }
              yield* processEvent(event);
            });
          /** Settles or keeps this reply by what its Agent says of it, never by what Nodex missed. */
          const reconcileObservation = Effect.gen(function* () {
            if (yield* Ref.get(rootRunFinalized)) {
              // Work a settled reply left running can still have output that was missed.
              const answer = yield* askAgent;
              const unreachable = (yield* streamingTime) - lastHeardAt >= UNREACHABLE_AGENT_MS;
              if (answer !== undefined || unreachable) observationLoss = undefined;
              return;
            }
            const knownTerminal = yield* Ref.get(terminalEvent);
            if (knownTerminal !== null) {
              yield* finalizeRootRun(knownTerminal, knownTerminal.status === "failed", true);
              return;
            }
            const cause = observationLoss?.cause ?? "The reply stopped delivering provider events.";
            const reconciled = yield* askAgent;
            if (yield* Ref.get(rootRunFinalized)) return;
            if (reconciled?.status === "active") return;
            if (
              reconciled === undefined &&
              (yield* streamingTime) - lastHeardAt < UNREACHABLE_AGENT_MS
            )
              return;
            if (
              reconciled !== undefined &&
              reconciled.status !== "unknown" &&
              reconciled.status !== "process_gone" &&
              boundProviderTurnId !== null
            ) {
              const terminal: ProviderTerminalEvent =
                reconciled.status === "failed"
                  ? makeFailedTerminalEvent(
                      reconciled.failure ??
                        makeProviderFailure({
                          message: "The provider reported that the turn failed.",
                          class: "provider_error",
                        }),
                      (yield* Ref.get(latestTurnItemOrdinal)) + 1,
                    )
                  : {
                      type: "turn.terminal",
                      driver: input.providerThread.driver,
                      providerThreadId: input.providerThread.id,
                      providerTurnId: boundProviderTurnId,
                      runOrdinal: input.run.ordinal,
                      status: reconciled.status,
                      failure: null,
                      threadDisposition: "reusable",
                    };
              yield* finalizeReconciled(terminal);
              return;
            }
            const turnId = boundProviderTurnId;
            const stopNativeTurn =
              turnId === null || reconciled?.status === "process_gone"
                ? Effect.void
                : input.session
                    .interruptTurn({
                      providerThread: yield* Ref.get(latestProviderThread),
                      providerTurnId: turnId,
                      expectedRunAttemptId: input.attempt.id,
                    })
                    .pipe(
                      Effect.timeout("15 seconds"),
                      Effect.catchCause((error) =>
                        Cause.hasInterruptsOnly(error)
                          ? Effect.failCause(error)
                          : Effect.logWarning("Could not interrupt unobservable provider turn", {
                              error,
                            }),
                      ),
                    );
            if (reconciled !== undefined) yield* stopNativeTurn;
            const failure = makeProviderFailure({
              cause,
              code:
                reconciled?.status === "process_gone"
                  ? "provider_process_exited"
                  : turnId === null
                    ? "turn_start_unconfirmed"
                    : "observation_lost",
              message:
                reconciled?.status === "process_gone"
                  ? "The Agent stopped before finishing this reply."
                  : turnId === null
                    ? "The Agent never confirmed that this reply started."
                    : "Nodex lost contact with this reply and couldn't confirm how it ended.",
              class: "provider_error",
              retryable: true,
            });
            yield* finalizeReconciled(
              makeFailedTerminalEvent(failure, (yield* Ref.get(latestTurnItemOrdinal)) + 1),
            );
            // An Agent that did not answer may still be at work. The next attempt takes its turn
            // back, so only a reply that is over stops it.
            if (reconciled === undefined && !recoveryScheduled) yield* stopNativeTurn;
          });
          const checkObservation = Effect.gen(function* () {
            if (observationLoss === undefined) {
              if (unread.length > 0) yield* readSubagents;
              if (yield* Ref.get(rootRunFinalized)) return;
              if (
                boundProviderTurnId !== null &&
                input.session.reconcileTurnByAttempt === undefined
              )
                return;
              if ((yield* streamingTime) - lastHeardAt < 120_000) return;
            }
            yield* reconcileObservation;
          });
          // Checks and held paragraphs join the provider stream as controls, so they take
          // turns with its events and a stop always falls between two of them.
          const observationChecks = Stream.fromEffectDrain(Deferred.await(startSettled)).pipe(
            Stream.concat(Stream.tick("30 seconds").pipe(Stream.drop(1))),
            Stream.map(() => ({ type: "observation-check" }) as const),
          );
          // Root snapshots before the terminal share commits with other streams. A write waiting on
          // them may hold the Thread lock, so a snapshot that could take it runs on its own, as
          // does one the paragraph filter will hold, which writes nothing. Once the root turn ends,
          // every item runs on its own so the stop condition is checked after each.
          const canBatch = (event: ProviderAdapter.ProviderAdapterV2Event) =>
            Effect.gen(function* () {
              if ((yield* Ref.get(rootTerminalSeen)) || recoveryStreakMayClear()) return false;
              return !assistantStreaming.holds(event, yield* streamingTime);
            });
          const observeProviderEvents = (reconcileFirst = false) =>
            Effect.gen(function* () {
              let reconcile = reconcileFirst || input.observeOnly === true;
              let cause: unknown =
                "The provider event stream ended before the root turn completed.";
              while (!(yield* isOver)) {
                if (reconcile) {
                  observationLoss = {
                    cause,
                    sinceTurnId:
                      observationLoss === undefined
                        ? boundProviderTurnId
                        : observationLoss.sinceTurnId,
                  };
                  yield* PubSub.publish(livenessSignals, undefined);
                  yield* reconcileObservation;
                  if (yield* isOver) return;
                }
                // A timer interrupted with the previous stream rearms from the held paragraphs.
                heldDelivery = false;
                yield* scheduleHeldDelivery;
                const observed = providerEventSource(
                  // An event counts as heard on arrival, even while a check holds it back.
                  eventSubscription.events.pipe(
                    Stream.tap((event) =>
                      Effect.map(streamingTime, (now) => {
                        if (event.type !== "provider_thread.updated") lastHeardAt = now;
                      }),
                    ),
                  ),
                  Stream.merge(heldParagraphTicks, observationChecks),
                );
                const result = yield* eventSink
                  .consumeProviderEvents(
                    observed.stream,
                    (item) =>
                      item.type === "held-paragraphs-due"
                        ? deliverHeldParagraphs
                        : item.type === "observation-check"
                          ? checkObservation
                          : receiveEvent(item),
                    // Events the provider delivered before it answered stay this Run's to ingest.
                    Effect.flatMap(shouldStopProviderEventIngestion, (stop) =>
                      stop && unread.length === 0
                        ? Effect.map(observed.delivered, (delivered) => !delivered)
                        : Effect.succeed(false),
                    ),
                    canBatch,
                    // A Run answering a delegated task yields to a person's own conversations.
                    {
                      threadId: input.run.threadId,
                      delegated: input.run.delegatedTaskId !== undefined,
                    },
                  )
                  .pipe(Effect.exit);
                if (Exit.isFailure(result) && Cause.hasInterruptsOnly(result.cause))
                  return yield* Effect.failCause(result.cause);
                // Once the reply is settled, only an overflow leaves an Agent to hear more from.
                if (
                  (yield* Ref.get(rootRunFinalized)) &&
                  !(Exit.isFailure(result) && isOutputOverflow(result.cause))
                )
                  return;
                yield* Deferred.await(startSettled);
                if (Exit.isFailure(result)) cause = result.cause;
                yield* Effect.logWarning("Recovering provider turn observation", {
                  runId: input.run.id,
                  cause,
                });
                if (reconcile) yield* Effect.sleep("1 second");
                yield* eventSubscription.close;
                eventSubscription =
                  input.session.subscribeEvents === undefined
                    ? { events: input.session.events, close: Effect.void }
                    : yield* input.session.subscribeEvents(input.run.threadId);
                reconcile = true;
              }
            }).pipe(Effect.ensuring(Effect.suspend(() => eventSubscription.close)));
          const startObserving = Effect.fnUntraced(function* (reconcileFirst = false) {
            const stream: NonNullable<OwnedRunObserver["stream"]> = {};
            owner.stream = stream;
            const fiber = yield* observeProviderEvents(reconcileFirst).pipe(
              Effect.ensuring(
                Effect.suspend(() => {
                  if (owner.stream === stream) owner.stream = undefined;
                  return releaseObserverIfIdle(owner);
                }),
              ),
              Effect.forkIn(observation),
            );
            stream.fiber = fiber;
            return fiber;
          });
          const providerEventFiber = yield* startObserving();
          if (input.observeOnly) {
            yield* Deferred.succeed(startSettled, undefined);
            return;
          }

          // A failed read fails the start below, so the run is recorded as
          // failed instead of staying active with no provider turn.
          const shouldStart =
            input.shouldStartProviderTurn === undefined
              ? Exit.succeed(true)
              : yield* Effect.exit(input.shouldStartProviderTurn());
          let guardFailed = Exit.isFailure(shouldStart);
          if (Exit.isSuccess(shouldStart) && !shouldStart.value) {
            yield* Fiber.interrupt(providerEventFiber);
            return;
          }

          // A provider turn is a sign that the session is still alive. Keep
          // its already-issued MCP credential valid even when the agent goes
          // a long time between browser-tool calls.
          yield* McpSessionRegistry.touchActiveMcpThread(input.run.threadId);
          // A context read that fails costs the agent the apps' notes for
          // this turn, not the turn itself.
          const readAppContext = mcpAppModelContext.forThread(input.run.threadId).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Failed to read MCP app model context.", { cause }).pipe(
                Effect.as([]),
              ),
            ),
            Effect.map((entries) =>
              entries.map((entry) => ({
                // The item id alone is unique and needs no escaping. Server and tool names are
                // free text that would break the tag Codex wraps the context in.
                key: `mcp_app_${entry.itemId.replace(/[^\w.-]/g, "_")}`,
                text: entry.text,
              })),
            ),
          );
          const modelPolicyOrigin = input.run.modelPolicyOrigin ?? "automatic";
          const turnInput = {
            ...(input.isRunTerminal === undefined ? {} : { isRunTerminal: input.isRunTerminal }),
            ...(input.reportUnavailableSkills
              ? { reportUnavailableSkills: input.reportUnavailableSkills }
              : {}),
            appThread: input.appThread,
            ...(input.continuation === undefined ? {} : { continuation: input.continuation }),
            threadId: input.run.threadId,
            runId: input.run.id,
            ...(input.continuation !== undefined || input.run.nativeInput === undefined
              ? {}
              : { nativeInput: input.run.nativeInput }),
            runOrdinal: input.run.ordinal,
            providerTurnOrdinal: input.providerTurnOrdinal,
            ...(input.nativeThreadHasTurns === undefined
              ? {}
              : { nativeThreadHasTurns: input.nativeThreadHasTurns }),
            ...(input.run.restartContinuationOfRunId === undefined
              ? {}
              : {
                  restartContinuationOfRunId: input.run.restartContinuationOfRunId,
                }),
            attemptId: input.attemptId,
            rootNodeId: input.rootNode.id,
            providerThread: input.providerThread,
            message: input.message,
            modelPolicyOrigin,
            modelSelection: input.modelSelection,
            assertModelAdmission: modelAdmission(input.modelSelection, modelPolicyOrigin),
            runtimePolicy: input.runtimePolicy,
          };
          const compact = isNativeCompactCommand(input.message);
          const preflight = Effect.scoped(
            Effect.gen(function* () {
              const baseline =
                input.baseline ??
                (yield* checkpointService
                  .captureBaseline({
                    scope: input.checkpointScope,
                    ordinalWithinScope: Math.max(0, input.run.ordinal - 1),
                  })
                  .pipe(Effect.forkScoped({ startImmediately: true })));
              // The baseline is settled before the Agent can change files. A baseline Git cannot
              // take costs this Turn its checkpoint, never the person's message, and an adopted
              // native Turn is already running either way.
              const baselineReady = Fiber.join(baseline).pipe(
                Effect.catchCause((cause) =>
                  Cause.hasInterruptsOnly(cause)
                    ? Effect.failCause(cause)
                    : Effect.logWarning(
                        "orchestration V2 checkpoint baseline capture failed; starting provider without a baseline",
                        { runId: input.run.id },
                      ),
                ),
              );
              if (compact || input.session.prepareTurn === undefined) {
                yield* baselineReady;
                return;
              }
              // Host preparation needs the published native identity.
              const baselinePending = baseline.pollUnsafe() === undefined;
              const host = yield* timedDeliveryPhase(
                input.timeline,
                "prepare",
                input.session.prepareTurn(turnInput),
              ).pipe(Effect.forkScoped({ startImmediately: true }));
              yield* baselineReady;
              const prepared = yield* Fiber.join(host);
              // Main may have read Core's hold before the baseline finished. Match the
              // serial path's fence without repeating attribution or workspace discovery.
              if (baselinePending && input.session.confirmTurn)
                yield* input.session.confirmTurn(turnInput, prepared);
              return prepared;
            }),
          );
          const startTurn = Effect.gen(function* () {
            const [host, appContext] = yield* Effect.all([preflight, readAppContext], {
              concurrency: 2,
            });
            const providerInput = {
              ...turnInput,
              ...(appContext.length === 0 ? {} : { appContext }),
            };
            // Preflight may wait behind Git or Main while Pause/Stop withdraws this attempt.
            if (input.shouldStartProviderTurn) {
              const current = yield* Effect.exit(input.shouldStartProviderTurn());
              guardFailed = Exit.isFailure(current);
              if (!(yield* current)) return yield* Effect.interrupt;
            }
            if (!compact)
              return yield* input.session.startTurn(providerInput, {
                ...(host === undefined ? {} : { host }),
                ...(input.timeline === undefined ? {} : { timeline: input.timeline }),
              });
            if (input.session.compactThread === undefined)
              return yield* new ProviderAdapter.ProviderAdapterTurnStartError({
                driver: input.session.driver,
                threadId: input.run.threadId,
                providerThreadId: input.providerThread.id,
                runId: input.run.id,
                cause: "This provider does not support context compaction.",
              });
            yield* input.timeline?.markEntered ?? Effect.void;
            yield* input.session.compactThread(providerInput);
            yield* input.timeline?.markAccepted(input.providerThread.driver) ?? Effect.void;
          });
          yield* Effect.andThen(shouldStart, startTurn.pipe(Effect.timeout("5 minutes"))).pipe(
            Effect.tap(() => Deferred.succeed(startSettled, undefined)),
            Effect.tap(() =>
              input.message.delivery !== "pending" && input.message.delivery !== "unknown"
                ? Effect.void
                : Effect.gen(function* () {
                    const occurredAt = yield* DateTime.now;
                    yield* eventSink.writeWithEffects({
                      effects: [],
                      events: [
                        {
                          id: yield* idAllocator.allocate.event({ threadId: input.run.threadId }),
                          type: "message.delivery.updated",
                          threadId: input.run.threadId,
                          runId: input.run.id,
                          nodeId: input.rootNode.id,
                          driver: input.providerThread.driver,
                          providerInstanceId: input.run.providerInstanceId,
                          occurredAt,
                          payload: { messageId: input.message.messageId, delivery: "accepted" },
                        },
                      ],
                    });
                  }).pipe(
                    Effect.catchCause((cause) =>
                      Effect.logWarning("Failed to record accepted message delivery", {
                        threadId: input.run.threadId,
                        messageId: input.message.messageId,
                        cause,
                      }),
                    ),
                  ),
            ),
            Effect.tap(() => input.timeline?.finish ?? Effect.void),
            Effect.catchCause((cause) =>
              Effect.gen(function* () {
                yield* Fiber.interrupt(providerEventFiber);
                if (Cause.hasInterruptsOnly(cause)) return yield* Effect.failCause(cause);
                yield* Effect.logError("orchestration V2 provider turn start failed", {
                  runId: input.run.id,
                  cause,
                });
                if (yield* Ref.get(rootRunFinalized)) return;
                // Native acceptance outranks a failed local startup receipt.
                if (boundProviderTurnId !== null) {
                  eventSubscription =
                    input.session.subscribeEvents === undefined
                      ? { events: input.session.events, close: Effect.void }
                      : yield* input.session.subscribeEvents(input.run.threadId);
                  yield* Deferred.succeed(startSettled, undefined);
                  yield* startObserving(true);
                  yield* input.timeline?.markAccepted(input.providerThread.driver) ?? Effect.void;
                  yield* input.timeline?.finish ?? Effect.void;
                  return;
                }
                const startError = Cause.squash(cause);
                const failure = makeProviderFailure({
                  cause: startError,
                  class: guardFailed ? "unknown" : "provider_error",
                });
                const showFailureMessage =
                  startError instanceof ProviderAdapter.ProviderTurnOwnershipConflictError ||
                  failure.code === NODEX_FAILURE_CODES.modelNotApplied ||
                  failure.code === NODEX_FAILURE_CODES.claudeCodeUnavailable ||
                  failure.code === NODEX_FAILURE_CODES.messageAdmissionMissing;
                yield* finalizeRootRun(
                  makeFailedTerminalEvent(
                    showFailureMessage
                      ? failure
                      : { ...failure, message: "The Agent couldn't start this reply." },
                    (yield* Ref.get(latestTurnItemOrdinal)) + 1,
                  ),
                  false,
                  guardFailed,
                );
              }).pipe(
                Effect.mapError(
                  (writeCause) =>
                    new RunExecutionStartError({
                      commandId: input.commandId,
                      runId: input.run.id,
                      cause: { start: cause, write: writeCause },
                    }),
                ),
              ),
            ),
          );
        }).pipe(Effect.scoped),
    } satisfies RunExecutionServiceV2Shape);
  }),
);

export function makeInterruptResultTurnItem(input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly run: OrchestrationV2Run;
  readonly rootNode: OrchestrationV2ExecutionNode;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly completedAt: DateTime.Utc;
}): OrchestrationV2TurnItem {
  return {
    id: input.idAllocator.derive.runSignalTurnItem({
      runId: input.run.id,
      signal: "interrupt-result",
    }),
    threadId: input.run.threadId,
    runId: input.run.id,
    nodeId: input.rootNode.id,
    providerThreadId: input.providerThread.id,
    providerTurnId: input.rootNode.providerTurnId,
    nativeItemRef: null,
    parentItemId: input.idAllocator.derive.runSignalTurnItem({
      runId: input.run.id,
      signal: "interrupt-request",
    }),
    ordinal: input.run.ordinal * 100 + 98,
    status: "interrupted",
    title: "Interrupted",
    startedAt: input.completedAt,
    completedAt: input.completedAt,
    updatedAt: input.completedAt,
    type: "run_interrupt_result",
    message: "Run interrupted by user",
  };
}
