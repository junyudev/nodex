import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";

import { assert, it } from "@effect/vitest";
import {
  EventId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
} from "@nodex/runtime-contracts";
import { fileChangeDetail, fileChangeItemFields } from "@nodex/runtime-shared/fileChanges";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { vi } from "vite-plus/test";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { buildBoundedThreadStreamSnapshot } from "./ThreadStream.ts";
import { projectTurnItemForDetail } from "./WireProjection.ts";

const database = SqlitePersistence.layerMemory;
const stores = Layer.mergeAll(
  database,
  EventStore.layer.pipe(Layer.provideMerge(database)),
  ProjectionStore.layer.pipe(Layer.provideMerge(database)),
);
const layerTest = Layer.mergeAll(stores, EventSink.layer.pipe(Layer.provide(stores)));

const providerInstanceId = ProviderInstanceId.make("codex");

const makeThread = (threadId: ThreadId, now: DateTime.Utc): OrchestrationV2AppThread => ({
  id: threadId,
  projectId: ProjectId.make(`project:${threadId}`),
  title: "Command output",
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

it.effect("stores command output compressed and reads it back whole", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread:output");
    const output = `日本語 "quoted"\ttab\u0000nul\u001b[31m 😀 ${"line\n".repeat(2_000)}`;
    yield* sink.write({ events: [threadCreated(makeThread(threadId, now), now)] });
    yield* sink.write({ events: [commandItem(threadId, now, 0, output)] });

    const rows = yield* sql<{
      readonly embedded: string | null;
      readonly compressed: number;
      readonly output_bytes: number;
      readonly decompressed: string;
    }>`
      SELECT json_extract(payload_json, '$.output') AS embedded,
        length(output_zstd) AS compressed, output_bytes,
        zstd_text(output_zstd) AS decompressed
      FROM orchestration_v2_projection_turn_items WHERE thread_id = ${threadId}`;
    assert.isNull(rows[0]?.embedded);
    assert.equal(rows[0]?.output_bytes, Buffer.byteLength(output));
    assert.isBelow(rows[0]?.compressed ?? Infinity, Buffer.byteLength(output) / 4);
    assert.equal(rows[0]?.decompressed, output);

    const projection = yield* projections.getThreadProjection(threadId);
    const item = projection.turnItems[0];
    assert.equal(item?.type === "command_execution" ? item.output : null, output);
    const point = yield* projections.getTurnItem({
      threadId,
      itemId: TurnItemId.make(`turn-item:${threadId}:command`),
    });
    assert.equal(point?.type === "command_execution" ? point.output : null, output);
  }).pipe(Effect.provide(Layer.fresh(layerTest))),
);

it.effect("reopens a multi-file edit with counts and reads both diffs on demand", () =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.sync(() => mkdtempSync(join(tmpdir(), "nodex-file-changes-"))),
      (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
    );
    const database = SqlitePersistence.layerFromPathWithoutSearch(
      join(directory, "runtime.sqlite"),
    );
    const open = () => Layer.fresh(ProjectionStore.layer.pipe(Layer.provide(database)));
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread:changes");
    const itemId = TurnItemId.make("item:changes");
    const changes = [
      fileChangeDetail({
        operation: "modify",
        path: "src/app.ts",
        diff: "@@ -1 +1,2 @@\n-old\n+new\n+more\n",
      })!,
      fileChangeDetail({ operation: "add", path: "src/helper.ts", diff: "one\ntwo\n" })!,
    ];
    yield* Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      yield* store.apply(threadCreated(makeThread(threadId, now), now));
      yield* store.apply({
        id: EventId.make("event:changes"),
        type: "turn-item.updated",
        threadId,
        occurredAt: now,
        payload: {
          type: "file_change",
          id: itemId,
          threadId,
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "completed",
          title: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          ...fileChangeItemFields(changes)!,
        },
      });
    }).pipe(Effect.provide(open()));

    yield* Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const window = yield* store.getThreadSnapshotWindow(threadId, { rowLimit: 5 });
      const snapshot = buildBoundedThreadStreamSnapshot({ ...window, compactTurnItems: true });
      const row = snapshot.projection.visibleTurnItems[0]!;
      assert.ok(row.item.type === "file_change" && row.item.outputOmitted);
      assert.deepEqual(row.item.changes, [
        { operation: "modify", path: "src/app.ts", additions: 2, deletions: 1 },
        { operation: "add", path: "src/helper.ts", additions: 2, deletions: 0 },
      ]);
      const found = yield* store.getVisibleTurnItem({
        threadId,
        sourceThreadId: row.sourceThreadId,
        itemId: row.sourceItemId,
      });
      assert.ok(found);
      const detail = projectTurnItemForDetail(found);
      assert.ok(detail.type === "file_change");
      assert.deepEqual(detail.changes, changes);
    }).pipe(Effect.provide(open()));
  }).pipe(Effect.scoped),
);

