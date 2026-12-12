import {
  EventId,
  NodeId,
  RuntimeRequestId,
  TurnItemId,
  type ProviderThreadId,
  type ProviderTurnId,
  type RunId,
  type ThreadId,
} from "@nodex/runtime-contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { ProjectionStoreV2 } from "../ProjectionStore.ts";

export const seedOptionalQuestion = Effect.fnUntraced(function* (
  threadId: ThreadId,
  suffix: string,
  source?: {
    runId: RunId | null;
    providerThreadId: ProviderThreadId | null;
    providerTurnId: ProviderTurnId | null;
  },
) {
  const projections = yield* ProjectionStoreV2;
  const now = yield* DateTime.now;
  const { runId = null, providerThreadId = null, providerTurnId = null } = source ?? {};
  const requestId = RuntimeRequestId.make(`question:${suffix}`);
  const nodeId = NodeId.make(`question:${suffix}`);
  const itemId = TurnItemId.make(`question:${suffix}`);
  yield* projections.apply({
    id: EventId.make(`request:${suffix}`),
    type: "runtime-request.updated",
    threadId,
    occurredAt: now,
    payload: {
      id: requestId,
      nodeId,
      providerTurnId,
      nativeRequestRef: null,
      kind: "user_input",
      status: "pending",
      responseCapability: { type: "message", replyFormat: "codex_question_reply" },
      createdAt: now,
      resolvedAt: null,
    },
  });
  yield* projections.apply({
    id: EventId.make(`node:${suffix}`),
    type: "node.updated",
    threadId,
    occurredAt: now,
    payload: {
      id: nodeId,
      threadId,
      runId,
      parentNodeId: null,
      rootNodeId: nodeId,
      kind: "user_input_request",
      status: "waiting",
      countsForRun: false,
      providerThreadId,
      providerTurnId,
      nativeItemRef: null,
      runtimeRequestId: requestId,
      checkpointScopeId: null,
      startedAt: now,
      completedAt: null,
    },
  });
  yield* projections.apply({
    id: EventId.make(`item:${suffix}`),
    type: "turn-item.updated",
    threadId,
    occurredAt: now,
    payload: {
      id: itemId,
      threadId,
      runId,
      nodeId,
      providerThreadId,
      providerTurnId,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 100,
      status: "waiting",
      title: null,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
      type: "user_input_request",
      requestId,
      responseMode: "message",
      questions: [
        {
          id: "first",
          header: "First",
          question: "Which screenshot?",
          options: [],
          required: false,
        },
        {
          id: "second",
          header: "Second",
          question: "Which branch?",
          options: [],
          required: false,
        },
      ],
    },
  });
  return { threadId, requestId, itemId };
});
