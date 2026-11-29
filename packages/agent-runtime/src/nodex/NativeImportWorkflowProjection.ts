import {
  EventId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Subagent,
  type ProviderInstanceId,
} from "@nodex/runtime-contracts";
import { derive } from "@nodex/provider-core/server/IdAllocator";
import {
  makeSubagentChildThread,
  subagentThreadTitle,
} from "@nodex/provider-core/server/subagentProjection";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import {
  CLAUDE_PROVIDER,
  assignClaudeWorkflowMemberThreads,
  claudeSubagentTurnItem,
  makeClaudeWorkflowMemberProjection,
  type ClaudeWorkflowProjectionEvent,
} from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import { stripUnservedToolOutputImageBytes } from "../orchestration-v2/toolOutputImageBytes.ts";
import type { EventSinkV2Shape } from "../orchestration-v2/EventSink.ts";
import { importIdentity } from "./NativeImportHistory.ts";
import type { ImportedClaudeWorkflow } from "./ClaudeImportWorkflow.ts";

function historyEvent(
  event: ClaudeWorkflowProjectionEvent,
  at: DateTime.Utc,
  providerInstanceId: ProviderInstanceId,
): OrchestrationV2DomainEvent {
  const base = (id: string) => ({
    id: EventId.make(`native-import:workflow:${importIdentity(event.type, id)}`),
    occurredAt: at,
    driver: CLAUDE_PROVIDER,
    providerInstanceId,
  });
  switch (event.type) {
    case "app_thread.created":
      return {
        ...base(event.appThread.id),
        type: "thread.created",
        threadId: event.appThread.id,
        payload: event.appThread,
      };
    case "subagent.updated":
      return {
        ...base(event.subagent.id),
        type: "subagent.updated",
        threadId: event.subagent.threadId,
        nodeId: event.subagent.id,
        payload: event.subagent,
      };
    case "node.updated":
      return {
        ...base(event.node.id),
        type: "node.updated",
        threadId: event.node.threadId,
        nodeId: event.node.id,
        payload: event.node,
      };
    case "message.updated":
      return {
        ...base(event.message.id),
        type: "message.updated",
        threadId: event.message.threadId,
        ...(event.message.nodeId === null ? {} : { nodeId: event.message.nodeId }),
        payload: event.message,
      };
    case "turn_item.updated":
      return {
        ...base(event.turnItem.id),
        type: "turn-item.updated",
        threadId: event.turnItem.threadId,
        ...(event.turnItem.nodeId == null ? {} : { nodeId: event.turnItem.nodeId }),
        payload: stripUnservedToolOutputImageBytes(event.turnItem),
      };
  }
}

