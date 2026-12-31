import type {
  ProviderAdapterV2OpenSessionInput,
  ProviderAdapterV2Event,
  ProviderAdapterV2SubagentStop,
} from "@nodex/provider-core/server/ProviderAdapter";
import type { IdAllocatorV2 } from "@nodex/provider-core/server/IdAllocator";
import type {
  OrchestrationV2ProviderThread,
  OrchestrationV2Subagent,
  ProviderTurnId,
  ThreadId,
} from "@nodex/runtime-contracts";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

/** Only a call on the original parent can reopen a recorded OpenCode child. */
export const recordedChild = Effect.fnUntraced(function* (
  session: ProviderAdapterV2OpenSessionInput,
  parent: OrchestrationV2ProviderThread,
  childThreadId: ThreadId,
  nativeId: string,
) {
  if (!session.recordedSubagent) return;
  const prior = yield* session.recordedSubagent(childThreadId);
  if (
    prior === undefined ||
    prior.childThread.lineage.parentThreadId !== parent.appThreadId ||
    prior.task.driver !== parent.driver ||
    prior.task.providerInstanceId !== parent.providerInstanceId ||
    prior.providerThread.nativeThreadRef?.nativeId !== nativeId ||
    !prior.task.nativeTaskRef?.nativeId
  )
    return;
  return { ...prior, nativeItemId: prior.task.nativeTaskRef.nativeId };
});

/** A resumed child keeps its native history, but belongs to the current provider session. */
export function childProviderThread(
  saved: OrchestrationV2ProviderThread | undefined,
  parent: OrchestrationV2ProviderThread,
  id: OrchestrationV2ProviderThread["id"],
  appThreadId: ThreadId,
  ownerNodeId: OrchestrationV2ProviderThread["ownerNodeId"],
  nativeId: string,
  now: DateTime.Utc,
): OrchestrationV2ProviderThread {
  const { driver, providerInstanceId, providerSessionId } = parent;
  if (saved) return { ...saved, providerSessionId, status: "active", updatedAt: now };
  return {
    id,
    driver,
    providerInstanceId,
    providerSessionId,
    appThreadId,
    ownerNodeId,
    nativeThreadRef: { driver, nativeId, strength: "strong" },
    nativeConversationHeadRef: null,
    status: "active",
    firstRunOrdinal: null,
    lastRunOrdinal: null,
    handoffIds: [],
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
  };
}

/** A child has one outcome across its execution node, task and parent's transcript.
 * Keep the final events for Stop if the consumer missed the original delivery. */
export function subagentEvents(
  ids: IdAllocatorV2["Service"],
  task: OrchestrationV2Subagent & { readonly nativeTaskRef: { readonly nativeId: string } },
  parent: OrchestrationV2ProviderThread,
  providerTurnId: ProviderTurnId,
  ordinal: number,
): ReadonlyArray<ProviderAdapterV2Event> {
  const { driver, threadId, runId, parentNodeId, status, startedAt, completedAt, nativeTaskRef } =
    task;
  const common = {
    threadId,
    runId,
    providerTurnId,
    nativeItemRef: nativeTaskRef,
    status,
    startedAt,
    completedAt,
  };
  return [
    {
      type: "node.updated",
      driver,
      node: {
        ...common,
        id: task.id,
        parentNodeId,
        rootNodeId: parentNodeId,
        kind: "subagent",
        countsForRun: false,
        providerThreadId: task.providerThreadId ?? parent.id,
        runtimeRequestId: null,
        checkpointScopeId: null,
      },
    },
    { type: "subagent.updated", driver, subagent: task },
    {
      type: "turn_item.updated",
      driver,
      turnItem: {
        ...common,
        id: ids.derive.turnItemFromProviderItem({ driver, nativeItemId: nativeTaskRef.nativeId }),
        nodeId: task.id,
        providerThreadId: parent.id,
        parentItemId: null,
        ordinal,
        title: task.title,
        updatedAt: task.updatedAt,
        type: "subagent",
        subagentId: task.id,
        origin: task.origin,
        driver,
        providerInstanceId: task.providerInstanceId,
        childThreadId: task.childThreadId,
        prompt: task.prompt,
        result: task.result,
      },
    },
  ];
}

export const endedSubagent = (
  events?: ReadonlyArray<ProviderAdapterV2Event>,
): ProviderAdapterV2SubagentStop => ({
  type: "ended",
  output: events ? [Effect.succeed({ events })] : [],
});
