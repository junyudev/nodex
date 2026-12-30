import type * as NodeWorkerThreads from "node:worker_threads";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import { vi } from "vite-plus/test";
import * as SqliteClient from "../../vendor/shared/src/nodeSqliteClient.ts";
const { startedWorkers, underWay, ANNOUNCING } = vi.hoisted(() => ({
  startedWorkers: [] as Array<NodeWorkerThreads.Worker>,
  /** Turns 1 once a statement calls `announce()`, so SQLite is executing it by then. */
  underWay: new Int32Array(new SharedArrayBuffer(4)),
  ANNOUNCING: `
const sqlite = require("node:sqlite");
sqlite.DatabaseSync = class extends sqlite.DatabaseSync {
  constructor(...args) {
    super(...args);
    const { underWay } = require("node:worker_threads").workerData;
    this.function("announce", () => {
      Atomics.store(underWay, 0, 1);
      Atomics.notify(underWay, 0);
      return 1;
    });
  }
};`,
}));
vi.mock("node:worker_threads", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeWorkerThreads>();
  class RecordedWorker extends actual.Worker {
    constructor(source: string, options: NodeWorkerThreads.WorkerOptions) {
      super(`${ANNOUNCING}\n${source}`, {
        ...options,
        workerData: { ...options.workerData, underWay },
      });
      // These tests follow the connections; the checkpoint worker opens beside the writer.
      if (options.name !== "sqlite-checkpoint") startedWorkers.push(this);
    }
  }
  return { ...actual, Worker: RecordedWorker };
});
const withReaderClient = <A, E>(
  use: (sql: SqlClient.SqlClient) => Effect.Effect<A, E, SqlClient.SqlClient>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-sqlite-reader-" });
    const filename = path.join(directory, "state.sqlite");
    return yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA journal_mode = WAL`;
      yield* sql`CREATE TABLE entries(name TEXT NOT NULL)`;
      yield* sql`INSERT INTO entries VALUES ('first')`;
      return yield* use(sql);
    }).pipe(Effect.provide(SqliteClient.layer({ filename, workerConnections: true })));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const countEntries = (sql: SqlClient.SqlClient) =>
  Effect.map(
    sql<{ count: number }>`SELECT COUNT(*) AS count FROM entries`,
    (rows) => rows[0]?.count,
  );

it.effect("lets the writer commit while a read-only transaction is open", () =>
  withReaderClient((sql) =>
    Effect.gen(function* () {
      const snapshotTaken = yield* Deferred.make<void>();
      const writer = yield* Effect.forkChild(
        Deferred.await(snapshotTaken).pipe(
          Effect.andThen(sql`INSERT INTO entries VALUES ('second')`),
        ),
      );
      const counts = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const before = yield* countEntries(sql);
            yield* Deferred.succeed(snapshotTaken, undefined);
            // Holding the writer lock here would deadlock this join.
            yield* Fiber.join(writer);
            const after = yield* countEntries(sql);
            return { before, after };
          }),
        )
        .pipe(SqliteClient.readOnly);

      assert.deepEqual(counts, { before: 1, after: 1 });
      assert.equal(yield* countEntries(sql).pipe(SqliteClient.readOnly), 2);
    }),
  ),
);

it.effect("rejects a write in a read-only transaction", () =>
  withReaderClient((sql) =>
    Effect.gen(function* () {
      const error = yield* sql
        .withTransaction(sql`INSERT INTO entries VALUES ('blocked')`)
        .pipe(SqliteClient.readOnly, Effect.flip);

      assert.equal(error._tag, "SqlError");
      assert.include(String(error.reason.cause), "readonly database");
      assert.equal(yield* countEntries(sql), 1);
    }),
  ),
);

it.effect("keeps the reader read-only even if a statement turns query_only off", () =>
  withReaderClient((sql) =>
    Effect.gen(function* () {
      const error = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`PRAGMA query_only = OFF`;
            yield* sql`INSERT INTO entries VALUES ('blocked')`;
          }),
        )
        .pipe(SqliteClient.readOnly, Effect.flip);

      assert.equal(error._tag, "SqlError");
      assert.include(String(error.reason.cause), "readonly database");
      assert.equal(yield* countEntries(sql), 1);
    }),
  ),
);

it.effect("keeps read-only work inside a write transaction on the writer", () =>
  withReaderClient((sql) =>
    sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`INSERT INTO entries VALUES ('uncommitted')`;
        const count = yield* sql.withTransaction(countEntries(sql)).pipe(SqliteClient.readOnly);
        assert.equal(count, 2);
      }),
    ),
  ),
);

it.effect("fails a read-only transaction whose reader stops, then starts a new reader", () =>
  withReaderClient((sql) =>
    Effect.gen(function* () {
      const startedBefore = startedWorkers.length;
      const error = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* countEntries(sql);
            yield* Effect.promise(() => startedWorkers.at(-1)!.terminate());
            return yield* countEntries(sql);
          }),
        )
        .pipe(SqliteClient.readOnly, Effect.flip);

      assert.equal(error._tag, "SqlError");
      assert.include(String(error.reason.cause), "Database reader exited");
      assert.equal(yield* countEntries(sql).pipe(SqliteClient.readOnly), 1);
      assert.equal(startedWorkers.length, startedBefore + 2);
    }),
  ),
);

const withFileClient = <A, E>(
  setup: (
    sql: SqlClient.SqlClient,
    filename: string,
  ) => Effect.Effect<A, E, SqlClient.SqlClient | FileSystem.FileSystem>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-sqlite-reader-off-" });
    const filename = path.join(directory, "state.sqlite");
    return yield* Effect.gen(function* () {
      return yield* setup(yield* SqlClient.SqlClient, filename);
    }).pipe(Effect.provide(SqliteClient.layer({ filename, workerConnections: true })));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect("uses the writer when the reader cannot open the database", () =>
  withFileClient((sql, filename) =>
    Effect.gen(function* () {
      yield* sql`PRAGMA journal_mode = WAL`;
      yield* sql`CREATE TABLE entries(name TEXT NOT NULL)`;
      yield* sql`INSERT INTO entries VALUES ('kept')`;
      yield* (yield* FileSystem.FileSystem).remove(filename);
      const startedBefore = startedWorkers.length;

      assert.equal(yield* sql.withTransaction(countEntries(sql)).pipe(SqliteClient.readOnly), 1);
      assert.equal(yield* sql.withTransaction(countEntries(sql)).pipe(SqliteClient.readOnly), 1);
      assert.equal(startedWorkers.length, startedBefore + 1);
    }),
  ),
);

it.effect("in-memory databases keep one connection even when reader isolation is enabled", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const before = startedWorkers.length;
    yield* sql`CREATE TABLE entries(name TEXT)`;
    yield* sql`INSERT INTO entries VALUES ('local')`;
    assert.equal(yield* countEntries(sql).pipe(SqliteClient.readOnly), 1);
    assert.equal(startedWorkers.length, before);
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", workerConnections: true }))),
);
it.effect(
  "interrupting a queued reader releases its lease without breaking the open snapshot",
  () =>
    withReaderClient((sql) =>
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const holder = yield* sql
          .withTransaction(
            Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
          )
          .pipe(SqliteClient.readOnly, Effect.forkChild);
        yield* Deferred.await(entered);
        const waiting = yield* sql
          .withTransaction(countEntries(sql))
          .pipe(SqliteClient.readOnly, Effect.forkChild);
        yield* Effect.yieldNow;
        yield* Fiber.interrupt(waiting);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(holder);
        assert.equal(yield* countEntries(sql).pipe(SqliteClient.readOnly), 1);
      }),
    ),
);
it.effect("preserves positional rows, safe integers and prepare retries on the reader", () =>
  withReaderClient((sql) =>
    Effect.gen(function* () {
      const first = yield* sql`SELECT count(*) AS n FROM later_schema`.pipe(
        SqliteClient.readOnly,
        Effect.flip,
      );
      assert.equal(first.reason.operation, "prepare");
      yield* sql`CREATE TABLE later_schema(name TEXT)`;
      const query = sql`SELECT 1 AS id, ${"x".repeat(70000)} AS text`;
      const values = yield* query.values.pipe(
        Effect.provideService(SqlClient.SafeIntegers, true),
        SqliteClient.readOnly,
      );
      assert.deepEqual(values, [[1n, "x".repeat(70000)]]);
      assert.deepEqual(yield* query.valuesUnprepared.pipe(SqliteClient.readOnly), [
        [1, "x".repeat(70000)],
      ]);
      assert.deepEqual(
        yield* sql`SELECT count(*) AS n FROM later_schema`.pipe(SqliteClient.readOnly),
        [{ n: 0 }],
      );
    }),
  ),
);

it.effect("retires an interrupted in-flight SQL generation before the next reader lease", () =>
  withReaderClient((sql) =>
    Effect.gen(function* () {
      yield* countEntries(sql).pipe(SqliteClient.readOnly);
      const worker = startedWorkers.at(-1)!;
      const priorCount = startedWorkers.length;
      const terminated = vi.spyOn(worker, "terminate");
      const announced = Atomics.waitAsync(underWay, 0, 0);
      try {
        const operation = yield* sql
          .withTransaction(sql`
        WITH RECURSIVE sequence(value) AS (VALUES(announce()) UNION ALL
          SELECT value+1 FROM sequence WHERE value<100000000)
        SELECT SUM(value) AS total FROM sequence
      `)
          .pipe(SqliteClient.readOnly, Effect.forkChild);
        yield* Effect.promise(async () => announced.value);
        yield* Fiber.interrupt(operation);
        assert.equal(terminated.mock.calls.length, 1);
        // A replacement reads successfully while retirement of the cancelled native SQL is pending.
        assert.equal(yield* countEntries(sql).pipe(SqliteClient.readOnly), 1);
        assert.equal(startedWorkers.length, priorCount + 1);
        assert.isAbove(worker.threadId, 0);
        return worker;
      } finally {
        terminated.mockRestore();
      }
    }),
  ).pipe(
    // Until its thread has ended, a retired reader can still write beside the closed store.
    Effect.map((retired) => assert.equal(retired.threadId, -1)),
  ),
);

const LONG_SQL = `
  WITH RECURSIVE sequence(value) AS (VALUES(1) UNION ALL
    SELECT value+1 FROM sequence WHERE value<4000000)
  SELECT SUM(value) AS total FROM sequence`;

it.effect("keeps the calling thread free while the writer executes", () =>
  withReaderClient((sql) =>
    Effect.gen(function* () {
      let turns = 0;
      const ticking = setInterval(() => (turns += 1), 1);
      try {
        yield* sql.withTransaction(sql.unsafe(LONG_SQL));
      } finally {
        clearInterval(ticking);
      }
      // A synchronous connection would hold this thread until the statement returned.
      assert.isAbove(turns, 5);
    }),
  ),
);

it.effect("answers a foreground read while a background read is still executing", () =>
  withReaderClient((sql) =>
    Effect.gen(function* () {
      const background = yield* sql
        .unsafe(LONG_SQL)
        .pipe(SqliteClient.readOnly, Effect.forkChild({ startImmediately: true }));
      assert.equal(
        yield* countEntries(sql).pipe(SqliteClient.readOnly, SqliteClient.foregroundReads),
        1,
      );
      assert.isUndefined(background.pollUnsafe());
      yield* Fiber.join(background);
    }),
  ),
);

it.effect("answers foreground reads while another foreground read holds its snapshot", () =>
  withReaderClient((sql) =>
    Effect.gen(function* () {
      const snapshotTaken = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      // A chat opening holds its reader through decoding; others must not queue behind it.
      const holder = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const before = yield* countEntries(sql);
            yield* Deferred.succeed(snapshotTaken, undefined);
            yield* Deferred.await(finish);
            return [before, yield* countEntries(sql)];
          }),
        )
        .pipe(SqliteClient.readOnly, SqliteClient.foregroundReads, Effect.forkChild);
      yield* Deferred.await(snapshotTaken);
      yield* sql`INSERT INTO entries VALUES ('second')`;
      const read = (effect: Effect.Effect<number | undefined, unknown>) =>
        effect.pipe(SqliteClient.readOnly, SqliteClient.foregroundReads);
      const [statement, transaction] = yield* Effect.all(
        [read(countEntries(sql)), read(sql.withTransaction(countEntries(sql)))],
        { concurrency: "unbounded" },
      );
      assert.deepEqual([statement, transaction], [2, 2]);
      assert.isUndefined(holder.pollUnsafe());
      yield* Deferred.succeed(finish, undefined);
      // The held read keeps one snapshot from start to finish.
      assert.deepEqual(yield* Fiber.join(holder), [1, 1]);
    }),
  ),
);

it.effect("finishes an interrupted write before the next statement runs", () =>
  withReaderClient((sql) =>
    Effect.gen(function* () {
      // No read has run yet, so the newest worker is the writer.
      const writer = startedWorkers.at(-1)!;
      let announce: () => void = () => {};
      const dispatched = new Promise<void>((resolve) => {
        announce = resolve;
      });
      const originalPost = writer.postMessage.bind(writer);
      const posted = vi.spyOn(writer, "postMessage").mockImplementation((message, ...rest) => {
        originalPost(message, ...rest);
        if (message.statements?.[0]?.sql.startsWith("INSERT")) announce();
      });
      const write = yield* sql
        .unsafe(`INSERT INTO entries SELECT 'derived' FROM (${LONG_SQL})`)
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Effect.promise(() => dispatched);
      posted.mockRestore();
      yield* Fiber.interrupt(write);
      // SQLite cannot abandon a write midway; the caller waits for it, as with a synchronous call.
      assert.equal(yield* countEntries(sql), 2);
    }),
  ),
);
