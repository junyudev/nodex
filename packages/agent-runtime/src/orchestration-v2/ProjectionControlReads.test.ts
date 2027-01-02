import { latestNativeContextUsage } from "@nodex/provider-core/contextUsage";
import { makeSubagentChildThread } from "@nodex/provider-core/server/subagentProjection";
import { assert, expect, it } from "@effect/vitest";
import {
  currentSubagentTurn,
  type SubagentTurnCandidate,
} from "@nodex/agent-runtime/subagent-turns";
import {
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  OrchestrationV2ThreadStreamItem,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Subagent,
} from "@nodex/runtime-contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as Schema from "effect/Schema";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as ProviderTurnControlService from "./ProviderTurnControlService.ts";
import * as EventSink from "./EventSink.ts";
import { RuntimeApprovalDelivery } from "./RuntimeApprovalsLive.ts";
import * as RuntimeRequestService from "./RuntimeRequestService.ts";
import { derive } from "@nodex/provider-core/server/IdAllocator";
import { buildBoundedThreadStreamSnapshot } from "./ThreadStream.ts";
import { projectTurnItemForDetail } from "./WireProjection.ts";
import { THREAD_HISTORY_PAGE_POLICY } from "./threadHistoryPaging.ts";

const threadId = ThreadId.make("thread:control-reads");
const providerThreadId = ProviderThreadId.make("provider-thread:control-reads");
const providerTurnId = ProviderTurnId.make("provider-turn:control-reads");
const providerSessionId = ProviderSessionId.make("session:control-reads");
const attemptId = RunAttemptId.make("attempt:control-reads");
const runId = RunId.make("run:control-reads");
const messageId = MessageId.make("message:control-reads");
const requestId = RuntimeRequestId.make("request:control-reads");
const nodeId = NodeId.make("node:control-reads");
const providerInstanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId: providerInstanceId, model: "gpt-6" };

function fixtureEvents(now: DateTime.Utc): ReadonlyArray<OrchestrationV2DomainEvent> {
  const common = { threadId, occurredAt: now };
  return [
    {
      ...common,
      id: EventId.make("control:thread"),
      type: "thread.created",
      payload: {
        id: threadId,
        projectId: ProjectId.make("project:control-reads"),
        title: "Control reads",
        providerInstanceId,
        modelSelection,
        createdBy: "user",
        creationSource: "web",
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: "/workspace",
        activeProviderThreadId: providerThreadId,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      },
    },
    {
      ...common,
      id: EventId.make("control:provider-thread"),
      type: "provider-thread.updated",
      payload: {
        id: providerThreadId,
        driver,
        providerInstanceId,
        providerSessionId,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: { driver, nativeId: "native-control-thread", strength: "strong" },
        nativeConversationHeadRef: null,
        status: "active",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      },
    },
    {
      ...common,
      id: EventId.make("control:run"),
      type: "run.created",
      payload: {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId,
        modelSelection,
        providerThreadId,
        userMessageId: messageId,
        rootNodeId: nodeId,
        activeAttemptId: attemptId,
        status: "running",
        requestedAt: now,
        startedAt: now,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      },
    },
    {
      ...common,
      id: EventId.make("control:attempt"),
      type: "run-attempt.created",
      payload: {
        id: attemptId,
        runId,
        attemptOrdinal: 1,
        rootNodeId: nodeId,
        providerInstanceId,
        providerThreadId,
        providerTurnId,
        reason: "initial",
        status: "running",
        startedAt: now,
        completedAt: null,
      },
    },
    {
      ...common,
      id: EventId.make("control:turn"),
      type: "provider-turn.updated",
      payload: {
        id: providerTurnId,
        providerThreadId,
        nodeId,
        runAttemptId: attemptId,
        nativeTurnRef: { driver, nativeId: "native-control-turn", strength: "strong" },
        ordinal: 1,
        status: "running",
        startedAt: now,
        completedAt: null,
      },
    },
    {
      ...common,
      id: EventId.make("control:message"),
      type: "message.updated",
      payload: {
        id: messageId,
        threadId,
        runId,
        nodeId,
        role: "user",
        text: "Use the smaller fix.",
        attachments: [],
        streaming: false,
        createdBy: "user",
        creationSource: "web",
        createdAt: now,
        updatedAt: now,
      },
    },
    {
      ...common,
      id: EventId.make("control:request"),
      type: "runtime-request.updated",
      payload: {
        id: requestId,
        nodeId,
        providerTurnId,
        nativeRequestRef: null,
        kind: "user_input",
        status: "resolved",
        responseCapability: { type: "live", providerSessionId },
        createdAt: now,
        resolvedAt: now,
      },
    },
  ];
}

const storageCases = (["sqlite", "memory"] as const).map((storage) => ({
  storage,
  storeLayer:
    storage === "sqlite"
      ? ProjectionStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))
      : ProjectionStore.layerMemory,
}));

it.effect.each(storageCases)(
  "$storage: an addressed control read retains a completed question without transcript bodies",
  ({ storeLayer }) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const events = fixtureEvents(now);
      yield* Effect.forEach(events, (event) => store.apply(event), { discard: true });
      const request = events.find((event) => event.type === "runtime-request.updated");
      assert.ok(request?.type === "runtime-request.updated");
      yield* store.apply({
        id: EventId.make("question:completed-node"),
        type: "node.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: request.payload.nodeId,
          threadId,
          runId,
          parentNodeId: null,
          rootNodeId: nodeId,
          kind: "user_input_request",
          status: "completed",
          countsForRun: false,
          providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          runtimeRequestId: requestId,
          checkpointScopeId: null,
          startedAt: now,
          completedAt: now,
        },
      });
      yield* store.apply({
        ...request,
        id: EventId.make("question:resolved"),
        payload: {
          ...request.payload,
          status: "resolved",
          resolvedAt: now,
          responseCapability: { type: "message" },
          answers: { first: "accepted" },
        },
      });
      const read = yield* store.getThreadSnapshotWindow(threadId, {
        rowLimit: 0,
        controlOnly: true,
        requiredRequestId: requestId,
      });
      const snapshot = buildBoundedThreadStreamSnapshot({
        ...read,
        compactTurnItems: true,
        requiredRequestId: requestId,
      });
      assert.deepEqual(
        snapshot.projection.runtimeRequests.map((request) => request.id),
        [requestId],
      );
      assert.equal(snapshot.projection.runtimeRequests[0]?.status, "resolved");
      assert.isTrue(snapshot.projection.nodes.some((node) => node.id === request.payload.nodeId));
      assert.lengthOf(snapshot.projection.turnItems, 0);
      assert.lengthOf(snapshot.projection.visibleTurnItems, 0);
      assert.lengthOf(snapshot.projection.messages, 0);
      const ordinary = yield* store.getThreadSnapshotWindow(threadId, {
        rowLimit: 0,
        controlOnly: true,
      });
      assert.isFalse(
        ordinary.projection.runtimeRequests.some((request) => request.id === requestId),
      );
    }).pipe(Effect.provide(storeLayer)),
);

it.effect.each(storageCases)(
  "$storage: recovery selects only unresolved messages from their exact provider thread",
  ({ storeLayer }) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const pendingDeliveryIds = (...input: Parameters<typeof store.getPendingMessageDeliveries>) =>
        store
          .getPendingMessageDeliveries(...input)
          .pipe(Effect.map((messages) => messages.map((pending) => pending.id)));
      const now = yield* DateTime.now;
      const events = fixtureEvents(now);
      yield* Effect.forEach(events, (event) => store.apply(event), { discard: true });
      const message = events.find((event) => event.type === "message.updated");
      assert.ok(message?.type === "message.updated");
      yield* store.apply({
        ...message,
        id: EventId.make("receipt:unknown-message"),
        payload: { ...message.payload, delivery: "unknown" },
      });
      yield* store.apply({
        id: EventId.make("receipt:source-item"),
        type: "turn-item.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: derive.userTurnItem({ messageId }),
          threadId,
          runId,
          nodeId,
          providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "completed",
          title: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "user_message",
          messageId,
          inputIntent: "steer",
          text: message.payload.text,
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        },
      });
      assert.deepEqual(yield* pendingDeliveryIds(threadId, providerThreadId), [messageId]);
      assert.deepEqual(
        yield* pendingDeliveryIds(threadId, ProviderThreadId.make("other-source")),
        [],
      );
      const attempt = events.find((event) => event.type === "run-attempt.created")!;
      assert.ok(attempt.type === "run-attempt.created");
      const sourceItem = yield* store.getTurnItem({
        threadId,
        itemId: derive.userTurnItem({ messageId }),
      });
      assert.ok(sourceItem?.type === "user_message");
      yield* store.apply({
        ...message,
        id: EventId.make("receipt:unsent-message"),
        payload: { ...message.payload, delivery: "pending" },
      });
      yield* store.apply({
        id: EventId.make("receipt:unsent-item"),
        type: "turn-item.updated",
        threadId,
        occurredAt: now,
        payload: { ...sourceItem, providerTurnId: null },
      });
      yield* store.apply({
        ...attempt,
        id: EventId.make("receipt:unstarted-attempt"),
        type: "run-attempt.updated",
        payload: { ...attempt.payload, status: "pending", providerTurnId: null, startedAt: null },
      });
      assert.deepEqual(yield* pendingDeliveryIds(threadId, providerThreadId), []);
      yield* store.apply({
        ...attempt,
        id: EventId.make("receipt:attempted-message"),
        type: "run-attempt.updated",
        payload: { ...attempt.payload, status: "failed", providerTurnId: null },
      });
      assert.deepEqual(yield* pendingDeliveryIds(threadId, providerThreadId), [messageId]);
      yield* store.apply({
        ...attempt,
        id: EventId.make("receipt:unconfirmed-attempt"),
        type: "run-attempt.updated",
        payload: { ...attempt.payload, status: "pending", providerTurnId: null, startedAt: null },
      });
      yield* store.apply({
        ...message,
        id: EventId.make("receipt:uncertain-message"),
        payload: { ...message.payload, delivery: "unknown" },
      });
      assert.deepEqual(yield* pendingDeliveryIds(threadId, providerThreadId), [messageId]);
      yield* store.apply({
        id: EventId.make("receipt:accepted"),
        type: "message.delivery.updated",
        threadId,
        occurredAt: now,
        payload: { messageId, delivery: "accepted" },
      });
      assert.deepEqual(yield* pendingDeliveryIds(threadId, providerThreadId), []);
    }).pipe(Effect.provide(storeLayer)),
);

