import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@nodex/runtime-contracts";
import * as NodeSqliteClient from "@nodex/runtime-shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { makeObservedEventDelivery } from "../nodex/ObservedEvents.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionMaintenance from "./ProjectionMaintenance.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const database = SqlitePersistence.layerMemory;
const stores = Layer.mergeAll(
  database,
  EventStore.layer.pipe(Layer.provideMerge(database)),
  ProjectionStore.layer.pipe(Layer.provideMerge(database)),
);
const layerTest = Layer.mergeAll(
  stores,
  EventSink.layer.pipe(Layer.provide(stores)),
  ProjectionMaintenance.layer.pipe(Layer.provide(stores)),
);

const unmigratedDatabase = NodeSqliteClient.layer({ filename: ":memory:" });
const unmigratedProjections = Layer.mergeAll(EventStore.layer, ProjectionStore.layer).pipe(
  Layer.provideMerge(unmigratedDatabase),
);
const unmigratedStores = EventSink.layer.pipe(Layer.provideMerge(unmigratedProjections));

const providerInstanceId = ProviderInstanceId.make("codex");

const makeThread = (threadId: ThreadId, now: DateTime.Utc): OrchestrationV2AppThread => ({
  id: threadId,
  projectId: ProjectId.make(`project:${threadId}`),
  title: "Pruned history",
  providerInstanceId,
  modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
  forkedFrom: null,
  createdBy: "user",
  creationSource: "web",
  createdAt: now,
  updatedAt: now,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
});

const threadCreated = (thread: OrchestrationV2AppThread, now: DateTime.Utc) =>
  ({
    id: EventId.make(`event:${thread.id}:created`),
    type: "thread.created",
    threadId: thread.id,
    providerInstanceId,
    occurredAt: now,
    payload: thread,
  }) satisfies OrchestrationV2DomainEvent;

const commandItem = (
  threadId: ThreadId,
  now: DateTime.Utc,
  revision: number,
  output: string = `output ${revision}`,
): OrchestrationV2DomainEvent => {
  const payload: OrchestrationV2TurnItem = {
    id: TurnItemId.make(`turn-item:${threadId}:command`),
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 10,
    status: "completed",
    title: "command",
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    type: "command_execution",
    input: "run",
    output,
  };
  return {
    id: EventId.make(`event:${threadId}:command:${revision}`),
    type: "turn-item.updated",
    threadId,
    occurredAt: now,
    payload,
  };
};

const transcriptItem = (
  threadId: ThreadId,
  now: DateTime.Utc,
  index: number,
): OrchestrationV2DomainEvent => {
  const event = commandItem(threadId, now, index);
  return event.type === "turn-item.updated"
    ? {
        ...event,
        payload: {
          ...event.payload,
          id: TurnItemId.make(`turn-item:${threadId}:${index}`),
          ordinal: index + 1,
        },
      }
    : event;
};

const threadDeleted = (thread: OrchestrationV2AppThread, now: DateTime.Utc) =>
  ({
    id: EventId.make(`event:${thread.id}:deleted`),
    type: "thread.deleted",
    threadId: thread.id,
    providerInstanceId,
    occurredAt: now,
    payload: { ...thread, deletedAt: now },
  }) satisfies OrchestrationV2DomainEvent;