/** Persist a settled Workflow as passive history inside the native import page transaction. */
export const importClaudeWorkflowProjection = Effect.fnUntraced(function* (input: {
  readonly parent: OrchestrationV2AppThread;
  readonly sink: EventSinkV2Shape;
  readonly itemId: string;
  readonly workflow: ImportedClaudeWorkflow;
  readonly ordinal: number;
  readonly fallbackAt: DateTime.Utc;
  readonly configDir: string;
}) {
  const { sink, itemId, ordinal, configDir, workflow: source } = input;
  const parentThread = { ...input.parent, executionHandoff: null };
  const key = `native-import:${importIdentity(parentThread.id, itemId, source.nativeTaskId)}`;
  const nodeId = derive.nodeFromProviderItem({ driver: CLAUDE_PROVIDER, nativeItemId: key });
  const launchRootNodeId = derive.nodeFromProviderItem({
    driver: CLAUDE_PROVIDER,
    nativeItemId: `${key}:launch-root`,
  });
  const rootNodeId = derive.nodeFromProviderItem({
    driver: CLAUDE_PROVIDER,
    nativeItemId: `${key}:thread-root`,
  });
  const childThreadId = derive.threadFromProviderThread({
    driver: CLAUDE_PROVIDER,
    nativeThreadId: key,
  });
  const workflow = assignClaudeWorkflowMemberThreads(source.workflow, childThreadId, derive);
  const startedAt = source.startedAt === undefined ? null : DateTime.makeUnsafe(source.startedAt);
  const completedAt =
    source.completedAt === undefined ? null : DateTime.makeUnsafe(source.completedAt);
  const at = completedAt ?? startedAt ?? input.fallbackAt;
  const providerInstanceId = parentThread.providerInstanceId;
  const modelSelection = {
    instanceId: providerInstanceId,
    model: source.model ?? parentThread.modelSelection.model,
  };
  const title = workflow.name ?? "Workflow";
  const nativeTaskRef = {
    driver: CLAUDE_PROVIDER,
    nativeId: source.nativeTaskId,
    strength: "strong" as const,
  };
  const task = {
    id: nodeId,
    threadId: parentThread.id,
    runId: null,
    parentNodeId: launchRootNodeId,
    origin: "provider_native",
    createdBy: "agent",
    driver: CLAUDE_PROVIDER,
    providerInstanceId,
    providerThreadId: null,
    childThreadId,
    nativeTaskRef,
    prompt: source.script,
    title,
    model: source.model ?? null,
    modelSelection,
    status: source.status,
    workflow,
    result: source.result,
    startedAt,
    completedAt,
    updatedAt: at,
  } satisfies OrchestrationV2Subagent;
  const child = {
    ...makeSubagentChildThread({
      parentThread,
      childThreadId,
      parentNodeId: nodeId,
      activeProviderThreadId: null,
      providerInstanceId,
      modelSelection,
      title: subagentThreadTitle({
        parentTitle: parentThread.title,
        prompt: task.prompt,
        title: `Workflow · ${workflow.name ?? "Untitled"}`,
        ordinal,
      }),
      now: startedAt ?? at,
      createdBy: "agent",
      creationSource: "provider",
    }),
    workflowRun: true as const,
  };
  const nodeBase = {
    status: source.status,
    runId: null,
    countsForRun: false,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: nativeTaskRef,
    runtimeRequestId: null,
    checkpointScopeId: null,
    startedAt,
    completedAt,
  };
  const events = new Map<EventId, OrchestrationV2DomainEvent>();
  const collect = (event: ClaudeWorkflowProjectionEvent) =>
    Effect.sync(() => {
      const projected = historyEvent(event, at, providerInstanceId);
      // A tool can start and finish during the same replay. Only its final record is imported.
      events.set(projected.id, projected);
    });
  const flush = Effect.gen(function* () {
    if (events.size === 0) return;
    yield* sink.write({ events: Array.from(events.values()) });
    events.clear();
  });
  yield* collect({ type: "app_thread.created", driver: CLAUDE_PROVIDER, appThread: child });
  yield* collect({
    type: "node.updated",
    driver: CLAUDE_PROVIDER,
    node: {
      ...nodeBase,
      id: launchRootNodeId,
      threadId: parentThread.id,
      parentNodeId: null,
      rootNodeId: launchRootNodeId,
      kind: "root_turn",
    },
  });
  yield* collect({
    type: "node.updated",
    driver: CLAUDE_PROVIDER,
    node: {
      ...nodeBase,
      id: nodeId,
      threadId: parentThread.id,
      parentNodeId: launchRootNodeId,
      rootNodeId: launchRootNodeId,
      kind: "subagent",
    },
  });
  yield* collect({
    type: "node.updated",
    driver: CLAUDE_PROVIDER,
    node: {
      ...nodeBase,
      id: rootNodeId,
      threadId: childThreadId,
      parentNodeId: null,
      rootNodeId,
      kind: "root_turn",
    },
  });
  yield* collect({ type: "subagent.updated", driver: CLAUDE_PROVIDER, subagent: task });
  yield* collect({
    type: "turn_item.updated",
    driver: CLAUDE_PROVIDER,
    turnItem: claudeSubagentTurnItem({
      task,
      id: derive.turnItemFromProviderItem({ driver: CLAUDE_PROVIDER, nativeItemId: key }),
      ordinal,
      providerThreadId: null,
      providerTurnId: null,
    }),
  });
  yield* flush;

  for (const member of workflow.agents) {
    const { projectMembers } = yield* makeClaudeWorkflowMemberProjection(derive, collect);
    yield* projectMembers({
      parentThread: child,
      rootNodeId,
      status: task.status,
      workflow: { ...workflow, agents: [member] },
      configDir,
      sessionDir: source.sessionDir,
      now: at,
      ownsProjection: Effect.succeed(true),
    });
    yield* flush;
  }
});