it.effect.each(storageCases)(
  "$storage: opening requests follow own turn publication instead of queued Run order or inherited history",
  ({ storeLayer }) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const events = fixtureEvents(now);
      const initial = events.find((event) => event.type === "run.created")!;
      const originalMessage = events.find((event) => event.type === "message.updated")!;
      const originalThread = events.find((event) => event.type === "thread.created")!;
      if (
        initial.type !== "run.created" ||
        originalMessage.type !== "message.updated" ||
        originalThread.type !== "thread.created"
      )
        return;
      yield* Effect.forEach(
        events,
        (event) =>
          store.apply(
            event.type === "run.created"
              ? { ...event, payload: { ...event.payload, status: "queued" } }
              : event,
          ),
        { discard: true },
      );
      assert.isNull(yield* store.getOpeningRequest(threadId));
      const sentRunId = RunId.make("run:sent-second");
      const sentMessageId = MessageId.make("message:sent-second");
      const text = "The second Run was sent first. ".repeat(100);
      yield* store.apply({
        ...initial,
        id: EventId.make("opening:run2"),
        payload: { ...initial.payload, id: sentRunId, userMessageId: sentMessageId, ordinal: 2 },
      });
      yield* store.apply({
        ...originalMessage,
        id: EventId.make("opening:message2"),
        payload: { ...originalMessage.payload, id: sentMessageId, runId: sentRunId, text },
      });
      const published = {
        id: EventId.make("opening:sent"),
        type: "turn-item.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: TurnItemId.make("item:sent-second"),
          threadId,
          runId: sentRunId,
          nodeId,
          providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          parentItemId: null,
          title: null,
          startedAt: now,
          completedAt: now,
          ordinal: 200,
          status: "completed",
          updatedAt: now,
          type: "user_message",
          messageId: sentMessageId,
          inputIntent: "turn_start",
          text,
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        },
      } satisfies Extract<OrchestrationV2DomainEvent, { type: "turn-item.updated" }>;
      yield* store.apply(published);
      assert.equal((yield* store.getOpeningRequest(threadId))?.id, sentMessageId);
      assert.equal((yield* store.getOpeningRequest(threadId))?.text, text);
      yield* store.apply({
        ...initial,
        id: EventId.make("opening:resume1"),
        type: "run.updated",
        payload: { ...initial.payload, status: "starting" },
      });
      yield* store.apply({
        ...published,
        id: EventId.make("opening:resumed"),
        payload: {
          ...published.payload,
          id: TurnItemId.make("item:resumed-first"),
          runId,
          messageId,
          ordinal: 100,
          inputIntent: "queued_turn",
          text: originalMessage.payload.text,
        },
      });
      assert.equal((yield* store.getOpeningRequest(threadId))?.id, sentMessageId);
      const fork = ThreadId.make("thread:captured-side");
      yield* store.apply({
        ...originalThread,
        id: EventId.make("opening:fork"),
        threadId: fork,
        payload: {
          ...originalThread.payload,
          id: fork,
          lineage: { rootThreadId: fork, parentThreadId: null, relationshipToParent: null },
          forkedFrom: { type: "run", threadId, runId: sentRunId },
        },
      });
      assert.isNull(yield* store.getOpeningRequest(fork));
      assert.isNull(yield* store.getOpeningRequest(ThreadId.make("foreign")));
    }).pipe(Effect.provide(storeLayer)),
);

it.effect.each(storageCases)(
  "$storage: an empty opening body remains authoritative and steering alone does not create an opening request",
  ({ storeLayer }) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const events = fixtureEvents(now);
      yield* Effect.forEach(events, (event) => store.apply(event), { discard: true });
      const user = events.find((event) => event.type === "message.updated")!;
      if (user.type !== "message.updated") return;
      yield* store.apply({
        ...user,
        id: EventId.make("opening:empty"),
        payload: { ...user.payload, text: "" },
      });
      const steer = {
        id: EventId.make("opening:steer"),
        type: "turn-item.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: TurnItemId.make("item:steer"),
          threadId,
          runId,
          nodeId,
          providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          parentItemId: null,
          title: null,
          startedAt: now,
          completedAt: now,
          ordinal: 200,
          status: "completed",
          updatedAt: now,
          type: "user_message",
          messageId,
          inputIntent: "steer",
          text: "",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        },
      } satisfies Extract<OrchestrationV2DomainEvent, { type: "turn-item.updated" }>;
      yield* store.apply(steer);
      assert.isNull(yield* store.getOpeningRequest(threadId));
      yield* store.apply({
        ...steer,
        id: EventId.make("opening:start"),
        payload: {
          ...steer.payload,
          id: TurnItemId.make("item:first"),
          ordinal: 2,
          inputIntent: "turn_start",
        },
      });
      assert.equal((yield* store.getOpeningRequest(threadId))?.id, messageId);
      assert.equal((yield* store.getOpeningRequest(threadId))?.text, "");
    }).pipe(Effect.provide(storeLayer)),
);

it.effect.each(storageCases)(
  "$storage: resolves the submitted message's Run rather than another foreground Run",
  ({ storeLayer }) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const events = fixtureEvents(now);
      yield* Effect.forEach(events, (event) => store.apply(event), { discard: true });
      const original = events.find((event) => event.type === "run.created")!;
      if (original.type !== "run.created") return;
      yield* store.apply({
        ...original,
        id: EventId.make("newer-run"),
        payload: {
          ...original.payload,
          id: RunId.make("run:newer"),
          ordinal: 2,
          userMessageId: MessageId.make("message:newer"),
        },
      });
      assert.deepEqual(yield* store.getRunOutcome({ threadId, messageId }), {
        runId,
        userMessageId: messageId,
        startedAt: DateTime.formatIso(now),
        status: "running",
        completedAt: null,
        finalAssistantItemId: null,
      });
      assert.isNull(yield* store.getRunOutcome({ threadId: ThreadId.make("foreign"), messageId }));
      assert.isNull(yield* store.getRunOutcome({ threadId, messageId: MessageId.make("missing") }));
    }).pipe(Effect.provide(storeLayer)),
);

it.effect(
  "Run outcome reads only indexed metadata and locates the root assistant without decoding bodies",
  () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      yield* Effect.forEach(fixtureEvents(now), (event) => store.apply(event), { discard: true });
      const giant = "x".repeat(2 * 1024 * 1024);
      yield* sql`UPDATE orchestration_v2_projection_messages SET payload_json=json_set(payload_json,'$.text',${giant}) WHERE message_id=${messageId}`;
      yield* sql`INSERT INTO orchestration_v2_projection_nodes(node_id,thread_id,run_id,parent_node_id,root_node_id,kind,status,payload_json)
      VALUES('answer-node',${threadId},${runId},${nodeId},${nodeId},'assistant_message','completed','{}'),
        ('native-child',${threadId},${runId},'child-root','child-root','assistant_message','completed','{}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,run_id,node_id,ordinal,type,status,updated_at,payload_json)
      VALUES('root-answer',${threadId},${runId},'answer-node',1,'assistant_message','completed',${DateTime.formatIso(now)},json_object('text',${giant})),
        ('native-child-answer',${threadId},${runId},'native-child',2,'assistant_message','completed',${DateTime.formatIso(now)},json_object('text',${giant}))`;
      yield* sql`UPDATE orchestration_v2_projection_runs SET status='completed',completed_at=${DateTime.formatIso(now)} WHERE run_id=${runId}`;
      const expected = {
        runId,
        userMessageId: messageId,
        startedAt: DateTime.formatIso(now),
        status: "completed",
        completedAt: DateTime.formatIso(now),
        finalAssistantItemId: TurnItemId.make("root-answer"),
      } satisfies ProjectionStore.ProjectionRunOutcome;
      assert.deepEqual(yield* store.getRunOutcome({ threadId, messageId }), expected);
      // Run lookup remains usable without a user-message body or provider session.
      yield* sql`UPDATE orchestration_v2_projection_messages SET payload_json='invalid body' WHERE message_id=${messageId}`;
      yield* sql`DELETE FROM orchestration_v2_projection_provider_threads WHERE thread_id=${threadId}`;
      assert.deepEqual(yield* store.getRunOutcome({ threadId, runId }), expected);
    }).pipe(
      Effect.provide(ProjectionStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))),
    ),
);

it.effect.each(storageCases)(
  "$storage: Run outcomes retain their own root reply and expose rollback settlement through either key",
  ({ storeLayer }) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const events = fixtureEvents(now);
      yield* Effect.forEach(events, (event) => store.apply(event), { discard: true });
      const runEvent = events.find((event) => event.type === "run.created")!;
      const newerRunId = RunId.make("run:newer");
      yield* store.apply({
        ...runEvent,
        id: EventId.make("newer-run"),
        payload: {
          ...runEvent.payload,
          id: newerRunId,
          ordinal: 2,
          userMessageId: MessageId.make("message:newer"),
        },
      });
      const replies = [
        { id: "first-root-reply", runId, rootNodeId: nodeId, ordinal: 1 },
        { id: "final-root-reply", runId, rootNodeId: nodeId, ordinal: 2 },
        { id: "child-reply", runId, rootNodeId: NodeId.make("child-root"), ordinal: 3 },
        { id: "next-run-reply", runId: newerRunId, rootNodeId: nodeId, ordinal: 4 },
        { id: "old-attempt-reply", runId, rootNodeId: NodeId.make("old-attempt"), ordinal: 5 },
        { id: "commentary-after-answer", runId, rootNodeId: nodeId, ordinal: 6 },
      ];
      yield* Effect.forEach(
        replies,
        (reply) =>
          Effect.gen(function* () {
            const replyNodeId = NodeId.make(`node:${reply.id}`);
            // Providers project each assistant message as its own node under the attempt root.
            yield* store.apply({
              id: EventId.make(`node-event:${reply.id}`),
              type: "node.updated",
              threadId,
              occurredAt: now,
              payload: {
                id: replyNodeId,
                threadId,
                runId: reply.runId,
                parentNodeId: reply.rootNodeId,
                rootNodeId: reply.rootNodeId,
                kind: "assistant_message",
                status: "completed",
                countsForRun: false,
                providerThreadId,
                providerTurnId,
                nativeItemRef: null,
                runtimeRequestId: null,
                checkpointScopeId: null,
                startedAt: now,
                completedAt: now,
              },
            });
            yield* store.apply({
              id: EventId.make(`event:${reply.id}`),
              type: "turn-item.updated",
              threadId,
              occurredAt: now,
              payload: {
                runId: reply.runId,
                ordinal: reply.ordinal,
                nodeId: replyNodeId,
                id: TurnItemId.make(reply.id),
                threadId,
                providerThreadId,
                providerTurnId,
                nativeItemRef: null,
                parentItemId: null,
                status: "completed",
                title: null,
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                type: "assistant_message",
                ...(reply.id === "final-root-reply"
                  ? {}
                  : {
                      responseKind:
                        reply.id === "commentary-after-answer"
                          ? ("commentary" as const)
                          : ("final" as const),
                    }),
                messageId: MessageId.make(`message:${reply.id}`),
                text: reply.id,
                streaming: false,
              },
            });
          }),
        { discard: true },
      );
      for (const status of [
        "completed",
        "failed",
        "interrupted",
        "cancelled",
        "rolled_back",
      ] as const) {
        yield* store.apply({
          ...runEvent,
          id: EventId.make(`settled:${status}`),
          type: "run.updated",
          payload: { ...runEvent.payload, status, activeAttemptId: null, completedAt: now },
        });
        const expected = {
          runId,
          userMessageId: messageId,
          startedAt: DateTime.formatIso(now),
          status,
          completedAt: DateTime.formatIso(now),
          finalAssistantItemId: TurnItemId.make("final-root-reply"),
        };
        assert.deepEqual(yield* store.getRunOutcome({ threadId, runId }), expected);
        assert.deepEqual(yield* store.getRunOutcome({ threadId, messageId }), expected);
      }
      assert.isNull(yield* store.getRunOutcome({ threadId: ThreadId.make("foreign"), runId }));
      assert.isNull(yield* store.getRunOutcome({ threadId, runId: RunId.make("missing") }));
    }).pipe(Effect.provide(storeLayer)),
);