const threadRows = (table: string, threadId: ThreadId) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM ${sql(table)} WHERE thread_id = ${threadId}
    `,
  ).pipe(Effect.map((rows) => rows[0]?.count ?? 0));

const remainingEventIds = (threadId: ThreadId) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql<{ readonly event_id: string }>`
      SELECT event_id FROM orchestration_events WHERE stream_id = ${threadId} ORDER BY sequence
    `,
  ).pipe(Effect.map((rows) => rows.map((row) => row.event_id)));

const prunedThrough = Effect.flatMap(
  EventStore.EventStoreV2,
  (store) => store.prunedThroughSequence,
);

it.effect("prunes covered events once the retained day has passed", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const eventStore = yield* EventStore.EventStoreV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread:prune");
    yield* sink.write({ events: [threadCreated(makeThread(threadId, now), now)] });
    for (const revision of [0, 1, 2])
      yield* sink.write({ events: [commandItem(threadId, now, revision)] });

    // The first pass only marks the head; nothing is a day old yet.
    assert.equal((yield* maintenance.pruneEventStore()).deletedEventCount, 0);
    const markedThrough = yield* eventStore.latestSequence();
    assert.equal(yield* prunedThrough, 0);

    yield* sink.write({ events: [commandItem(threadId, now, 3)] });
    const highWater = yield* eventStore.latestSequence();
    const projection = yield* projections.getThreadProjection(threadId);

    yield* TestClock.adjust("23 hours");
    assert.equal((yield* maintenance.pruneEventStore()).deletedEventCount, 0);
    yield* TestClock.adjust("1 hour");
    assert.equal((yield* maintenance.pruneEventStore()).deletedEventCount, 3);

    assert.deepEqual(yield* remainingEventIds(threadId), [
      "event:thread:prune:created",
      "event:thread:prune:command:3",
    ]);
    assert.equal(yield* prunedThrough, markedThrough);
    assert.equal(yield* eventStore.latestSequence(), highWater);
    assert.equal(yield* eventStore.latestSequence({ threadId }), highWater);
    assert.deepEqual(yield* projections.getThreadProjection(threadId), projection);

    // The next stream version still follows the retained head.
    yield* sink.write({ events: [commandItem(threadId, now, 4)] });
    assert.isAbove(yield* eventStore.latestSequence(), highWater);
  }).pipe(Effect.provide(Layer.fresh(layerTest))),
);

it.effect("keeps a stream's newest event even when it is below the boundary", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const eventStore = yield* EventStore.EventStoreV2;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread:prune-idle");
    yield* sink.write({ events: [threadCreated(makeThread(threadId, now), now)] });
    yield* sink.write({ events: [commandItem(threadId, now, 0)] });
    const head = yield* eventStore.latestSequence({ threadId });
    yield* maintenance.pruneEventStore();
    yield* TestClock.adjust("1 day");
    yield* maintenance.pruneEventStore();
    assert.equal(yield* eventStore.latestSequence({ threadId }), head);
  }).pipe(Effect.provide(Layer.fresh(layerTest))),
);

it.effect("prunes what a command committed, and replays all of it or none", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread:prune-command");
    const commandId = CommandId.make("command:prune-retry");
    yield* sink.write({ events: [threadCreated(makeThread(threadId, now), now)] });
    // The command's last event stays as the stream's newest, so pruning keeps part of it.
    yield* sink.write({
      commandId,
      events: [commandItem(threadId, now, 0), commandItem(threadId, now, 1)],
    });
    const replay = sink.readByCommandId({ commandId }).pipe(
      Stream.runCollect,
      Effect.map((events) => Array.from(events, ({ event }) => event.id)),
    );
    const committed = [
      "event:thread:prune-command:command:0",
      "event:thread:prune-command:command:1",
    ];
    assert.deepEqual(yield* replay, committed);

    yield* maintenance.pruneEventStore();
    yield* TestClock.adjust("23 hours");
    yield* maintenance.pruneEventStore();
    assert.deepEqual(yield* replay, committed);
    yield* TestClock.adjust("1 hour");
    assert.equal((yield* maintenance.pruneEventStore()).deletedEventCount, 1);
    assert.deepEqual(yield* remainingEventIds(threadId), [
      "event:thread:prune-command:created",
      "event:thread:prune-command:command:1",
    ]);
    // A retry now answers from its receipt, never from part of what the command did.
    assert.deepEqual(yield* replay, []);
  }).pipe(Effect.provide(Layer.fresh(layerTest))),
);

it.effect("keeps events that readers other than replay still depend on", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sink = yield* EventSink.EventSinkV2;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread:prune-dependents");
    yield* sink.write({ events: [threadCreated(makeThread(threadId, now), now)] });
    const raw = (eventId: string, eventType: string, payload: string) => sql`
      INSERT INTO orchestration_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type,
        occurred_at, actor_kind, payload_json, metadata_json, application_event_version
      ) VALUES (
        ${eventId}, 'thread', ${threadId},
        (SELECT MAX(stream_version) + 1 FROM orchestration_events WHERE stream_id = ${threadId}),
        ${eventType}, '2026-11-01T00:00:00.000Z', 'server', ${payload}, '{}', 2
      )`;
    yield* raw("event:ownerless", "provider-thread.updated", '{"id":"p1","appThreadId":null}');
    yield* raw("event:owned", "provider-thread.updated", '{"id":"p2","appThreadId":"t"}');
    yield* raw("migration:v1:message:a", "message.updated", '{"id":"a"}');
    yield* sql`INSERT INTO orchestration_v2_legacy_imports ${sql.insert({
      thread_id: threadId,
      source_updated_at: "2026-11-01T00:00:00.000Z",
      shell_imported_at: "2026-11-01T00:00:00.000Z",
      transcript_imported_at: null,
    })}`;
    yield* sink.write({ events: [commandItem(threadId, now, 0)] });

    yield* maintenance.pruneEventStore();
    yield* TestClock.adjust("1 day");
    yield* maintenance.pruneEventStore();
    assert.deepEqual(yield* remainingEventIds(threadId), [
      "event:thread:prune-dependents:created",
      // Importing an execution store finds this provider thread's owner through its event.
      "event:ownerless",
      // An unfinished transcript import decides which messages are left from these.
      "migration:v1:message:a",
      "event:thread:prune-dependents:command:0",
    ]);

    yield* sql`UPDATE orchestration_v2_legacy_imports
      SET transcript_imported_at = '2026-11-01T00:00:00.000Z' WHERE thread_id = ${threadId}`;
    yield* TestClock.adjust("1 day");
    yield* maintenance.pruneEventStore();
    assert.notInclude(yield* remainingEventIds(threadId), "migration:v1:message:a");
  }).pipe(Effect.provide(Layer.fresh(layerTest))),
);

it.effect("resumes a pass that a stopped process left unfinished", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread:prune-resume");
    yield* sink.write({ events: [threadCreated(makeThread(threadId, now), now)] });
    // More than one page, so the interruption lands between deletes.
    for (let revision = 0; revision < 120; revision += 1)
      yield* sink.write({ events: [commandItem(threadId, now, revision)] });
    yield* maintenance.pruneEventStore();
    yield* TestClock.adjust("1 day");

    const interrupted = yield* Effect.exit(maintenance.pruneEventStore(Effect.interrupt));
    assert.isTrue(Exit.isFailure(interrupted));
    const partial = yield* remainingEventIds(threadId);
    assert.isAbove(partial.length, 2);

    yield* maintenance.pruneEventStore();
    assert.deepEqual(yield* remainingEventIds(threadId), [
      "event:thread:prune-resume:created",
      "event:thread:prune-resume:command:119",
    ]);
  }).pipe(Effect.provide(Layer.fresh(layerTest))),
);

it.effect("purges a deleted chat down to its tombstone, unless a live chat still shows it", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sink = yield* EventSink.EventSinkV2;
    const eventStore = yield* EventStore.EventStoreV2;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const now = yield* DateTime.now;
    const deleted = makeThread(ThreadId.make("thread:purge-deleted"), now);
    const source = makeThread(ThreadId.make("thread:purge-source"), now);
    const cleaning = makeThread(ThreadId.make("thread:purge-cleaning"), now);
    const live = makeThread(ThreadId.make("thread:purge-live"), now);
    const fork: OrchestrationV2AppThread = {
      ...makeThread(ThreadId.make("thread:purge-fork"), now),
      forkedFrom: { type: "run", threadId: source.id, runId: RunId.make("run:purge-source") },
    };
    for (const thread of [deleted, source, cleaning, live]) {
      yield* sink.write({ events: [threadCreated(thread, now)] });
      for (const index of [0, 1, 2])
        yield* sink.write({ events: [transcriptItem(thread.id, now, index)] });
      yield* sql`INSERT INTO mcp_app_model_context (thread_id, item_id, server, tool, text, updated_at)
        VALUES (${thread.id}, 'item', 'server', 'tool', 'context', '2026-11-01T00:00:00.000Z')`;
    }
    yield* sink.write({ events: [threadCreated(fork, now)] });
    for (const thread of [deleted, source, cleaning])
      yield* sink.write({ events: [threadDeleted(thread, now)] });
    // A late item leaves conversation content at the head of the deleted stream.
    yield* sink.write({ events: [transcriptItem(deleted.id, now, 3)] });
    const head = yield* eventStore.latestSequence({ threadId: deleted.id });
    yield* sql`INSERT INTO orchestration_v2_effect_outbox (
        effect_id, command_id, thread_id, effect_type, payload_json, status,
        available_at, created_at, updated_at
      ) VALUES ('effect:cleanup', 'command:delete', ${cleaning.id}, 'terminal.cleanup',
        '{"type":"terminal.cleanup"}', 'pending', '2026-11-01T00:00:00.000Z',
        '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')`;

    assert.isAbove((yield* maintenance.purgeDeletedThreads()).purgedRowCount, 0);
    const events = yield* sql<{
      readonly event_id: string;
      readonly event_type: string;
      readonly title: string;
    }>`
      SELECT event_id, event_type, json_extract(payload_json, '$.title') AS title
      FROM orchestration_events WHERE stream_id = ${deleted.id} ORDER BY sequence
    `;
    assert.deepEqual(
      events.map((event) => [event.event_id, event.event_type, event.title]),
      [
        ["event:thread:purge-deleted:created", "thread.created", "Deleted chat"],
        ["event:thread:purge-deleted:deleted", "thread.deleted", "Deleted chat"],
        // The newest event keeps the stream's position as the chat's deletion.
        ["event:thread:purge-deleted:command:3", "thread.deleted", "Deleted chat"],
      ],
    );
    assert.equal(yield* eventStore.latestSequence({ threadId: deleted.id }), head);
    const replayed = Array.from(
      yield* eventStore.read({ threadId: deleted.id }).pipe(Stream.runCollect),
    ).at(-1)?.event;
    assert.equal(replayed?.type, "thread.deleted");
    assert.isNotNull(replayed?.type === "thread.deleted" ? replayed.payload.deletedAt : null);
    for (const table of [
      "orchestration_v2_projection_turn_items",
      "orchestration_v2_turn_item_positions",
      "mcp_app_model_context",
    ])
      assert.equal(yield* threadRows(table, deleted.id), 0, table);
    const titles = yield* sql<{ readonly thread_id: string; readonly title: string }>`
      SELECT thread_id, title FROM orchestration_v2_projection_threads ORDER BY thread_id
    `;
    assert.deepEqual(Object.fromEntries(titles.map((row) => [row.thread_id, row.title])), {
      [cleaning.id]: "Pruned history",
      [deleted.id]: "Deleted chat",
      [fork.id]: "Pruned history",
      [live.id]: "Pruned history",
      [source.id]: "Pruned history",
    });
    // A live fork still shows its deleted source, and pending cleanup still reads its chat.
    for (const thread of [source, cleaning, live])
      assert.equal(yield* threadRows("orchestration_v2_projection_turn_items", thread.id), 3);
    assert.equal((yield* maintenance.purgeDeletedThreads()).purgedRowCount, 0);

    yield* sink.write({ events: [threadDeleted(fork, now)] });
    yield* sql`UPDATE orchestration_v2_effect_outbox SET status = 'succeeded'`;
    yield* maintenance.purgeDeletedThreads();
    for (const thread of [source, cleaning])
      assert.equal(yield* threadRows("orchestration_v2_projection_turn_items", thread.id), 0);
    assert.equal(yield* threadRows("orchestration_v2_projection_turn_items", live.id), 3);
  }).pipe(Effect.provide(Layer.fresh(layerTest))),
);

it.effect("purges a deleted chat in short batches that rest between them and resume", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const now = yield* DateTime.now;
    const thread = makeThread(ThreadId.make("thread:purge-batches"), now);
    yield* sink.write({ events: [threadCreated(thread, now)] });
    for (let index = 0; index < 120; index += 1)
      yield* sink.write({ events: [transcriptItem(thread.id, now, index)] });
    yield* sink.write({ events: [threadDeleted(thread, now)] });

    let rests = 0;
    yield* maintenance.purgeDeletedThreads(Effect.sync(() => (rests += 1)));
    // 120 events and 240 item and position rows, at most 50 per statement.
    assert.isAtLeast(rests, Math.ceil(120 / 50) + 2 * Math.ceil(120 / 50));
    assert.deepEqual(yield* remainingEventIds(thread.id), [
      "event:thread:purge-batches:created",
      "event:thread:purge-batches:deleted",
    ]);

    const interrupted = makeThread(ThreadId.make("thread:purge-interrupted"), now);
    yield* sink.write({ events: [threadCreated(interrupted, now)] });
    for (let index = 0; index < 120; index += 1)
      yield* sink.write({ events: [transcriptItem(interrupted.id, now, index)] });
    yield* sink.write({ events: [threadDeleted(interrupted, now)] });
    const stopped = yield* Effect.exit(maintenance.purgeDeletedThreads(Effect.interrupt));
    assert.isTrue(Exit.isFailure(stopped));
    // The first batch committed alone; a stopped process leaves the rest for the next pass.
    assert.lengthOf(yield* remainingEventIds(interrupted.id), 122 - 50);
    assert.equal(yield* threadRows("orchestration_v2_projection_turn_items", interrupted.id), 120);
    yield* maintenance.purgeDeletedThreads();
    assert.lengthOf(yield* remainingEventIds(interrupted.id), 2);
    assert.equal(yield* threadRows("orchestration_v2_projection_turn_items", interrupted.id), 0);
  }).pipe(Effect.provide(Layer.fresh(layerTest))),
);

it.effect("makes a client whose cursor predates pruning reload instead of skipping events", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const eventStore = yield* EventStore.EventStoreV2;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread:prune-cursor");
    const idleThreadId = ThreadId.make("thread:prune-idle-cursor");
    yield* sink.write({ events: [threadCreated(makeThread(idleThreadId, now), now)] });
    const idleCursor = yield* eventStore.latestSequence({ threadId: idleThreadId });
    yield* sink.write({ events: [threadCreated(makeThread(threadId, now), now)] });
    yield* sink.write({ events: [commandItem(threadId, now, 0)] });
    const staleCursor = yield* eventStore.latestSequence();
    yield* sink.write({ events: [commandItem(threadId, now, 1)] });
    yield* maintenance.pruneEventStore();
    yield* sink.write({ events: [commandItem(threadId, now, 2)] });
    const liveCursor = yield* eventStore.latestSequence();
    yield* TestClock.adjust("1 day");
    yield* maintenance.pruneEventStore();

    // Replay finishes and the stream stays open on live events, or it fails on the gap.
    const replay = (afterSequence: number, id: ThreadId = threadId) =>
      Effect.gen(function* () {
        const fiber = yield* sink.stream({ threadId: id, afterSequence }).pipe(
          Stream.runDrain,
          // oxlint-disable-next-line nodex/no-explicit-test-timeout -- TestClock bounds the replay and proves the live stream stays open.
          Effect.timeoutOption("1 second"),
          Effect.forkChild,
        );
        yield* TestClock.adjust("1 second");
        return yield* Fiber.join(fiber).pipe(Effect.exit);
      });
    assert.isTrue(Exit.isFailure(yield* replay(staleCursor)));

    // A cursor at the boundary or later, or at an idle thread's own newest event, missed nothing.
    assert.deepEqual(yield* replay(liveCursor), Exit.succeed(Option.none()));
    assert.deepEqual(yield* replay(idleCursor, idleThreadId), Exit.succeed(Option.none()));

    // A reader that captured its cursor moments ago is not checked: another thread's cursor
    // can sit below the boundary without having missed anything.
    const captured = yield* sink
      .stream({ threadId, afterSequence: staleCursor, capturedCursor: true })
      .pipe(Stream.take(1), Stream.runCollect);
    assert.lengthOf(Array.from(captured), 1);
  }).pipe(Effect.provide(Layer.fresh(layerTest))),
);

it.effect("replays a live child's text, repairs a cold observer, and fences a pruned base", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const now = yield* DateTime.now;
    const parentId = ThreadId.make("thread:live-text");
    const threadId = ThreadId.make("thread:live-text:child");
    const itemId = TurnItemId.make("item:live-text");
    const child = {
      ...makeThread(threadId, now),
      lineage: {
        rootThreadId: parentId,
        parentThreadId: parentId,
        relationshipToParent: "subagent" as const,
      },
    };
    const [_, created] = yield* sink.write({
      events: [threadCreated(makeThread(parentId, now), now), threadCreated(child, now)],
    });
    const item = {
      id: itemId,
      threadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 10,
      status: "running",
      title: null,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
      type: "reasoning",
      text: "One 🧠",
      streaming: true,
    } as const;
    const full = (id: string, payload: OrchestrationV2TurnItem) =>
      ({
        id: EventId.make(id),
        threadId,
        occurredAt: now,
        type: "turn-item.updated",
        payload,
      }) satisfies OrchestrationV2DomainEvent;
    const append = (id: string, revision: number, offset: number, text: string) =>
      ({
        id: EventId.make(id),
        threadId,
        occurredAt: now,
        type: "turn-item.text-appended",
        payload: { itemId, revision, offset, text, updatedAt: now },
      }) satisfies OrchestrationV2DomainEvent;
    const [base] = yield* sink.write({ events: [full("text-base", item)] });
    const left = makeObservedEventDelivery("left", "transcript", projections.getTurnItemAtSequence);
    const right = makeObservedEventDelivery(
      "right",
      "transcript",
      projections.getTurnItemAtSequence,
    );
    yield* left(base!);
    yield* right(base!);
    const [delta] = yield* sink.write({
      events: [append("text-append", 1, item.text.length, ' \nTwo "quoted"')],
    });
    for (const observe of [left, right]) {
      const sent = yield* observe(delta!);
      assert.equal(sent?.type, "event.item-patch");
      if (sent?.type !== "event.item-patch") return;
      assert.deepEqual(sent.patch.append, {
        field: "text",
        offset: 6,
        text: ' \nTwo "quoted"',
      });
    }
    const active = yield* projections.getTurnItemAtSequence(threadId, itemId);
    assert.deepInclude(active, { sequence: delta!.sequence });
    assert.deepInclude(active?.item, { text: 'One 🧠 \nTwo "quoted"', streaming: true });
    assert.isNull(yield* projections.getTurnItem({ threadId: parentId, itemId }));
    const page = yield* projections.getTimelinePage(threadId, { limit: 1, view: "activity" });
    assert.deepInclude(page.items[0]?.item, { text: 'One 🧠 \nTwo "quoted"' });

    const [advanced] = yield* sink.write({
      events: [append("text-advanced", 2, 'One 🧠 \nTwo "quoted"'.length, "\nThree")],
    });
    const cold = makeObservedEventDelivery("cold", "transcript", projections.getTurnItemAtSequence);
    const repaired = yield* cold(delta!);
    assert.equal(repaired?.type, "event");
    if (repaired?.type !== "event") return;
    assert.deepInclude(repaired.event.event.payload, { text: 'One 🧠 \nTwo "quoted"\nThree' });
    assert.isNull(yield* cold(advanced!));

    yield* maintenance.pruneEventStore();
    yield* sink.write({ events: [full("text-rewrite", { ...item, text: "Rewritten" })] });
    yield* TestClock.adjust("1 day");
    yield* maintenance.pruneEventStore();
    assert.isTrue(
      Exit.isFailure(
        yield* sink
          .stream({ threadId, afterSequence: created!.sequence })
          .pipe(Stream.take(1), Stream.runCollect, Effect.exit),
      ),
    );
    assert.deepInclude(yield* projections.getTurnItem({ threadId, itemId }), { text: "Rewritten" });

    // Replacing the base invalidates outstanding deltas even if their offsets could match.
    const invalid = yield* sink
      .write({ events: [append("text-stale", 3, 9, "ignored")] })
      .pipe(Effect.exit);
    assert.isTrue(Exit.isFailure(invalid));
    yield* sink.write({ events: [full("text-truncate", { ...item, text: "Re" })] });
    const head = yield* projections.getTurnItemTextHead(threadId, itemId);
    assert.equal(head?.offset, 2);
    yield* sink.write({ events: [append("text-new-suffix", head!.revision + 1, 2, "ply")] });
    yield* sink.write({
      events: [
        full("text-promote", {
          ...item,
          type: "assistant_message",
          messageId: MessageId.make("message:live-text"),
          status: "completed",
          streaming: false,
          completedAt: now,
          text: "Reply",
        }),
      ],
    });
    assert.isNull(yield* projections.getTurnItemTextHead(threadId, itemId));
    assert.deepInclude(yield* projections.getTurnItem({ threadId, itemId }), {
      type: "assistant_message",
      text: "Reply",
      streaming: false,
    });
    const sql = yield* SqlClient.SqlClient;
    const chunks = yield* sql`SELECT revision FROM orchestration_v2_projection_turn_item_text_chunks
      WHERE thread_id = ${threadId}`;
    assert.isEmpty(chunks);
  }).pipe(Effect.provide(Layer.fresh(layerTest))),
);

it.live("reopens the last committed streamed item after the writer is killed", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "runtime-stream-crash-" });
    const dbPath = join(directory, "runtime.sqlite");
    const sequence = yield* Effect.promise(async () => {
      const fixture = fileURLToPath(
        new URL("./testkit/StreamingTextCrashFixture.ts", import.meta.url),
      );
      const child = spawn(process.execPath, ["--import", "tsx", fixture, dbPath], {
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      });
      const exited = once(child, "exit");
      try {
        const result = await Promise.race([
          once(child, "message").then(([message]) => message as { sequence: number }),
          exited.then(([code, signal]) => {
            throw new Error(`Stream writer exited before commit (${code}, ${signal}).`);
          }),
        ]);
        child.kill("SIGKILL");
        const [, signal] = await exited;
        assert.equal(signal, "SIGKILL");
        return result.sequence;
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }
    });
    const database = SqlitePersistence.layerFromPath(dbPath);
    const store = ProjectionStore.layer.pipe(Layer.provide(database));
    const restored = yield* Effect.flatMap(ProjectionStore.ProjectionStoreV2, (projection) =>
      projection.getTurnItemAtSequence(
        ThreadId.make("thread:stream-crash"),
        TurnItemId.make("item:stream-crash"),
      ),
    ).pipe(Effect.provide(store));
    assert.equal(restored?.sequence, sequence);
    assert.deepInclude(restored?.item, {
      text: "Before crash 🧠\nLast committed paragraph.\n",
      streaming: true,
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("uses the pre-upgrade text as the base for a later append", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    yield* runMigrations({ toMigrationInclusive: 104 });
    const now = yield* DateTime.now;
    const time = DateTime.formatIso(now);
    const itemId = TurnItemId.make("item:upgrade-base");
    const threadId = ThreadId.make("thread:upgrade-base");
    const text = 'Before upgrade 🧠\n"And quoted."';
    const prior = JSON.stringify({
      id: itemId,
      threadId,
      type: "reasoning",
      text,
      streaming: true,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "running",
      title: null,
      startedAt: time,
      completedAt: null,
      updatedAt: time,
    });
    yield* sql`INSERT INTO orchestration_v2_projection_turn_items
      (turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json)
      VALUES (${itemId}, ${threadId}, 1, 'reasoning', 'running', ${time}, ${prior})`;
    yield* runMigrations();
    assert.deepEqual(yield* projections.getTurnItemTextHead(threadId, itemId), {
      offset: text.length,
      revision: 0,
    });
    const suffix = "\nAfter upgrade.";
    yield* sink.write({
      events: [
        {
          id: EventId.make("upgraded-append"),
          type: "turn-item.text-appended",
          threadId,
          occurredAt: now,
          payload: { itemId, revision: 1, offset: text.length, text: suffix, updatedAt: now },
        },
      ],
    });
    assert.deepInclude(yield* projections.getTurnItem({ threadId, itemId }), {
      text: text + suffix,
    });
  }).pipe(Effect.provide(Layer.fresh(unmigratedStores))),
);