it.effect("keeps stored output when a later snapshot of the item omits it", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread:output-kept");
    yield* sink.write({ events: [threadCreated(makeThread(threadId, now), now)] });
    yield* sink.write({ events: [commandItem(threadId, now, 0, "kept output")] });
    const later = commandItem(threadId, now, 1);
    if (later.type !== "turn-item.updated" || later.payload.type !== "command_execution")
      return assert.fail("expected a command item");
    const { output: _output, ...withoutOutput } = later.payload;
    yield* sink.write({ events: [{ ...later, payload: withoutOutput }] });

    const item = yield* projections.getTurnItem({
      threadId,
      itemId: TurnItemId.make(`turn-item:${threadId}:command`),
    });
    assert.equal(item?.type === "command_execution" ? item.output : null, "kept output");
  }).pipe(Effect.provide(Layer.fresh(layerTest))),
);

it.effect("bounds an oversized output in both the event and the projection", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread:output-bound");
    const output = `start ${"x".repeat(1024 * 1024)} final`;
    yield* sink.write({ events: [threadCreated(makeThread(threadId, now), now)] });
    const [stored] = yield* sink.write({ events: [commandItem(threadId, now, 0, output)] });
    const event = stored?.event;
    const eventOutput =
      event?.type === "turn-item.updated" && event.payload.type === "command_execution"
        ? (event.payload.output ?? "")
        : "";
    assert.isAtMost(Buffer.byteLength(eventOutput), 256 * 1024);
    assert.isTrue(eventOutput.endsWith(" final"));

    const rows = yield* sql<{ readonly output_bytes: number; readonly decompressed: string }>`
      SELECT output_bytes, zstd_text(output_zstd) AS decompressed
      FROM orchestration_v2_projection_turn_items WHERE thread_id = ${threadId}`;
    assert.equal(rows[0]?.decompressed, eventOutput);
    assert.equal(rows[0]?.output_bytes, Buffer.byteLength(eventOutput));
  }).pipe(Effect.provide(Layer.fresh(layerTest))),
);

const COMMAND_HISTORY = 300;

/**
 * Runs `writes` on a file store whose `threadCount` Threads each hold a few hundred command
 * items, and returns what they cost: WAL frames, and trips to the writer's thread. Each frame is a
 * 4 KiB page a commit writes, and a checkpoint writes it again. Each trip wakes two threads, which
 * a busy computer delays by milliseconds every time, while everyone else waits for the writer. No
 * search indexer writes to the store, so the WAL holds exactly what `writes` committed.
 */