it.effect.each(storageCases)(
  "$storage: a Run outcome says whether the last notice it received was bad news",
  ({ storeLayer }) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      yield* Effect.forEach(fixtureEvents(now), (event) => store.apply(event), { discard: true });
      const wait = { kind: "wait", condition: "checks" } as const;
      const notices = [
        { source: wait, outcome: "failed", bad: true },
        // The Agent fixed it, and the next notice says so.
        { source: wait, outcome: "completed", bad: false },
        { source: { kind: "command" }, outcome: "failed", bad: true },
        // A watch that only reports progress is no verdict, nor is a command that never said.
        { source: { kind: "monitor" }, outcome: "updated", bad: false },
        // A Wait that ran out of time has no answer to give.
        { source: wait, outcome: "unknown", bad: true },
        { source: { kind: "command" }, outcome: "unknown", bad: false },
      ] as const;
      for (const [index, { source, outcome, bad }] of notices.entries()) {
        yield* store.apply({
          id: EventId.make(`notice-event:${index}`),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: {
            runId,
            ordinal: index + 1,
            nodeId: null,
            id: TurnItemId.make(`notice:${index}`),
            threadId,
            providerThreadId,
            providerTurnId,
            nativeItemRef: null,
            parentItemId: null,
            status: "completed",
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "notification",
            source,
            outcome,
            summary: "Something ended",
          },
        });
        assert.equal(
          (yield* store.getRunOutcome({ threadId, runId }))?.lastNoticeFailed ?? false,
          bad,
          `${source.kind} ${outcome}`,
        );
      }
    }).pipe(Effect.provide(storeLayer)),
);

it.effect.each(storageCases)(
  "$storage: a Thread's latest reply is its own last answer from a settled Run",
  ({ storeLayer }) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const events = fixtureEvents(now);
      yield* Effect.forEach(events, (event) => store.apply(event), { discard: true });
      const runEvent = events.find((event) => event.type === "run.created")!;
      if (runEvent.type !== "run.created") return;
      // Nothing has been answered while the only Run is still working.
      assert.deepEqual(yield* store.getLatestReplies([threadId]), []);
      const newerRunId = RunId.make("run:newer");
      yield* store.apply({
        ...runEvent,
        id: EventId.make("newer-run"),
        payload: {
          ...runEvent.payload,
          id: newerRunId,
          ordinal: 2,
          userMessageId: MessageId.make("message:newer"),
        },
      });
      const long = "y".repeat(ProjectionStore.LATEST_REPLY_TEXT_LIMIT + 50);
      const replies = [
        { id: "settled-answer", runId, rootNodeId: nodeId, ordinal: 1, text: long },
        { id: "child-answer", runId, rootNodeId: NodeId.make("child-root"), ordinal: 2 },
        { id: "settled-note", runId, rootNodeId: nodeId, ordinal: 3, commentary: true },
        { id: "settled-empty", runId, rootNodeId: nodeId, ordinal: 4, text: "" },
        { id: "newer-answer", runId: newerRunId, rootNodeId: nodeId, ordinal: 5 },
      ];
      yield* Effect.forEach(
        replies,
        (reply) =>
          Effect.gen(function* () {
            const replyNodeId = NodeId.make(`node:${reply.id}`);
            yield* store.apply({
              id: EventId.make(`node-event:${reply.id}`),
              type: "node.updated",
              threadId,
              occurredAt: now,
              payload: {
                id: replyNodeId,
                threadId,
                runId: reply.runId,
                parentNodeId: reply.rootNodeId,
                rootNodeId: reply.rootNodeId,
                kind: "assistant_message",
                status: "completed",
                countsForRun: false,
                providerThreadId,
                providerTurnId,
                nativeItemRef: null,
                runtimeRequestId: null,
                checkpointScopeId: null,
                startedAt: now,
                completedAt: now,
              },
            });
            yield* store.apply({
              id: EventId.make(`event:${reply.id}`),
              type: "turn-item.updated",
              threadId,
              occurredAt: now,
              payload: {
                runId: reply.runId,
                ordinal: reply.ordinal,
                nodeId: replyNodeId,
                id: TurnItemId.make(reply.id),
                threadId,
                providerThreadId,
                providerTurnId,
                nativeItemRef: null,
                parentItemId: null,
                status: "completed",
                title: null,
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                type: "assistant_message",
                responseKind: reply.commentary ? ("commentary" as const) : ("final" as const),
                messageId: MessageId.make(`message:${reply.id}`),
                text: reply.text ?? reply.id,
                streaming: false,
              },
            });
          }),
        { discard: true },
      );
      const settle = (id: RunId, ordinal: number, status: "completed" | "rolled_back") =>
        store.apply({
          ...runEvent,
          id: EventId.make(`settled:${id}:${status}`),
          type: "run.updated",
          payload: {
            ...runEvent.payload,
            id,
            ordinal,
            status,
            activeAttemptId: null,
            completedAt: now,
          },
        });
      yield* settle(runId, 1, "completed");
      // The newer Run still works, so the settled Run's own answer is the latest reply. A
      // subagent's answer, a note and an empty message never stand for it.
      assert.deepEqual(yield* store.getLatestReplies([ThreadId.make("foreign"), threadId]), [
        {
          threadId,
          runId,
          text: long.slice(0, ProjectionStore.LATEST_REPLY_TEXT_LIMIT),
          completedAt: DateTime.formatIso(now),
        },
      ]);
      yield* settle(newerRunId, 2, "completed");
      assert.deepEqual(
        (yield* store.getLatestReplies([threadId])).map((reply) => reply.text),
        ["newer-answer"],
      );
      // A rolled-back Run left the conversation, and its reply with it.
      yield* settle(newerRunId, 2, "rolled_back");
      assert.deepEqual(
        (yield* store.getLatestReplies([threadId])).map((reply) => reply.runId),
        [runId],
      );
    }).pipe(Effect.provide(storeLayer)),
);

