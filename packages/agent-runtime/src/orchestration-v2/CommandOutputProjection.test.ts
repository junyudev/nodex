import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { assert, it } from "@effect/vitest";
import {
  EventId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
} from "@nodex/runtime-contracts";
import { fileChangeDetail, fileChangeItemFields } from "@nodex/runtime-shared/fileChanges";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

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

/**
 * WAL frames one command update costs, with its event, on a store that already holds a few hundred
 * items. Each frame is a 4 KiB page the commit writes, and a checkpoint writes it again. Rewriting
 * every column with the event log's nine indexes cost 27.6 frames here; writing only the columns
 * that changed, with seven, costs 18.3. The gate fails when an update starts writing more pages;
 * lower it when work is removed.
 */
const MAX_WAL_FRAMES_PER_COMMAND_UPDATE = 19;

it.effect("writes only the pages a command update changes", () =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.sync(() => mkdtempSync(join(tmpdir(), "nodex-item-writes-"))),
      (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
    );
    const dbPath = join(directory, "runtime.sqlite");
    const database = SqlitePersistence.layerFromPathWithoutSearch(dbPath);
    const fileStores = Layer.mergeAll(
      database,
      EventStore.layer.pipe(Layer.provideMerge(database)),
      ProjectionStore.layer.pipe(Layer.provideMerge(database)),
    );
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:write-cost");
      const item = (index: number, status: "running" | "completed", output: string) => {
        const event = commandItem(threadId, now, index, output);
        if (event.type !== "turn-item.updated" || event.payload.type !== "command_execution")
          throw new Error("expected a command item");
        return {
          ...event,
          id: EventId.make(`event:${threadId}:command:${index}:${status}`),
          payload: {
            ...event.payload,
            id: TurnItemId.make(`turn-item:${threadId}:command:${index}`),
            ordinal: index,
            status,
          },
        } satisfies OrchestrationV2DomainEvent;
      };
      yield* sink.write({ events: [threadCreated(makeThread(threadId, now), now)] });
      const ITEMS = 300;
      for (let start = 0; start < ITEMS; start += 50)
        yield* sink.write({
          events: Array.from({ length: 50 }, (_, offset) =>
            item(start + offset, "running", "line\n".repeat(40)),
          ),
        });

      yield* sql`PRAGMA wal_autocheckpoint = 0`;
      yield* sql`PRAGMA wal_checkpoint(TRUNCATE)`;
      const walFrames = () =>
        Math.max(
          0,
          Math.floor(
            ((statSync(`${dbPath}-wal`, { throwIfNoEntry: false })?.size ?? 32) - 32) / (4096 + 24),
          ),
        );
      const UPDATES = 100;
      for (let update = 0; update < UPDATES; update += 1)
        yield* sink.write({
          events: [
            item((update * 37) % ITEMS, "completed", `line\n`.repeat(40) + `done ${update}`),
          ],
        });
      const perUpdate = walFrames() / UPDATES;
      assert.isAtMost(perUpdate, MAX_WAL_FRAMES_PER_COMMAND_UPDATE);
    }).pipe(
      Effect.provide(
        Layer.fresh(Layer.mergeAll(fileStores, EventSink.layer.pipe(Layer.provide(fileStores)))),
      ),
    );
  }).pipe(Effect.scoped),
);