const measureWrites = <E>(
  threadCount: number,
  writes: (input: {
    readonly threadIds: ReadonlyArray<ThreadId>;
    readonly update: (
      threadId: ThreadId,
      index: number,
      revision: number,
    ) => OrchestrationV2DomainEvent & { readonly type: "turn-item.updated" };
  }) => Effect.Effect<void, E, EventSink.EventSinkV2 | SqlClient.SqlClient>,
) =>
  Effect.gen(function* () {
    let trips = 0;
    const post = Worker.prototype.postMessage;
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        vi.spyOn(Worker.prototype, "postMessage").mockImplementation(function (
          this: Worker,
          message: { readonly statements?: unknown },
          ...rest
        ) {
          if (message.statements !== undefined) trips++;
          return post.call(this, message, ...rest);
        }),
      ),
      (spy) => Effect.sync(() => spy.mockRestore()),
    );
    const directory = yield* Effect.acquireRelease(
      Effect.sync(() => mkdtempSync(join(tmpdir(), "nodex-item-writes-"))),
      (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
    );
    const dbPath = join(directory, "runtime.sqlite");
    const database = SqlitePersistence.layerFromPathWithoutSearch(dbPath, {
      workerConnections: true,
    });
    const fileStores = Layer.mergeAll(
      database,
      EventStore.layer.pipe(Layer.provideMerge(database)),
      ProjectionStore.layer.pipe(Layer.provideMerge(database)),
    );
    return yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const item = (threadId: ThreadId, index: number, revision: number) => {
        const event = commandItem(threadId, now, index, "line\n".repeat(40));
        if (event.type !== "turn-item.updated" || event.payload.type !== "command_execution")
          throw new Error("expected a command item");
        return {
          ...event,
          id: EventId.make(`event:${threadId}:command:${index}:${revision}`),
          payload: {
            ...event.payload,
            id: TurnItemId.make(`turn-item:${threadId}:command:${index}`),
            ordinal: index,
            status: revision === 0 ? ("running" as const) : ("completed" as const),
            ...(revision === 0 ? {} : { output: `${"line\n".repeat(40)}done ${revision}` }),
          },
        } satisfies OrchestrationV2DomainEvent;
      };
      const threadIds = Array.from({ length: threadCount }, (_, index) =>
        ThreadId.make(`thread:write-cost:${index}`),
      );
      for (const threadId of threadIds) {
        yield* sink.write({ events: [threadCreated(makeThread(threadId, now), now)] });
        for (let start = 0; start < COMMAND_HISTORY; start += 50)
          yield* sink.write({
            events: Array.from({ length: 50 }, (_, offset) => item(threadId, start + offset, 0)),
          });
      }

      yield* sql`PRAGMA wal_autocheckpoint = 0`;
      yield* sql`PRAGMA wal_checkpoint(TRUNCATE)`;
      trips = 0;
      yield* writes({ threadIds, update: item });
      const spent = trips;
      const wal = statSync(`${dbPath}-wal`, { throwIfNoEntry: false })?.size ?? 32;
      return { trips: spent, frames: Math.max(0, Math.floor((wal - 32) / (4096 + 24))) };
    }).pipe(
      Effect.provide(
        Layer.fresh(Layer.mergeAll(fileStores, EventSink.layer.pipe(Layer.provide(fileStores)))),
      ),
    );
  }).pipe(Effect.scoped);

/** A different item of a Thread's history for each of its updates. */
const updatedItem = (update: number) => (update * 37) % COMMAND_HISTORY;

/**
 * WAL frames one command update costs, with its event, when it commits alone. Rewriting every
 * column with the event log's nine indexes cost 27.6 frames here; writing only the columns that
 * changed, with seven, costs 18.3. The gate fails when an update starts writing more pages;
 * lower it when work is removed.
 */
const MAX_WAL_FRAMES_PER_COMMAND_UPDATE = 19;
/** One read of everything the update depends on, then every write with its `COMMIT`. */
const MAX_TRIPS_PER_COMMIT = 2;

it.effect("writes only the pages a command update changes, in two trips", () =>
  Effect.gen(function* () {
    const UPDATES = 100;
    const { frames, trips } = yield* measureWrites(1, ({ threadIds: [threadId], update }) =>
      Effect.forEach(
        Array.from({ length: UPDATES }, (_, index) =>
          update(threadId!, updatedItem(index), index + 1),
        ),
        (event) => EventSink.EventSinkV2.use((sink) => sink.write({ events: [event] })),
        { discard: true },
      ),
    );
    assert.isAtMost(frames / UPDATES, MAX_WAL_FRAMES_PER_COMMAND_UPDATE);
    assert.isAtMost(trips / UPDATES, MAX_TRIPS_PER_COMMIT);
  }),
);

/**
 * WAL frames one command update costs when eight provider streams deliver theirs together. They
 * share commits, so an update stops paying alone for the log's and the projection's index pages,
 * the Thread rows and the projection cursor: committed one at a time, these updates cost 18.7
 * frames each; sharing commits, 2.7. The gate fails when streams stop sharing commits; lower it
 * when work is removed.
 */
const MAX_WAL_FRAMES_PER_SHARED_COMMAND_UPDATE = 4;
/**
 * A shared commit takes as many trips as a lone one, so these updates cost 0.04 each. Reading
 * anything per event or per stream, or waiting at a savepoint, multiplies that.
 */
const MAX_TRIPS_PER_SHARED_COMMAND_UPDATE = 0.1;

/** One stream per Thread, each delivering an update to a different item every time. */
const consumeUpdates = Effect.fnUntraced(function* (
  threadId: ThreadId,
  updates: ReadonlyArray<OrchestrationV2DomainEvent & { readonly type: "turn-item.updated" }>,
) {
  const sink = yield* EventSink.EventSinkV2;
  const events = new Map(updates.map((event) => [event.payload.id, event]));
  yield* sink.consumeProviderEvents(
    Stream.fromIterable(
      updates.map((event) => ({
        type: "turn_item.updated" as const,
        driver: ProviderDriverKind.make("codex"),
        turnItem: event.payload,
      })),
    ),
    (provided) => sink.write({ events: [events.get(provided.turnItem.id)!] }),
    Effect.succeed(false),
    () => Effect.succeed(true),
    { threadId, delegated: false },
  );
});