it.effect.each(storageCases)(
  "$storage: finds the active root turn without an attempt reverse link",
  ({ storeLayer }) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const events = fixtureEvents(now).map((event) =>
        event.type === "run-attempt.created"
          ? { ...event, payload: { ...event.payload, providerTurnId: null } }
          : event,
      );
      yield* Effect.forEach(events, (event) => store.apply(event), { discard: true });
      const running = yield* store.getRunningTurnContext(threadId);
      assert.equal(running.providerTurn?.id, providerTurnId);
      const turnEvent = events.find((event) => event.type === "provider-turn.updated")!;
      yield* store.apply({
        ...turnEvent,
        payload: { ...turnEvent.payload, status: "completed", completedAt: now },
      });
      assert.isUndefined((yield* store.getRunningTurnContext(threadId)).providerTurn);
    }).pipe(Effect.provide(storeLayer)),
);
it.effect.each(storageCases)(
  "$storage: controls and replies read only their exact durable targets",
  ({ storage, storeLayer }) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const events = fixtureEvents(now);
      yield* Effect.forEach(events, (event) => store.apply(event), { discard: true });
      if (storage === "sqlite") {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO orchestration_v2_projection_messages
        (message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json)
        VALUES ('message:unrelated-obsolete', ${threadId}, ${runId}, ${nodeId}, 'assistant', 0,
          ${DateTime.formatIso(now)}, ${DateTime.formatIso(now)}, '{"obsolete":"transcript"}')`;
        assert.equal((yield* Effect.exit(store.getThreadProjection(threadId)))._tag, "Failure");
        const queryPlan = yield* sql<{ detail: string }>`EXPLAIN QUERY PLAN
          SELECT payload_json FROM orchestration_v2_projection_turn_items
          WHERE thread_id = ${threadId} AND node_id = ${nodeId}
            AND type IN ('approval_request', 'user_input_request')
            AND json_extract(payload_json, '$.requestId') = ${requestId}
          ORDER BY ordinal ASC LIMIT 1`;
        assert.isTrue(queryPlan.some((row) => row.detail.includes("turn_items_node_ordinal_idx")));
      }
      const running = yield* store.getRunningTurnContext(threadId);
      assert.equal(running.run?.id, runId);
      assert.equal(running.providerThread?.id, providerThreadId);
      assert.equal(running.providerTurn?.id, providerTurnId);
      const providerContext = yield* store.getThreadProviderContext(threadId, providerInstanceId);
      assert.equal(providerContext.thread.id, threadId);
      assert.deepEqual(
        providerContext.providerThreads.map((thread) => thread.id),
        [providerThreadId],
      );
      const responseContext = yield* store.getRuntimeResponseContext(threadId, requestId);
      assert.equal(responseContext.request?.id, requestId);
      const target = { providerThreadId, providerTurnId, attemptId, messageId };
      const context = yield* store.getProviderControlContext(threadId, target);
      assert.equal(context.providerThread?.id, providerThreadId);
      assert.equal(context.providerTurn?.id, providerTurnId);
      assert.equal(context.attempt?.id, attemptId);
      assert.equal(context.message?.text, "Use the smaller fix.");
      assert.equal(context.run?.id, runId);
      assert.equal((yield* store.getRuntimeRequest(threadId, requestId))?.status, "resolved");
      assert.isUndefined(
        yield* store.getRuntimeRequest(threadId, RuntimeRequestId.make("request:missing")),
      );
      const absent = yield* store.getProviderControlContext(threadId, {
        providerThreadId: ProviderThreadId.make("provider-thread:missing"),
        providerTurnId: ProviderTurnId.make("provider-turn:missing"),
      });
      assert.isUndefined(absent.providerThread);
      assert.isUndefined(absent.providerTurn);
      const missingThread = yield* store
        .getRuntimeRequest(ThreadId.make("thread:missing"), requestId)
        .pipe(Effect.flip);
      assert.instanceOf(missingThread, ProjectionStore.ProjectionStoreThreadNotFoundError);

      const calls: string[] = [];
      const layerSessions = Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
        get: () =>
          Effect.succeed(
            Option.some({
              interruptTurn: () =>
                Effect.sync(() => {
                  calls.push("interrupt");
                }),
              steerTurn: (input: { message: { text: string }; runId: RunId }) =>
                Effect.sync(() => {
                  assert.equal(input.runId, runId);
                  calls.push(input.message.text);
                }),
              respondToRuntimeRequest: () =>
                Effect.sync(() => {
                  calls.push("reply");
                }),
            } as never),
          ),
      });
      yield* Effect.gen(function* () {
        const control = yield* ProviderTurnControlService.ProviderTurnControlServiceV2;
        const reply = yield* RuntimeRequestService.RuntimeRequestServiceV2;
        yield* control.interrupt({ threadId, providerThreadId, providerTurnId, providerSessionId });
        yield* control.steer({
          delivery: "prompt",
          threadId,
          providerThreadId,
          providerTurnId,
          providerSessionId,
          messageId,
        });
        yield* reply.respond({
          threadId,
          providerSessionId,
          requestId,
          answers: { scope: "Use the smaller fix." },
        });
        assert.deepEqual(calls, ["interrupt", "Use the smaller fix.", "reply"]);
        const wrongSession = ProviderSessionId.make("session:wrong");
        assert.equal(
          (yield* Effect.exit(
            control.interrupt({
              threadId,
              providerThreadId,
              providerTurnId,
              providerSessionId: wrongSession,
            }),
          ))._tag,
          "Failure",
        );
        assert.equal(
          (yield* Effect.exit(
            reply.respond({
              threadId,
              providerSessionId: wrongSession,
              requestId,
              answers: { scope: "Use the smaller fix." },
            }),
          ))._tag,
          "Failure",
        );
        assert.lengthOf(calls, 3);
        const turn = context.providerTurn!;
        yield* store.apply({
          id: EventId.make("control:turn-completed"),
          type: "provider-turn.updated",
          threadId,
          occurredAt: now,
          payload: { ...turn, status: "completed", completedAt: now },
        });
        // A settled turn's Stop still reaches the adapter, which alone knows
        // whether it runs background work for the thread.
        yield* control.interrupt({ threadId, providerThreadId, providerTurnId, providerSessionId });
        assert.deepEqual(calls, ["interrupt", "Use the smaller fix.", "reply", "interrupt"]);
      }).pipe(
        Effect.provide(
          Layer.merge(ProviderTurnControlService.layer, RuntimeRequestService.layer).pipe(
            Layer.provide(layerSessions),
            Layer.provide(Layer.mock(RuntimeApprovalDelivery)({})),
            Layer.provide(Layer.mock(ProviderEventIngestor.ProviderEventIngestorV2)({})),
            Layer.provide(Layer.mock(EventSink.EventSinkV2)({ write: () => Effect.succeed([]) })),
          ),
        ),
      );
    }).pipe(Effect.provide(Layer.merge(storeLayer, SqlitePersistence.layerMemory))),
);

it.effect(
  "Project activity checks descendant metadata and native background independently of a terminal foreground",
  () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      yield* Effect.forEach(fixtureEvents(now), (event) => store.apply(event), { discard: true });
      const projectId = ProjectId.make("project:control-reads");
      const childId = ThreadId.make("thread:activity-child");
      yield* sql`INSERT INTO orchestration_v2_projection_threads
      (thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,archived_at,deleted_at,payload_json)
      SELECT ${childId},project_id,'Child',default_provider,runtime_mode,interaction_mode,created_at,updated_at,
        updated_at,updated_at,'{"obsolete":"thread"}' FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}`;
      yield* sql`INSERT INTO orchestration_v2_projection_subagents
      (subagent_id,thread_id,run_id,parent_node_id,provider,driver,provider_instance_id,provider_thread_id,child_thread_id,origin,status,started_at,completed_at,updated_at,payload_json)
      VALUES ('task:activity-child',${childId},NULL,'node:activity-child','codex','codex','codex',NULL,NULL,
        'provider_native','running',NULL,NULL,${DateTime.formatIso(now)},'{"obsolete":"task"}')`;
      yield* sql`UPDATE orchestration_v2_projection_runtime_requests SET status = 'pending',payload_json = '{"obsolete":"request"}'
      WHERE runtime_request_id = ${requestId}`;
      yield* sql`UPDATE orchestration_v2_projection_runs SET payload_json = '{"obsolete":"run"}' WHERE run_id = ${runId}`;
      const initial = yield* store.getProjectExecutionActivity(projectId);
      assert.deepEqual(initial.run, { threadId, runId, status: "running" });
      assert.deepEqual(initial.runtimeRequest, { threadId, requestId });
      assert.deepEqual(initial.nativeBackground, {
        threadId: childId,
        taskId: "task:activity-child",
      });
      assert.isAtLeast(initial.snapshotSequence, 0);
      yield* sql`UPDATE orchestration_v2_projection_runs SET status = 'completed' WHERE run_id = ${runId}`;
      yield* sql`UPDATE orchestration_v2_projection_runtime_requests SET status = 'resolved' WHERE runtime_request_id = ${requestId}`;
      const background = yield* store.getProjectExecutionActivity(projectId);
      assert.isNull(background.run);
      assert.isNull(background.runtimeRequest);
      assert.deepEqual(background.nativeBackground, initial.nativeBackground);
      yield* sql`UPDATE orchestration_v2_projection_subagents SET status = 'completed' WHERE subagent_id = 'task:activity-child'`;
      const idle = yield* store.getProjectExecutionActivity(projectId);
      assert.isNull(idle.nativeBackground);
      yield* sql`UPDATE orchestration_v2_projection_provider_threads SET payload_json = json_set(payload_json,
      '$.pendingBackgroundTasks',json('[{"kind":"command","taskId":"shell:background"}]')) WHERE provider_thread_id = ${providerThreadId}`;
      const shell = yield* store.getProjectExecutionActivity(projectId);
      assert.deepEqual(shell.nativeBackground, { threadId, taskId: "shell:background" });
      const unrelated = yield* store.getProjectExecutionActivity(ProjectId.make("project:other"));
      assert.isNull(unrelated.run);
      assert.isNull(unrelated.runtimeRequest);
      assert.isNull(unrelated.nativeBackground);
      const plan = yield* sql<{ detail: string }>`EXPLAIN QUERY PLAN
      SELECT request.thread_id,request.runtime_request_id FROM orchestration_v2_projection_threads AS thread
      CROSS JOIN orchestration_v2_projection_runtime_requests AS request ON request.thread_id = thread.thread_id
      WHERE thread.project_id = ${projectId} AND request.status IN ('pending','waiting') LIMIT 1`;
      assert.isTrue(plan.some((row) => row.detail.includes("threads_project_updated_idx")));
      assert.isTrue(plan.some((row) => row.detail.includes("runtime_requests_thread_status_idx")));
    }).pipe(
      Effect.provide(ProjectionStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))),
    ),
);

it.effect.each(storageCases)(
  "$storage: Project activity reads live canonical metadata and becomes idle on settlement",
  ({ storeLayer }) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const events = fixtureEvents(now);
      yield* Effect.forEach(events, (event) => store.apply(event), { discard: true });
      const active = yield* store.getProjectExecutionActivity(
        ProjectId.make("project:control-reads"),
      );
      assert.deepEqual(active.run, { threadId, runId, status: "running" });
      const runEvent = events.find((event) => event.type === "run.created")!;
      yield* store.apply({
        ...runEvent,
        type: "run.updated",
        payload: { ...runEvent.payload, status: "completed", completedAt: now },
      });
      const idle = yield* store.getProjectExecutionActivity(
        ProjectId.make("project:control-reads"),
      );
      assert.isNull(idle.run);
      assert.isNull(idle.runtimeRequest);
      assert.isNull(idle.nativeBackground);
    }).pipe(Effect.provide(storeLayer)),
);

it.effect.each(storageCases)(
  "$storage: a bounded snapshot keeps the foreground Run ahead of a newer draining Run",
  ({ storeLayer }) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const events = fixtureEvents(now);
      yield* Effect.forEach(events, (event) => store.apply(event), { discard: true });
      const running = events.find((event) => event.type === "run.created")!;
      yield* store.apply({
        ...running,
        id: EventId.make("control:draining"),
        payload: {
          ...running.payload,
          id: RunId.make("run:draining"),
          ordinal: 2,
          status: "waiting",
          userMessageId: MessageId.make("message:draining"),
          rootNodeId: null,
          activeAttemptId: null,
        },
      });
      const read = yield* store.getThreadSnapshotWindow(threadId, { rowLimit: 0 });
      const snapshot = buildBoundedThreadStreamSnapshot({ ...read, compactTurnItems: true });
      assert.include(
        snapshot.projection.runs.map((run) => run.id),
        runId,
      );
    }).pipe(Effect.provide(storeLayer)),
);

it.effect(
  "public snapshots retain a bounded visible/control closure from 10k same-Run tasks without task body decoding",
  () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      yield* Effect.forEach(fixtureEvents(now), (event) => store.apply(event), { discard: true });
      const timestamp = DateTime.formatIso(now);
      yield* sql`WITH RECURSIVE task(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM task WHERE n < 10000)
      INSERT INTO orchestration_v2_projection_subagents
      (subagent_id,thread_id,run_id,parent_node_id,provider,driver,provider_instance_id,provider_thread_id,
       child_thread_id,origin,status,started_at,completed_at,updated_at,payload_json)
      SELECT printf('task:%05d',n),${threadId},${runId},${nodeId},'codex','codex','codex',NULL,NULL,
        'provider_native',CASE WHEN n % 2 = 0 THEN 'completed' ELSE 'running' END,${timestamp},NULL,${timestamp},
        json_object('id',printf('task:%05d',n),'threadId',${threadId},'runId',${runId},'parentNodeId',${nodeId},
          'origin','provider_native','createdBy','agent','driver','codex','providerInstanceId','codex',
          'providerThreadId',NULL,'childThreadId',NULL,'nativeTaskRef',NULL,'title','Inspect','model',NULL,
          'status',CASE WHEN n % 2 = 0 THEN 'completed' ELSE 'running' END,
          'startedAt',${timestamp},'completedAt',NULL,'updatedAt',${timestamp},
          'prompt',json_object('obsolete',1),'result',json_object('obsolete',1),'workflow',json_object('obsolete',1)) FROM task`;
      yield* sql`INSERT INTO orchestration_v2_projection_nodes
      (node_id,thread_id,run_id,parent_node_id,root_node_id,kind,status,provider_thread_id,provider_turn_id,
        runtime_request_id,checkpoint_scope_id,started_at,completed_at,payload_json)
      SELECT subagent_id,thread_id,run_id,${nodeId},${nodeId},'subagent',status,NULL,NULL,NULL,NULL,started_at,NULL,
        json_object('id',subagent_id,'threadId',thread_id,'runId',run_id,'parentNodeId',${nodeId},'rootNodeId',${nodeId},
          'kind','subagent','status',status,'countsForRun',json('true'),'providerThreadId',NULL,'providerTurnId',NULL,
          'nativeItemRef',NULL,'runtimeRequestId',NULL,'checkpointScopeId',NULL,'startedAt',started_at,'completedAt',NULL)
      FROM orchestration_v2_projection_subagents WHERE thread_id = ${threadId}`;
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items
      (turn_item_id,thread_id,run_id,node_id,type,status,ordinal,updated_at,payload_json)
      SELECT 'item:' || subagent_id,thread_id,run_id,subagent_id,'subagent',status,CAST(substr(subagent_id,6) AS INTEGER),updated_at,
        json_object('id','item:' || subagent_id,'type','subagent','threadId',thread_id,'runId',run_id,'nodeId',subagent_id,
          'providerThreadId',NULL,'providerTurnId',NULL,'nativeItemRef',NULL,'parentItemId',NULL,
          'ordinal',CAST(substr(subagent_id,6) AS INTEGER),'status',status,'title','Inspect','startedAt',started_at,
          'completedAt',NULL,'updatedAt',updated_at,'subagentId',subagent_id,'origin','provider_native','driver','codex',
          'providerInstanceId','codex','childThreadId',NULL,'prompt',json_object('obsolete',1),'result',json_object('obsolete',1))
      FROM orchestration_v2_projection_subagents WHERE thread_id = ${threadId}`;
      const giant = "x".repeat(20 * 1024 * 1024);
      yield* sql`UPDATE orchestration_v2_projection_subagents SET payload_json = json_set(payload_json,
      '$.prompt',${giant},'$.result',${giant}) WHERE subagent_id = 'task:10000'`;
      yield* sql`UPDATE orchestration_v2_projection_turn_items SET payload_json = json_set(payload_json,
      '$.prompt',${giant},'$.result',${giant}) WHERE turn_item_id = 'item:task:10000'`;
      // Full execution reads deliberately reject the obsolete bodies. The public SQL read never decodes them.
      assert.equal((yield* Effect.exit(store.getThreadProjection(threadId)))._tag, "Failure");
      const read = yield* store.getThreadSnapshotWindow(threadId, {
        rowLimit: 500,
        userTurnLimit: 5,
      });
      const control = yield* store.getThreadSnapshotWindow(threadId, {
        rowLimit: 0,
        controlOnly: true,
      });
      assert.lengthOf(control.projection.turnItems, 0);
      assert.lengthOf(control.projection.visibleTurnItems, 0);
      assert.lengthOf(control.projection.messages, 0);
      assert.isAtMost(control.projection.subagents.length, 4);
      assert.isAtMost(control.projection.nodes.length, 5);
      assert.isAtMost(read.projection.turnItems.length, 500);
      assert.isAtMost(read.projection.subagents.length, 504);
      assert.isAtMost(read.projection.nodes.length, 505);
      const snapshot = buildBoundedThreadStreamSnapshot({ ...read, compactTurnItems: true });
      const encoded = yield* Schema.encodeEffect(
        Schema.toCodecJson(OrchestrationV2ThreadStreamItem),
      )(snapshot);
      assert.isAtMost(
        Buffer.byteLength(JSON.stringify(encoded)),
        THREAD_HISTORY_PAGE_POLICY.maxEncodedBytes,
      );
      assert.isAtMost(snapshot.projection.visibleTurnItems.length, 500);
      assert.isAtMost(
        snapshot.projection.subagents.length,
        snapshot.projection.visibleTurnItems.length + 4,
      );
      assert.isAtMost(
        snapshot.projection.nodes.length,
        snapshot.projection.visibleTurnItems.length + 5,
      );
      assert.isTrue(snapshot.hasMoreHistory);
      assert.isNotNull(snapshot.historyCursor);
      assert.isTrue(
        snapshot.projection.subagents.every(
          (task) => task.prompt === "" && task.result === null && task.workflow === undefined,
        ),
      );
      const older = yield* store.getThreadHistoryPage(threadId, snapshot.historyCursor!);
      assert.isAtMost(older.items.length, 500);
      assert.isTrue(
        older.items.every(
          (row) =>
            row.item.type === "subagent" && row.item.prompt === "" && row.item.result === null,
        ),
      );
      const detail = yield* store.getVisibleTurnItem({
        threadId,
        itemId: TurnItemId.make("item:task:10000"),
      });
      assert.equal(detail?.type, "subagent");
      assert.equal(detail?.type === "subagent" ? detail.prompt.length : 0, giant.length);
      assert.isAtMost(
        Buffer.byteLength(JSON.stringify(projectTurnItemForDetail(detail!))),
        THREAD_HISTORY_PAGE_POLICY.maxEncodedBytes,
      );
    }).pipe(
      Effect.provide(ProjectionStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))),
    ),
);

