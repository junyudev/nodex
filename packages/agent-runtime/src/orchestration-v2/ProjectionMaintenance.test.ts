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

import { readTranscriptChanges } from "../nodex/TranscriptResume.ts";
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

it.effect("keeps every event a command committed, so a late retry replays it exactly", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread:prune-command");
    const commandId = CommandId.make("command:prune-retry");
    yield* sink.write({ events: [threadCreated(makeThread(threadId, now), now)] });
    yield* sink.write({ commandId, events: [commandItem(threadId, now, 0)] });
    const committed = yield* sink.readByCommandId({ commandId }).pipe(Stream.runCollect);
    yield* sink.write({ events: [commandItem(threadId, now, 1)] });
    yield* sink.write({ events: [commandItem(threadId, now, 2)] });

    yield* maintenance.pruneEventStore();
    yield* TestClock.adjust("1 day");
    assert.equal((yield* maintenance.pruneEventStore()).deletedEventCount, 1);

    assert.deepEqual(
      Array.from(yield* sink.readByCommandId({ commandId }).pipe(Stream.runCollect)),
      Array.from(committed),
    );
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

    // A gap fails the stream, which otherwise stays open for live events.
    const reload = (afterSequence: number) =>
      sink.stream({ threadId, afterSequence }).pipe(Stream.runDrain, Effect.exit);
    assert.isTrue(Exit.isFailure(yield* reload(staleCursor)));
    // A stored cursor past the log's head belongs to another database, so it reloads too.
    assert.isTrue(Exit.isFailure(yield* reload(liveCursor + 1_000)));

    // A cursor at the boundary or later, or at an idle thread's own newest event, missed nothing.
    const event = commandItem(threadId, now, 3);
    const live = yield* sink
      .stream({ threadId, afterSequence: liveCursor })
      .pipe(Stream.runHead, Effect.forkChild({ startImmediately: true }));
    yield* sink.write({ events: [event] });
    assert.equal(Option.getOrThrow(yield* Fiber.join(live)).event.id, event.id);
    const idle = yield* sink
      .stream({ threadId: idleThreadId, afterSequence: idleCursor })
      .pipe(Stream.runDrain, Effect.forkChild({ startImmediately: true }));
    // The same check, started later, has found its gap by now.
    yield* reload(staleCursor);
    assert.isUndefined(idle.pollUnsafe());

    // A reader that captured its cursor moments ago is not checked: another thread's cursor
    // can sit below the boundary without having missed anything.
    const captured = yield* sink
      .stream({ threadId, afterSequence: staleCursor, capturedCursor: true })
      .pipe(Stream.take(1), Stream.runCollect);
    assert.lengthOf(Array.from(captured), 1);
  }).pipe(Effect.provide(Layer.fresh(layerTest))),
);

it.effect(
  "limits catch-up by the selected thread’s history before coalescing repeated output",
  () =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:behind");
      const other = ThreadId.make("thread:busy");
      const [first] = yield* sink.write({
        events: [
          threadCreated(makeThread(threadId, now), now),
          threadCreated(makeThread(other, now), now),
        ],
      });
      const changes = (count: number) =>
        Array.from({ length: count }, (_, i) => commandItem(threadId, now, i));
      const [second] = yield* sink.write({ events: changes(129) });
      const resume = (after: number) => readTranscriptChanges(sql, threadId, after);
      assert.isNull(yield* resume(first!.sequence));
      yield* sink.write({ events: [commandItem(other, now, 1)] });
      const small = yield* resume(second!.sequence);
      assert.equal(small?.kind, "items");
      if (small?.kind !== "items") return;
      assert.lengthOf(small.items, 1);
      assert.notProperty(small.items[0], "output");
      yield* sink.write({
        events: Array.from({ length: 5 }, (_, i) =>
          commandItem(threadId, now, 130 + i, "x".repeat(240000)),
        ),
      });
      assert.isNull(yield* resume(small.sequence));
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
    const reader = yield* SqlClient.SqlClient;
    const resume = (sequence: number) => readTranscriptChanges(reader, threadId, sequence);
    const caughtUp = yield* resume(created!.sequence);
    assert.equal(caughtUp?.kind, "items");
    if (caughtUp?.kind !== "items") return;
    assert.equal(caughtUp.sequence, advanced!.sequence);
    assert.lengthOf(caughtUp.items, 1);
    assert.deepInclude(caughtUp.items[0], { text: 'One 🧠 \nTwo "quoted"\nThree' });
    assert.deepEqual(yield* resume(advanced!.sequence), { kind: "current" });
    assert.isNull(yield* resume(0)); // Thread creation cannot be replayed as output.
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

    assert.isNull(yield* resume(created!.sequence));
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