it.effect("shares commits across concurrent provider streams, however many events they hold", () =>
  Effect.gen(function* () {
    const STREAMS = 8;
    const UPDATES = 25;
    const { frames, trips } = yield* measureWrites(STREAMS, ({ threadIds, update }) =>
      Effect.forEach(
        threadIds,
        (threadId) =>
          consumeUpdates(
            threadId,
            Array.from({ length: UPDATES }, (_, index) =>
              update(threadId, updatedItem(index), index + 1),
            ),
          ),
        { concurrency: "unbounded", discard: true },
      ),
    );
    assert.isAtMost(frames / (STREAMS * UPDATES), MAX_WAL_FRAMES_PER_SHARED_COMMAND_UPDATE);
    assert.isAtMost(trips / (STREAMS * UPDATES), MAX_TRIPS_PER_SHARED_COMMAND_UPDATE);
  }),
);

it.effect("loses only the stream whose write fails in a shared commit", () =>
  Effect.gen(function* () {
    yield* measureWrites(3, ({ threadIds, update }) =>
      Effect.gen(function* () {
        const sink = yield* EventSink.EventSinkV2;
        const sql = yield* SqlClient.SqlClient;
        const head = yield* sink.latestSequence();
        const live = yield* Queue.unbounded<string>();
        yield* sink.stream({ afterSequence: head }).pipe(
          Stream.runForEach(({ event }) => Queue.offer(live, event.id)),
          Effect.forkScoped({ startImmediately: true }),
        );
        const probe = update(threadIds[0]!, COMMAND_HISTORY - 1, 1);
        const later = DateTime.add(probe.occurredAt, { minutes: 1 });
        yield* sink.write({ events: [probe] });
        assert.equal(yield* Queue.take(live), probe.id);

        const outcomes = yield* Effect.forEach(
          threadIds,
          (threadId, stream) =>
            consumeUpdates(
              threadId,
              Array.from({ length: 5 }, (_, index) => {
                const event = { ...update(threadId, index, 1), occurredAt: later };
                // The log refuses an event it already holds. Nothing waits for this write, so its
                // failure surfaces after the streams behind it have written too.
                return stream === 1 && index === 3
                  ? { ...event, id: EventId.make(`event:${threadId}:created`) }
                  : event;
              }),
            ).pipe(Effect.exit),
          { concurrency: "unbounded" },
        );
        assert.deepEqual(
          outcomes.map(Exit.isSuccess),
          threadIds.map((_, stream) => stream !== 1),
        );
        const recorded = yield* sql<{ readonly event_id: string; readonly thread_id: string }>`
          SELECT event_id, stream_id AS thread_id FROM orchestration_events
          WHERE sequence > ${head + 1} ORDER BY sequence
        `;
        const count = (threadId?: ThreadId) =>
          recorded.filter((event) => event.thread_id === threadId).length;
        assert.deepEqual([count(threadIds[0]), count(threadIds[2])], [5, 5]);
        assert.isBelow(count(threadIds[1]), 4);
        // Subscribers see exactly what was recorded, in the log's order.
        assert.deepEqual(
          yield* Queue.takeN(live, recorded.length),
          recorded.map((event) => event.event_id),
        );
        const completed = yield* sql<{ readonly thread_id: string; readonly items: number }>`
          SELECT thread_id, COUNT(*) AS items FROM orchestration_v2_projection_turn_items
          WHERE status = 'completed' GROUP BY thread_id ORDER BY thread_id
        `;
        const kept = count(threadIds[1]);
        assert.deepEqual(completed, [
          { thread_id: threadIds[0]!, items: 6 },
          ...(kept === 0 ? [] : [{ thread_id: threadIds[1]!, items: kept }]),
          { thread_id: threadIds[2]!, items: 5 },
        ]);
        assert.deepEqual(
          yield* sql`SELECT thread_id FROM orchestration_v2_projection_threads
            WHERE updated_at = ${DateTime.formatIso(later)} ORDER BY thread_id`,
          completed.map(({ thread_id }) => ({ thread_id })),
        );
      }).pipe(Effect.scoped),
    );
  }),
);