it.effect.each(storageCases)(
  "$storage: places Antigravity batches under their owning conversation and pages idle as settled",
  ({ storeLayer }) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const later = DateTime.add(now, { seconds: 1 });
      const events = fixtureEvents(now);
      const root = events.find((event) => event.type === "thread.created")!;
      const run = events.find((event) => event.type === "run.created")!;
      const instanceId = ProviderInstanceId.make("antigravity");
      const antigravity = ProviderDriverKind.make("antigravity");
      const selection = { instanceId, model: "gemini" };
      const leadId = ThreadId.make("antigravity-lead");
      const lead = {
        ...root.payload,
        id: leadId,
        providerInstanceId: instanceId,
        modelSelection: selection,
        activeProviderThreadId: null,
        lineage: { rootThreadId: leadId, parentThreadId: null, relationshipToParent: null },
      };
      const spawn = (parentThread: OrchestrationV2AppThread, name: string, taskId: NodeId) =>
        makeSubagentChildThread({
          parentThread,
          childThreadId: ThreadId.make(name),
          parentNodeId: taskId,
          activeProviderThreadId: null,
          providerInstanceId: instanceId,
          modelSelection: selection,
          title: name,
          now,
          createdBy: "agent",
          creationSource: "provider",
        });
      const create = (thread: OrchestrationV2AppThread) =>
        store.apply({
          ...root,
          id: EventId.make(thread.id),
          threadId: thread.id,
          payload: thread,
        });
      const child = spawn(root.payload, "antigravity-child", NodeId.make("first-delegation"));
      const delegationId = NodeId.make("current-delegation");
      const task = (
        id: NodeId,
        owner: ThreadId,
        ownerRunId: RunId,
        parentNodeId: NodeId,
        childThreadId: ThreadId,
        origin: OrchestrationV2Subagent["origin"],
      ): OrchestrationV2Subagent => ({
        id,
        threadId: owner,
        runId: ownerRunId,
        parentNodeId,
        driver: antigravity,
        origin,
        createdBy: "agent",
        providerInstanceId: instanceId,
        providerThreadId: null,
        childThreadId,
        nativeTaskRef:
          origin === "provider_native"
            ? { driver: antigravity, nativeId: id, strength: "strong" }
            : null,
        prompt: "Research",
        title: "Research",
        model: null,
        status: "running",
        result: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      });
      const update = (payload: OrchestrationV2Subagent) =>
        store.apply({
          type: "subagent.updated",
          id: EventId.make(`${payload.id}:${payload.status}`),
          threadId: payload.threadId,
          occurredAt: payload.updatedAt,
          payload,
        });
      yield* store.apply(root);
      yield* store.apply(run);
      yield* create(lead);
      yield* create(child);
      const firstDelegation = task(
        NodeId.make("first-delegation"),
        threadId,
        runId,
        nodeId,
        child.id,
        "app_owned",
      );
      yield* update({ ...firstDelegation, status: "completed", completedAt: now });
      yield* update(task(delegationId, threadId, runId, nodeId, child.id, "app_owned"));

      const startRun = (owner: ThreadId, delegatedTaskId?: NodeId) => {
        const payload = {
          ...run.payload,
          id: RunId.make(`${owner}:run`),
          threadId: owner,
          providerInstanceId: instanceId,
          modelSelection: selection,
          providerThreadId: null,
          rootNodeId: NodeId.make(`${owner}:turn`),
          ...(delegatedTaskId === undefined ? {} : { delegatedTaskId }),
        };
        return store
          .apply({ ...run, id: EventId.make(payload.id), threadId: owner, payload })
          .pipe(Effect.as(payload));
      };
      const leadRun = yield* startRun(lead.id);
      const childRun = yield* startRun(child.id, delegationId);
      const batch = Effect.fnUntraced(function* (
        name: string,
        owner: OrchestrationV2AppThread,
        ownerRun: typeof leadRun,
      ) {
        const id = NodeId.make(name);
        const detail = spawn(owner, `${name}:detail`, id);
        yield* create(detail);
        return task(id, owner.id, ownerRun.id, ownerRun.rootNodeId, detail.id, "provider_native");
      });
      const leadBatch = yield* batch("lead-batch", lead, leadRun);
      yield* update({ ...leadBatch, status: "idle", completedAt: now });
      // Put the first batch past the Done cursor.
      for (let i = 0; i < 10; i++) {
        const other = yield* batch(`new-batch-${i}`, lead, leadRun);
        yield* update({ ...other, status: "idle", completedAt: later, updatedAt: later });
      }
      const leadOverview = yield* store.getThreadSubagentOverview({ threadId: lead.id });
      assert.deepEqual([leadOverview.active.totalCount, leadOverview.terminal.totalCount], [0, 11]);
      assert.lengthOf(leadOverview.terminal.items, 10);
      const older = yield* store.getThreadSubagentOverview({
        threadId: lead.id,
        terminalCursor: leadOverview.terminal.nextCursor!,
      });
      assert.equal(older.terminal.totalCount, 11);
      assert.isNull(older.terminal.nextCursor);
      assert.deepEqual(
        older.terminal.items.map(({ id, parentTaskId, parentTaskChildThreadId }) => [
          id,
          parentTaskId,
          parentTaskChildThreadId,
        ]),
        [[leadBatch.id, null, null]],
      );

      const nested = yield* batch("nested-batch", child, childRun);
      yield* update({ ...nested, status: "idle", completedAt: now });
      const addressed = { threadId, taskId: nested.id };
      const settled = yield* store.getThreadSubagentOverview(addressed);
      assert.deepEqual([settled.active.totalCount, settled.terminal.totalCount], [0, 1]);
      const item = settled.terminal.items[0]!;
      assert.deepEqual(
        [item.id, item.threadId, item.runId, item.taskId, item.childThreadId],
        [nested.id, child.id, childRun.id, nested.id, nested.childThreadId],
      );
      assert.deepEqual([item.parentTaskId, item.parentTaskChildThreadId], [delegationId, child.id]);
      const tree = yield* store.getThreadSubagentOverview({ threadId });
      assert.deepEqual(tree.terminal.items[0], item);
      const control = { rowLimit: 0, controlOnly: true };
      const idleControl = yield* store.getThreadSnapshotWindow(child.id, control);
      assert.isEmpty(idleControl.projection.subagents);

      yield* update({ ...nested, updatedAt: later });
      const reopened = yield* store.getThreadSubagentOverview(addressed);
      assert.deepEqual([reopened.active.totalCount, reopened.terminal.totalCount], [1, 0]);
      const reopenedTree = yield* store.getThreadSubagentOverview({ threadId });
      assert.deepEqual([reopenedTree.active.totalCount, reopenedTree.terminal.totalCount], [2, 0]);
      assert.deepEqual(reopenedTree.active.items[0], reopened.active.items[0]);
      assert.equal(reopened.active.items[0]?.parentTaskId, delegationId);
      const liveControl = yield* store.getThreadSnapshotWindow(child.id, control);
      assert.deepEqual(
        liveControl.projection.subagents.map(({ id }) => id),
        [nested.id],
      );
    }).pipe(Effect.provide(storeLayer)),
);

it("ranks subagent turns by execution, queue, settlement, and hold", () => {
  const at = (n: number) => `2026-04-20T00:00:0${n}.000Z`;
  const turn = (
    id: string,
    status: SubagentTurnCandidate["status"],
    startedAt: string,
    completedAt: string | null = null,
    held = false,
  ): SubagentTurnCandidate => ({ id, status, startedAt, completedAt, held });
  const running = turn("running", "running", at(4));
  const waiting = turn("waiting", "waiting", at(5));
  const tied = turn("z-waiting", "waiting", at(5));
  const queuedEarly = turn("early", "pending", at(1));
  const queuedLate = turn("late", "pending", at(2));
  const oldSettlement = turn("old", "completed", at(3), at(4));
  const lateSettlement = turn("new", "idle", at(1), at(5));
  const tiedSettlement = turn("new-start", "failed", at(2), at(5));
  const held = turn("held", "pending", at(0), null, true);

  expect(currentSubagentTurn([running, tied, queuedEarly, held, waiting])).toEqual({
    turn: tied,
    phase: "active",
  });
  expect(currentSubagentTurn([lateSettlement, queuedLate, held, queuedEarly])).toEqual({
    turn: queuedEarly,
    phase: "active",
  });
  expect(currentSubagentTurn([held, lateSettlement, oldSettlement, tiedSettlement])).toEqual({
    turn: tiedSettlement,
    phase: "terminal",
  });
  expect(currentSubagentTurn([held])).toEqual({ turn: held, phase: "active" });
  expect(currentSubagentTurn([])).toBeUndefined();
});

it.effect.each(storageCases)(
  "$storage: selects one current turn and keeps the subagent's identity and update version",
  ({ storeLayer }) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const at = (seconds: number) => DateTime.add(now, { seconds });
      const events = fixtureEvents(now);
      const root = events.find((event) => event.type === "thread.created")!;
      const run = events.find((event) => event.type === "run.created")!;
      const childId = ThreadId.make("child:turns");
      const identityId = NodeId.make("task:identity");
      const runningId = NodeId.make("task:follow-up-running");
      const queuedId = NodeId.make("task:follow-up-queued");
      const original: OrchestrationV2Subagent = {
        id: identityId,
        threadId,
        runId,
        parentNodeId: nodeId,
        origin: "app_owned",
        createdBy: "agent",
        driver,
        providerInstanceId,
        providerThreadId: null,
        childThreadId: childId,
        nativeTaskRef: null,
        prompt: "Initial delegation",
        title: "Original name",
        model: null,
        status: "pending",
        result: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      };
      const writeTask = (payload: OrchestrationV2Subagent) =>
        store.apply({
          id: EventId.make(`${payload.id}:${payload.status}`),
          type: "subagent.updated",
          threadId,
          occurredAt: payload.updatedAt,
          payload,
        });
      const childRun = {
        ...run.payload,
        id: RunId.make("run:child-first"),
        threadId: childId,
        status: "queued" as const,
        queueHeld: true,
      };
      const queuedRun = {
        ...childRun,
        id: RunId.make("run:child-queued"),
        ordinal: 3,
        delegatedTaskId: queuedId,
        queueHeld: false,
      };
      yield* store.apply(root);
      yield* store.apply({
        ...root,
        id: EventId.make(childId),
        threadId: childId,
        payload: {
          ...root.payload,
          id: childId,
          lineage: {
            rootThreadId: threadId,
            parentThreadId: threadId,
            relationshipToParent: "subagent",
          },
          forkedFrom: { type: "node", nodeId: identityId },
        },
      });
      yield* store.apply({
        ...run,
        id: EventId.make(childRun.id),
        threadId: childId,
        payload: childRun,
      });
      yield* writeTask(original);
      const initial = yield* store.getThreadSubagentOverview({ threadId });
      assert.deepEqual([initial.active.totalCount, initial.terminal.totalCount], [1, 0]);
      assert.equal(initial.active.items[0]?.taskId, identityId);
      assert.equal(initial.active.items[0]?.status, "pending");

      yield* writeTask({
        ...original,
        status: "interrupted",
        completedAt: at(1),
        updatedAt: at(1),
      });
      const running = {
        ...original,
        id: runningId,
        runId: RunId.make("run:parent-follow-up"),
        title: "Name from follow-up",
        status: "running" as const,
        startedAt: at(2),
        updatedAt: at(2),
      };
      yield* writeTask(running);
      const active = yield* store.getThreadSubagentOverview({ threadId });
      assert.deepEqual([active.active.totalCount, active.terminal.totalCount], [1, 0]);
      assert.deepInclude(active.active.items[0]!, {
        id: identityId,
        taskId: runningId,
        runId: running.runId,
        delegatedAt: now,
        startedAt: at(2),
        title: original.title,
      });

      const queued = { ...original, id: queuedId, startedAt: at(3), updatedAt: at(3) };
      yield* store.apply({
        ...run,
        id: EventId.make(queuedRun.id),
        threadId: childId,
        payload: queuedRun,
      });
      yield* writeTask(queued);
      const addressed = yield* store.getThreadSubagentOverview({ threadId, taskId: queuedId });
      assert.deepEqual([addressed.active.totalCount, addressed.terminal.totalCount], [1, 0]);
      assert.deepEqual(addressed.active.items, [{ ...active.active.items[0]!, updatedAt: at(3) }]);

      yield* writeTask({ ...running, status: "interrupted", completedAt: at(4), updatedAt: at(4) });
      const beforeHold = yield* store.getThreadSubagentOverview({ threadId, taskId: runningId });
      assert.equal(beforeHold.active.items[0]?.taskId, queuedId);
      yield* store.apply({
        type: "run.updated",
        id: EventId.make("run:child-queued:held"),
        threadId: childId,
        occurredAt: at(5),
        payload: { ...queuedRun, queueHeld: true },
      });
      const held = yield* store.getThreadSubagentOverview({ threadId, taskId: queuedId });
      assert.deepEqual([held.active.totalCount, held.terminal.totalCount], [0, 1]);
      assert.deepInclude(held.terminal.items[0]!, {
        id: identityId,
        taskId: runningId,
        status: "interrupted",
        updatedAt: at(4),
      });

      yield* writeTask({ ...queued, status: "completed", completedAt: at(6), updatedAt: at(6) });
      const done = yield* store.getThreadSubagentOverview({ threadId, taskId: identityId });
      assert.deepEqual([done.active.totalCount, done.terminal.totalCount], [0, 1]);
      assert.deepInclude(done.terminal.items[0]!, {
        id: identityId,
        taskId: queuedId,
        completedAt: at(6),
        updatedAt: at(6),
      });
    }).pipe(Effect.provide(storeLayer)),
);

it.effect.each(storageCases)(
  "$storage: pages a delegation tree with direct parents across task, Run, and Thread links",
  ({ storeLayer }) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const events = fixtureEvents(now);
      const root = events.find((event) => event.type === "thread.created")!;
      const run = events.find((event) => event.type === "run.created")!;
      const appChild = ThreadId.make("app-child");
      const codexChild = ThreadId.make("codex-child");
      const codexGrandchild = ThreadId.make("codex-grandchild");
      const fork = ThreadId.make("fork");
      const reusedRun = RunId.make("run:reused");
      const child = (
        id: ThreadId,
        parentThreadId: ThreadId,
        spawn: string,
        relationshipToParent: "subagent" | "fork" = "subagent",
      ): OrchestrationV2DomainEvent => ({
        ...root,
        id: EventId.make(id),
        threadId: id,
        payload: {
          ...root.payload,
          id,
          lineage: { rootThreadId: threadId, parentThreadId, relationshipToParent },
          forkedFrom: { type: "node", nodeId: NodeId.make(spawn) },
        },
      });
      const task = (
        id: string,
        owner: ThreadId,
        fields: Partial<
          Extract<OrchestrationV2DomainEvent, { type: "subagent.updated" }>["payload"]
        > = {},
      ): OrchestrationV2DomainEvent => ({
        id: EventId.make(id),
        type: "subagent.updated",
        threadId: owner,
        occurredAt: now,
        payload: {
          id: NodeId.make(id),
          threadId: owner,
          runId: null,
          parentNodeId: nodeId,
          driver,
          origin: "provider_native",
          createdBy: "agent",
          providerInstanceId,
          providerThreadId: null,
          childThreadId: null,
          nativeTaskRef: null,
          prompt: "detail only",
          title: id,
          model: null,
          status: "running",
          result: null,
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          ...fields,
        },
      });
      yield* Effect.forEach(
        [
          root,
          child(appChild, threadId, "original"),
          child(codexChild, threadId, "codex"),
          child(codexGrandchild, codexChild, "codex-nested"),
          child(fork, threadId, "fork", "fork"),
          {
            ...run,
            id: EventId.make("reused-run"),
            threadId: appChild,
            payload: {
              ...run.payload,
              id: reusedRun,
              threadId: appChild,
              delegatedTaskId: NodeId.make("again"),
            },
          },
          task("original", threadId, {
            origin: "app_owned",
            childThreadId: appChild,
            status: "completed",
          }),
          task("again", threadId, {
            origin: "app_owned",
            childThreadId: appChild,
            status: "completed",
          }),
          task("app-nested", appChild, { origin: "app_owned", runId: reusedRun }),
          task("claude", appChild, {
            driver: ProviderDriverKind.make("claudeAgent"),
            runId: reusedRun,
            status: "completed",
          }),
          task("claude-nested", appChild, {
            driver: ProviderDriverKind.make("claudeAgent"),
            stoppable: true,
            parentNodeId: NodeId.make("claude"),
            runId: reusedRun,
          }),
          task("codex", threadId, {
            childThreadId: codexChild,
            modelSelection: {
              ...modelSelection,
              options: [{ id: "reasoningEffort", value: "xhigh" }],
            },
          }),
          task("codex-nested", codexChild, { childThreadId: codexGrandchild }),
          task("codex-deep", codexGrandchild, {
            startedAt: DateTime.subtract(now, { seconds: 1 }),
            updatedAt: DateTime.add(now, { seconds: 1 }),
          }),
          task("fork-task", fork),
          ...Array.from({ length: 10 }, (_, i) => {
            const identity = "z-done-" + i;
            const childId = ThreadId.make("done-child-" + i);
            return [
              child(childId, threadId, identity),
              task(identity, threadId, {
                childThreadId: childId,
                status: "completed",
                startedAt: DateTime.subtract(now, { seconds: 10 - i }),
              }),
              task("turn:" + identity, threadId, {
                childThreadId: childId,
                status: "completed",
                completedAt: now,
              }),
            ];
          }).flat(),
        ],
        (event) => store.apply(event),
        { discard: true },
      );
      const first = yield* store.getThreadSubagentOverview({ threadId });
      assert.deepEqual([first.active.totalCount, first.terminal.totalCount], [5, 12]);
      assert.deepEqual(
        first.active.items.map((task) => [
          task.id,
          task.parentTaskId,
          task.parentTaskChildThreadId,
        ]),
        [
          ["codex-deep", "codex-nested", codexGrandchild],
          ["codex-nested", "codex", codexChild],
          ["codex", null, null],
          ["claude-nested", "claude", null],
        ],
      );
      assert.deepEqual(
        first.active.items.filter((task) => task.stoppable).map((task) => task.id),
        ["claude-nested"],
      );
      // A task's options travel with it, so a reader can say what effort it was given.
      assert.deepEqual(first.active.items.find((task) => task.id === "codex")?.modelSelection, {
        ...modelSelection,
        options: [{ id: "reasoningEffort", value: "xhigh" }],
      });
      assert.equal(first.terminal.items.length, 10);
      assert.isTrue(first.terminal.items.every((task) => task.taskId === "turn:" + task.id));
      assert.isTrue(first.terminal.items.every((task) => task.id.startsWith("z-done-")));

      const [rootOverview, forkOverview, childCounts] = yield* store.getThreadSubagentOverviews({
        threadIds: [threadId, fork],
        countsOnlyThreadIds: [appChild],
      });
      assert.deepEqual(rootOverview, {
        threadId,
        overview: first,
        activeCount: 5,
        terminalCount: 12,
      });
      assert.deepEqual(
        forkOverview?.overview?.active.items.map(({ id }) => id),
        ["fork-task"],
      );
      assert.deepEqual(childCounts, {
        threadId: appChild,
        overview: null,
        activeCount: 2,
        terminalCount: 1,
      });
      assert.equal(
        (yield* Effect.exit(
          store.getThreadSubagentOverviews({
            threadIds: Array.from({ length: 101 }, (_, index) => ThreadId.make(`root:${index}`)),
          }),
        ))._tag,
        "Failure",
      );

      const next = yield* store.getThreadSubagentOverview({
        threadId,
        activeCursor: first.active.nextCursor!,
      });
      assert.deepEqual(next.terminal, first.terminal);
      assert.deepEqual(
        next.active.items.map((task) => [task.id, task.parentTaskId, task.parentTaskChildThreadId]),
        [[NodeId.make("app-nested"), NodeId.make("again"), appChild]],
      );
      const done = yield* store.getThreadSubagentOverview({
        threadId,
        terminalCursor: first.terminal.nextCursor!,
      });
      assert.deepEqual(done.active, first.active);
      assert.deepEqual(
        done.terminal.items.map((task) => task.id),
        ["original", "claude"],
      );
      assert.deepEqual([next.active.totalCount, done.terminal.totalCount], [5, 12]);
      const [expanded] = yield* store.getThreadSubagentOverviews({
        threadIds: [threadId],
        limits: { active: 5, terminal: 11 },
      });
      assert.deepEqual(expanded?.overview?.active.items, [
        ...first.active.items,
        ...next.active.items,
      ]);
      assert.isFalse(expanded?.overview?.active.hasMore);
      assert.isTrue(expanded?.overview?.terminal.hasMore);
      assert.equal(expanded?.overview?.terminal.totalCount, 12);
      const paged = [...first.terminal.items, ...done.terminal.items];
      assert.deepEqual(expanded?.overview?.terminal.items, paged.slice(0, 11));
      assert.equal(new Set(paged.map(({ id }) => id)).size, done.terminal.totalCount);

      const counts = yield* store.getThreadSubagentOverviews({
        threadIds: [],
        countsOnlyThreadIds: [threadId, appChild, ThreadId.make("missing")],
      });
      assert.deepEqual(counts, [
        { threadId, overview: null, activeCount: 5, terminalCount: 12 },
        childCounts!,
        { threadId: ThreadId.make("missing"), overview: null, activeCount: 0, terminalCount: 0 },
      ]);

      const board = (terminal: number) =>
        store.getThreadSubagentOverviews({
          threadIds: [threadId],
          activeOrder: "delegated",
          limits: { active: 2, terminal },
        });
      // Live work keeps its place in delegation order; ended work stays newest first.
      const [formation] = yield* board(2);
      const tree = formation!.overview!;
      assert.deepEqual(
        tree.active.items.map(({ id }) => id),
        ["codex-deep", "app-nested"],
      );
      assert.deepEqual(tree.terminal.items, paged.slice(0, 2));
      assert.include(tree.active, { totalCount: 5, hasMore: true, nextCursor: null });
      assert.include(tree.terminal, { totalCount: 12, hasMore: true });
      assert.isNotNull(tree.terminal.nextCursor);
      const [liveOnly] = yield* board(0);
      assert.deepEqual(liveOnly?.overview?.terminal, {
        items: [],
        totalCount: 12,
        hasMore: true,
        nextCursor: null,
      });

      const addressed = yield* store.getThreadSubagentOverview({
        threadId,
        taskId: NodeId.make("app-nested"),
      });
      assert.deepEqual(addressed.active.items, next.active.items);
      assert.deepEqual([addressed.active.totalCount, addressed.terminal.totalCount], [1, 0]);
      const outOfScope = yield* store.getThreadSubagentOverview({
        threadId,
        taskId: NodeId.make("fork-task"),
      });
      assert.equal(outOfScope.active.totalCount, 0);
      const subtree = yield* store.getThreadSubagentOverview({ threadId: appChild });
      assert.deepEqual(
        subtree.active.items.map((task) => [task.id, task.parentTaskId]),
        [
          ["claude-nested", "claude"],
          ["app-nested", null],
        ],
      );
      assert.equal(subtree.terminal.totalCount, 1);
      for (const query of [
        { threadId: appChild, activeCursor: first.active.nextCursor! },
        { threadId, taskId: NodeId.make("app-nested"), activeCursor: first.active.nextCursor! },
        { threadId, terminalCursor: first.active.nextCursor! },
      ]) {
        assert.equal((yield* Effect.exit(store.getThreadSubagentOverview(query)))._tag, "Failure");
      }
    }).pipe(Effect.provide(storeLayer)),
);

it.effect(
  "task overview admits indexed metadata pages from 10k tasks without decoding task bodies",
  () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      yield* store.apply(fixtureEvents(now)[0]!);
      const timestamp = DateTime.formatIso(now);
      // Scale is the explicit storage boundary here. Body fields are deliberately invalid for the full task decoder.
      yield* sql`WITH RECURSIVE task(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM task WHERE n < 10000)
      INSERT INTO orchestration_v2_projection_subagents
      (subagent_id,thread_id,run_id,parent_node_id,provider,driver,provider_instance_id,provider_thread_id,
       child_thread_id,origin,status,started_at,completed_at,updated_at,payload_json)
      SELECT printf('task:%05d',n), ${threadId}, NULL, ${nodeId}, 'codex', 'codex', 'codex', NULL, NULL,
        'provider_native', CASE WHEN n % 2 = 0 THEN 'completed' ELSE 'running' END,
        ${timestamp},NULL,${timestamp},json_object('title','Bounded task','model',NULL,'prompt',json_object('obsolete',1),'result',json_object('obsolete',1))
      FROM task`;
      const giant = "x".repeat(2 * 1024 * 1024);
      yield* sql`UPDATE orchestration_v2_projection_subagents SET payload_json = json_set(payload_json,
      '$.prompt',${giant},'$.result',${giant}) WHERE subagent_id = 'task:10000'`;
      assert.equal((yield* Effect.exit(store.getThreadProjection(threadId)))._tag, "Failure");
      const addressed = yield* store.getThreadSubagentOverview({
        threadId,
        taskId: NodeId.make("task:00002"),
      });
      assert.equal(addressed.active.items.length, 0);
      assert.deepEqual([addressed.active.totalCount, addressed.terminal.totalCount], [0, 1]);
      assert.deepEqual(
        addressed.terminal.items.map((task) => task.id),
        ["task:00002"],
      );
      assert.isBelow(JSON.stringify(addressed).length, 2048);
      const first = yield* store.getThreadSubagentOverview({ threadId });
      assert.equal(first.active.items.length, 4);
      assert.equal(first.terminal.items.length, 10);
      // Each section counts every task, not only the loaded page.
      assert.deepEqual([first.active.totalCount, first.terminal.totalCount], [5000, 5000]);
      assert.equal(first.terminal.items[0]?.id, "task:10000");
      assert.isBelow(JSON.stringify(first).length, 16 * 1024);
      const second = yield* store.getThreadSubagentOverview({
        threadId,
        activeCursor: first.active.nextCursor!,
        terminalCursor: first.terminal.nextCursor!,
      });
      assert.equal(
        new Set([...first.active.items, ...second.active.items].map((task) => task.id)).size,
        8,
      );
      assert.equal(
        new Set([...first.terminal.items, ...second.terminal.items].map((task) => task.id)).size,
        20,
      );
      assert.equal(
        (yield* Effect.exit(
          store.getThreadSubagentOverview({ threadId, activeCursor: first.terminal.nextCursor! }),
        ))._tag,
        "Failure",
      );
      const plan = yield* sql<{ detail: string }>`EXPLAIN QUERY PLAN SELECT subagent_id,updated_at
      FROM orchestration_v2_projection_subagents WHERE thread_id = ${threadId}
      AND CASE WHEN status IN ('pending', 'running', 'waiting') THEN 'active' ELSE 'terminal' END = 'active'
      ORDER BY updated_at DESC,subagent_id DESC LIMIT 5`;
      assert.isTrue(plan.some((row) => row.detail.includes("subagent_overview_idx")));
      assert.isFalse(plan.some((row) => row.detail.includes("TEMP B-TREE")));
      const addressedPlan = yield* sql<{
        detail: string;
      }>`EXPLAIN QUERY PLAN SELECT task.subagent_id
        FROM orchestration_v2_projection_subagents AS addressed
        CROSS JOIN orchestration_v2_projection_subagents AS task
        ON task.thread_id = addressed.thread_id
          AND (task.child_thread_id = addressed.child_thread_id
            OR (addressed.child_thread_id IS NULL AND task.subagent_id = addressed.subagent_id))
        WHERE addressed.subagent_id = 'task:00002'`;
      // One subagent's turns come from the child or primary-key indexes, never an owner scan.
      assert.isFalse(addressedPlan.some((row) => /\bSCAN task\b/u.test(row.detail)));
      assert.isTrue(addressedPlan.some((row) => /\bSEARCH task\b/u.test(row.detail)));
    }).pipe(
      Effect.provide(ProjectionStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))),
    ),
);

it.effect(
  "pages Project provider bindings by indexed metadata without decoding session or transcript bodies",
  () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      yield* Effect.forEach(fixtureEvents(now), (event) => store.apply(event), { discard: true });
      const projectId = ProjectId.make("project:control-reads");
      yield* sql`UPDATE orchestration_v2_projection_provider_sessions SET payload_json = '{"obsolete":"body"}'`;
      yield* sql`WITH RECURSIVE indices(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM indices WHERE n<9999)
    INSERT INTO orchestration_v2_projection_provider_session_bindings(provider_session_id,thread_id)
    SELECT printf('session:pressure:%05d',n), ${threadId} FROM indices`;
      const collected: string[] = [];
      let cursor: string | undefined;
      do {
        const page = yield* store.getProjectProviderSessionBindings(projectId, cursor);
        assert.isAtMost(page.items.length, 64);
        assert.isAtMost(Buffer.byteLength(JSON.stringify(page), "utf8"), 16_384);
        assert.deepEqual(yield* store.getProjectProviderSessionBindings(projectId, cursor), page);
        collected.push(...page.items.map((row) => row.providerSessionId));
        cursor = page.nextCursor ?? undefined;
      } while (cursor !== undefined);
      assert.equal(collected.length, 10_000);
      assert.equal(new Set(collected).size, collected.length);
      assert.deepEqual(
        (yield* store.getProjectProviderSessionBindings(ProjectId.make("foreign"))).items,
        [],
      );
      const first = yield* store.getProjectProviderSessionBindings(projectId);
      assert.equal(
        (yield* store
          .getProjectProviderSessionBindings(ProjectId.make("foreign"), first.nextCursor!)
          .pipe(Effect.result))._tag,
        "Failure",
      );
    }).pipe(
      Effect.provide(ProjectionStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))),
    ),
);

it.effect.each(storageCases)(
  "$storage: context telemetry survives an empty transcript window and newer unmeasured Runs",
  ({ storeLayer }) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const events = fixtureEvents(now);
      const run = events.find((event) => event.type === "run.created")!;
      const attempt = events.find((event) => event.type === "run-attempt.created")!;
      const turn = events.find((event) => event.type === "provider-turn.updated")!;
      const provider = events.find((event) => event.type === "provider-thread.updated")!;
      yield* Effect.forEach(events, (event) => store.apply(event), { discard: true });
      yield* store.apply({
        ...attempt,
        id: EventId.make("measured-attempt"),
        type: "run-attempt.updated",
        payload: {
          ...attempt.payload,
          nativeThreadId: "native-control-thread",
          status: "completed",
          completedAt: now,
        },
      });
      yield* store.apply({
        ...turn,
        id: EventId.make("measured-turn"),
        payload: {
          ...turn.payload,
          status: "completed",
          completedAt: now,
          tokenUsage: {
            usedTokens: 50_000,
            maxTokens: 200_000,
            updatedAt: DateTime.formatIso(now),
          },
        },
      });
      yield* store.apply({
        ...run,
        id: EventId.make("completed-run"),
        type: "run.updated",
        payload: { ...run.payload, status: "completed", completedAt: now },
      });
      yield* store.apply({
        ...run,
        id: EventId.make("newer-unmeasured-run"),
        payload: {
          ...run.payload,
          id: RunId.make("newer-unmeasured-run"),
          ordinal: 2,
          status: "queued",
          rootNodeId: null,
          activeAttemptId: null,
          startedAt: null,
        },
      });
      const read = yield* store.getThreadSnapshotWindow(threadId, {
        rowLimit: 0,
        controlOnly: true,
      });
      const snapshot = buildBoundedThreadStreamSnapshot({ ...read, compactTurnItems: true });
      const restored = latestNativeContextUsage(
        snapshot.projection,
        snapshot.projection.providerThreads[0]!,
      );
      assert.deepEqual(restored?.usage, { usedTokens: 50_000, maxTokens: 200_000 });
      assert.equal(restored?.providerTurnId, providerTurnId);
      assert.lengthOf(snapshot.projection.visibleTurnItems, 0);
      assert.lengthOf(snapshot.projection.messages, 0);
      assert.lengthOf(snapshot.projection.providerTurns, 1);
      // Reusing a provider row after /clear or native replacement cannot revive the old report.
      yield* store.apply({
        ...provider,
        id: EventId.make("replaced-native"),
        payload: {
          ...provider.payload,
          nativeThreadRef: { driver, nativeId: "replacement", strength: "strong" },
        },
      });
      const replacement = yield* store.getThreadSnapshotWindow(threadId, {
        rowLimit: 0,
        controlOnly: true,
      });
      assert.isUndefined(
        latestNativeContextUsage(
          replacement.projection,
          replacement.projection.providerThreads[0]!,
        ),
      );
    }).pipe(Effect.provide(storeLayer)),
);

it.effect.each(storageCases)(
  "$storage: delivered message outcomes follow steers and queue promotion without following newer Runs",
  ({ storeLayer }) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const events = fixtureEvents(now);
      yield* Effect.forEach(events, (event) => store.apply(event), { discard: true });
      const opening = events.find((event) => event.type === "message.updated")!;
      assert.ok(opening.type === "message.updated");
      const steeredId = MessageId.make("message:steer");
      yield* store.apply({
        ...opening,
        id: EventId.make("steer"),
        payload: { ...opening.payload, id: steeredId },
      });
      assert.equal((yield* store.getMessageTurnOutcome(threadId, steeredId))?.runId, runId);
      assert.isNull(yield* store.getRunOutcome({ threadId, messageId: steeredId }));
      const run = events.find((event) => event.type === "run.created")!;
      assert.ok(run.type === "run.created");
      const queuedId = MessageId.make("message:queued");
      const queuedRunId = RunId.make("run:queued");
      yield* store.apply({
        ...run,
        id: EventId.make("queued-run"),
        payload: {
          ...run.payload,
          id: queuedRunId,
          ordinal: 2,
          userMessageId: queuedId,
          status: "queued",
        },
      });
      yield* store.apply({
        ...opening,
        id: EventId.make("queued-message"),
        payload: { ...opening.payload, id: queuedId, runId: queuedRunId },
      });
      assert.equal((yield* store.getMessageTurnOutcome(threadId, queuedId))?.status, "queued");
      yield* store.apply({
        ...opening,
        id: EventId.make("promote-message"),
        payload: { ...opening.payload, id: queuedId },
      });
      assert.equal((yield* store.getMessageTurnOutcome(threadId, queuedId))?.runId, runId);
      yield* store.apply({
        ...run,
        type: "run.updated",
        id: EventId.make("finished-original"),
        payload: { ...run.payload, status: "completed", completedAt: now },
      });
      assert.equal((yield* store.getMessageTurnOutcome(threadId, steeredId))?.status, "completed");
      assert.isNull(yield* store.getMessageTurnOutcome(ThreadId.make("another-thread"), steeredId));
      assert.isNull(yield* store.getMessageTurnOutcome(threadId, MessageId.make("missing")));
    }).pipe(Effect.provide(storeLayer)),
);

it.effect.each(storageCases)(
  "$storage: messages carried by one Run share its persisted start",
  ({ storeLayer }) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const events = fixtureEvents(now);
      yield* Effect.forEach(events, (event) => store.apply(event), { discard: true });
      const original = events.find((event) => event.type === "message.updated");
      if (original?.type !== "message.updated") throw new Error("Missing message fixture");
      const siblingId = MessageId.make("message:carried-with-first");
      yield* store.apply({
        ...original,
        id: EventId.make("carried-message"),
        payload: { ...original.payload, id: siblingId },
      });
      assert.equal(
        (yield* store.getMessageTurnOutcome(threadId, messageId))?.startedAt,
        DateTime.formatIso(now),
      );
      assert.equal(
        (yield* store.getMessageTurnOutcome(threadId, siblingId))?.startedAt,
        DateTime.formatIso(now),
      );
      assert.equal((yield* store.getMessageTurnOutcome(threadId, siblingId))?.runId, runId);
    }).pipe(Effect.provide(storeLayer)),
);

it.effect.each(
  storageCases.flatMap((entry) => [
    { ...entry, responseKind: "commentary" as const },
    { ...entry, responseKind: undefined },
  ]),
)(
  "$storage: punctuation never disqualifies the first $responseKind opening statement",
  ({ storeLayer, responseKind }) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      yield* Effect.forEach(fixtureEvents(now), (event) => store.apply(event), { discard: true });
      yield* store.apply({
        id: EventId.make("readback:node"),
        type: "node.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: nodeId,
          threadId,
          runId,
          parentNodeId: null,
          rootNodeId: nodeId,
          kind: "assistant_message",
          status: "completed",
          countsForRun: false,
          providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: null,
          startedAt: now,
          completedAt: now,
        },
      });
      const opening = {
        id: TurnItemId.make("readback:opening"),
        threadId,
        runId,
        nodeId,
        providerThreadId,
        providerTurnId,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "completed" as const,
        title: null,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "assistant_message" as const,
        messageId: MessageId.make("readback:opening"),
        text: "Why did the build fail?",
        streaming: false,
        ...(responseKind === undefined ? {} : { responseKind }),
      };
      yield* store.apply({
        id: EventId.make("readback:first"),
        type: "turn-item.updated",
        threadId,
        occurredAt: now,
        payload: opening,
      });
      const read = store
        .getThreadRecords(threadId, ["runs"])
        .pipe(Effect.map((records) => records.runs[0]?.readback));
      if (responseKind === undefined) assert.equal(yield* read, undefined);
      else assert.equal((yield* read)?.itemId, opening.id);
      yield* store.apply({
        id: EventId.make("readback:second"),
        type: "turn-item.updated",
        threadId,
        occurredAt: now,
        payload: {
          ...opening,
          id: TurnItemId.make("readback:later"),
          messageId: MessageId.make("readback:later"),
          ordinal: 2,
          text: "I'll inspect it.",
        },
      });
      yield* store.apply({
        id: EventId.make("readback:action"),
        type: "turn-item.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: TurnItemId.make("readback:action"),
          threadId,
          runId,
          nodeId,
          providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 3,
          status: "running",
          title: null,
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          type: "command_execution",
          input: "pwd",
        },
      });
      assert.equal((yield* read)?.itemId, opening.id);
      assert.equal((yield* read)?.text, opening.text);
    }).pipe(Effect.provide(storeLayer)),
);
