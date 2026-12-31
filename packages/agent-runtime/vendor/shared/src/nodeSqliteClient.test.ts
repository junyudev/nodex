import * as NodeSqlite from "node:sqlite";
import { Worker } from "node:worker_threads";
import * as NodeZlib from "node:zlib";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import { TestClock } from "effect/testing";
import { vi } from "vite-plus/test";

import * as SqliteClient from "./nodeSqliteClient.ts";

const layer = it.layer(SqliteClient.layer({ filename: ":memory:" }));

layer("NodeSqliteClient", (it) => {
  it.effect("retries preparing a query after the missing schema becomes available", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const select = sql<{ name: string }>`SELECT name FROM created_after_prepare_failure`;
      const error = yield* select.pipe(Effect.flip);
      assert.equal(error._tag, "SqlError");
      assert.equal(error.reason.operation, "prepare");

      yield* sql`CREATE TABLE created_after_prepare_failure(name TEXT NOT NULL)`;
      yield* sql`INSERT INTO created_after_prepare_failure VALUES ('recovered')`;
      assert.deepEqual(yield* select, [{ name: "recovered" }]);
      assert.deepEqual(yield* select.values, [["recovered"]]);
    }),
  );

  it.effect("runs prepared queries and returns positional values", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      yield* sql`CREATE TABLE entries(id INTEGER PRIMARY KEY, name TEXT NOT NULL)`;
      yield* sql`INSERT INTO entries(name) VALUES (${"alpha"}), (${"beta"})`;

      const rows = yield* sql<{ readonly id: number; readonly name: string }>`
      SELECT id, name FROM entries ORDER BY id
    `;
      assert.equal(rows.length, 2);
      assert.equal(rows[0]?.name, "alpha");
      assert.equal(rows[1]?.name, "beta");

      const values = yield* sql`SELECT id, name FROM entries ORDER BY id`.values;
      assert.equal(values.length, 2);
      assert.equal(values[0]?.[1], "alpha");
      assert.equal(values[1]?.[1], "beta");

      const unpreparedValues = yield* sql`SELECT id, name FROM entries ORDER BY id`
        .valuesUnprepared;
      assert.deepEqual(unpreparedValues, values);
    }),
  );

  it.effect("returns a typed failure when an unprepared statement cannot be prepared", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const error = yield* Effect.flip(sql.unsafe("SELECT FROM").unprepared);

      assert.equal(error._tag, "SqlError");
      assert.equal(error.reason.operation, "prepare");
    }),
  );

  it.effect("classifies constraint failures by their SQLite result code", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE constrained(name TEXT NOT NULL UNIQUE)`;
      yield* sql`INSERT INTO constrained VALUES ('taken')`;

      const duplicate = yield* sql`INSERT INTO constrained VALUES ('taken')`.pipe(Effect.flip);
      assert(duplicate.reason._tag === "UniqueViolation");
      assert.equal(duplicate.reason.constraint, "constrained.name");

      const missing = yield* sql`INSERT INTO constrained VALUES (NULL)`.pipe(Effect.flip);
      assert.equal(missing.reason._tag, "ConstraintError");
    }),
  );
});

const makeTempDatabase = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-sqlite-transaction-" });
  const filename = path.join(directory, "state.sqlite");
  // node:sqlite connections fail a busy statement at once unless given a timeout.
  const other = yield* Effect.acquireRelease(
    Effect.sync(() => new NodeSqlite.DatabaseSync(filename)),
    (database) => Effect.sync(() => database.close()),
  );
  yield* Effect.sync(() => {
    other.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE counters(id INTEGER PRIMARY KEY, value INTEGER NOT NULL);
      INSERT INTO counters VALUES (1, 0);
    `);
  });
  return { filename, other };
});

it.effect("reads stored text on both the writer and the reader connection", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped();
    const filename = path.join(directory, "stored-text.sqlite");
    const text = `日本語 \u0000 ${"line\n".repeat(64)}`;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA journal_mode = WAL`;
      yield* sql`CREATE TABLE stored(value BLOB)`;
      yield* sql`INSERT INTO stored VALUES (${NodeZlib.zstdCompressSync(Buffer.from(text))}), (NULL)`;
      const read = sql<{ readonly text: string | null }>`
        SELECT zstd_text(value) AS text FROM stored ORDER BY rowid`;
      for (const rows of [yield* read, yield* SqliteClient.readOnly(read)])
        assert.deepEqual(
          rows.map((row) => row.text),
          [text, null],
        );
    }).pipe(Effect.provide(SqliteClient.layer({ filename, workerConnections: true })));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps another connection from committing between a transaction's read and write", () =>
  Effect.gen(function* () {
    const { filename, other } = yield* makeTempDatabase;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql.withTransaction(
        Effect.gen(function* () {
          const [row] = yield* sql<{ readonly value: number }>`
            SELECT value FROM counters WHERE id = 1
          `;
          // With a deferred BEGIN this commit lands and the write below fails
          // with SQLITE_BUSY_SNAPSHOT, which no busy timeout can wait out.
          yield* Effect.sync(() =>
            assert.throws(
              () => other.exec("UPDATE counters SET value = value + 1 WHERE id = 1"),
              /database is locked/,
            ),
          );
          yield* sql`UPDATE counters SET value = ${(row?.value ?? 0) + 10} WHERE id = 1`;
        }),
      );
      yield* Effect.sync(() => other.exec("UPDATE counters SET value = value + 1 WHERE id = 1"));
      assert.deepEqual(yield* sql`SELECT value FROM counters WHERE id = 1`.values, [[11]]);
    }).pipe(Effect.provide(SqliteClient.layer({ filename })));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("reports a transaction blocked by another writer as a lock timeout", () =>
  Effect.gen(function* () {
    const { filename, other } = yield* makeTempDatabase;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA busy_timeout = 0`;
      const read = sql.withTransaction(sql`SELECT value FROM counters WHERE id = 1`.values);

      yield* Effect.sync(() => other.exec("BEGIN IMMEDIATE"));
      const error = yield* read.pipe(Effect.flip);
      assert.equal(error.reason._tag, "LockTimeoutError");

      yield* Effect.sync(() => other.exec("COMMIT"));
      assert.deepEqual(yield* read, [[0]]);
    }).pipe(Effect.provide(SqliteClient.layer({ filename })));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("returns a typed failure when the database cannot be opened", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      Layer.build(SqliteClient.layer({ filename: "\0" })).pipe(Effect.scoped),
    );

    assert.equal(error._tag, "SqlError");
    assert.equal(error.reason.operation, "open");
  }),
);

it.effect(
  "recovers a prepared query immediately after an exclusive database lock is released",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-sqlite-prepare-" });
      const filename = path.join(directory, "state.sqlite");
      const blocker = yield* Effect.acquireRelease(
        Effect.sync(() => new NodeSqlite.DatabaseSync(filename)),
        (database) => Effect.sync(() => database.close()),
      );
      yield* Effect.sync(() => {
        blocker.exec("CREATE TABLE entries(value TEXT); INSERT INTO entries VALUES ('retained')");
      });
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* Effect.sync(() => blocker.exec("BEGIN EXCLUSIVE"));
        const select = sql`SELECT value FROM entries`;
        const error = yield* select.values.pipe(Effect.flip);
        assert.equal(error._tag, "SqlError");
        assert.equal(error.reason.operation, "prepare");
        yield* Effect.sync(() => blocker.exec("ROLLBACK"));
        assert.deepEqual(yield* select.values, [["retained"]]);
        assert.deepEqual(yield* select, [{ value: "retained" }]);
      }).pipe(Effect.provide(SqliteClient.layer({ filename })));
    }).pipe(Effect.provide(NodeServices.layer)),
);

/**
 * A file database whose writer runs on its own thread, holding `entries(name UNIQUE)`. `trips`
 * returns what each round trip to that thread carried since it was last asked.
 */
const withWriterThread = <A, E>(
  use: (
    sql: SqlClient.SqlClient,
    trips: () => ReadonlyArray<ReadonlyArray<string>>,
  ) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-sqlite-batch-" });
    let sent: Array<ReadonlyArray<string>> = [];
    const post = Worker.prototype.postMessage;
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        vi.spyOn(Worker.prototype, "postMessage").mockImplementation(function (
          this: Worker,
          message: { readonly statements?: ReadonlyArray<{ readonly sql: string }> },
          ...rest
        ) {
          if (message.statements !== undefined)
            sent.push(message.statements.map(({ sql }) => sql.trim().split(/\s+/)[0]!));
          return post.call(this, message, ...rest);
        }),
      ),
      (spy) => Effect.sync(() => spy.mockRestore()),
    );
    return yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA journal_mode = WAL`;
      yield* sql`CREATE TABLE entries(name TEXT NOT NULL UNIQUE)`;
      sent = [];
      return yield* use(sql, () => {
        const trips = sent;
        sent = [];
        return trips;
      });
    }).pipe(
      Effect.provide(
        SqliteClient.layer({
          filename: path.join(directory, "state.sqlite"),
          workerConnections: true,
        }),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const add = (sql: SqlClient.SqlClient, name: string) => sql`INSERT INTO entries VALUES (${name})`;
const names = (sql: SqlClient.SqlClient) =>
  Effect.map(
    sql<{ readonly name: string }>`SELECT name FROM entries ORDER BY rowid`,
    (rows) => rows.map((row) => row.name),
  );

it.effect("opens nothing again for a read that comes after the store was closed", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-sqlite-closed-" });
    const filename = path.join(directory, "state.sqlite");
    const sql = yield* Effect.gen(function* () {
      const open = yield* SqlClient.SqlClient;
      yield* open`PRAGMA journal_mode = WAL`;
      yield* open`CREATE TABLE entries(name TEXT NOT NULL UNIQUE)`;
      return open;
    }).pipe(Effect.provide(SqliteClient.layer({ filename, workerConnections: true })));
    const files = yield* fs.readDirectory(directory);
    const late = yield* SqliteClient.readOnly(names(sql)).pipe(Effect.flip);
    assert.equal(late._tag, "SqlError");
    assert.deepEqual(yield* fs.readDirectory(directory), files);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("gives a waiting writer its turn while another keeps writing", () =>
  withWriterThread((sql) =>
    Effect.gen(function* () {
      const busy = yield* Effect.forEach(
        Array.from({ length: 200 }, (_, index) => `busy ${index}`),
        (name) => sql.withTransaction(add(sql, name)),
        { discard: true },
      ).pipe(Effect.forkChild({ startImmediately: true }));
      yield* sql.withTransaction(add(sql, "waiting"));
      yield* Fiber.join(busy);
      assert.isBelow((yield* names(sql)).indexOf("waiting"), 5);
    }),
  ),
);

it.effect("tells an outside writer when it kept someone waiting", () =>
  withWriterThread((sql) =>
    Effect.gen(function* () {
      const work = Effect.promise(() => new Promise((resolve) => setImmediate(resolve)));
      assert.equal(yield* SqliteClient.withExternalWriter(sql, work), 0);
      const waited = yield* SqliteClient.withExternalWriter(
        sql,
        Effect.andThen(
          Effect.forkDetach(sql.withTransaction(add(sql, "one")), { startImmediately: true }),
          work,
        ),
      ).pipe(TestClock.withLive);
      assert.isAbove(waited, 0);
      yield* sql.withTransaction(add(sql, "two"));
      assert.deepEqual(yield* names(sql), ["one", "two"]);
    }),
  ),
);

it.effect("waits for the writer's thread only when a transaction needs a result", () =>
  withWriterThread((sql, trips) =>
    Effect.gen(function* () {
      yield* sql.withTransaction(Effect.all([add(sql, "one"), add(sql, "two")]));
      assert.deepEqual(trips(), [["BEGIN", "INSERT", "INSERT", "COMMIT"]]);

      const seen = yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* add(sql, "three");
          const before = yield* names(sql);
          yield* sql.withTransaction(add(sql, "four"));
          const [stored] = yield* sql<{ readonly rowid: number }>`
            INSERT INTO entries VALUES ('five') RETURNING rowid`;
          return { before, rowid: stored?.rowid };
        }),
      );
      assert.deepEqual(seen, { before: ["one", "two", "three"], rowid: 5 });
      assert.deepEqual(trips(), [
        ["BEGIN", "INSERT", "SELECT"],
        ["SAVEPOINT", "INSERT"],
        ["RELEASE", "INSERT"],
        ["COMMIT"],
      ]);

      // Nothing to read, write or roll back.
      yield* sql.withTransaction(sql.withTransaction(Effect.void));
      yield* sql.withTransaction(Effect.andThen(add(sql, "six"), Effect.fail("no"))).pipe(Effect.flip);
      assert.deepEqual(trips(), []);
      assert.deepEqual(yield* names(sql), ["one", "two", "three", "four", "five"]);
    }),
  ),
);

it.effect("rolls a whole transaction back when one of its writes fails after the fact", () =>
  withWriterThread((sql, trips) =>
    Effect.gen(function* () {
      yield* add(sql, "taken");
      const atCommit = yield* sql
        .withTransaction(Effect.all([add(sql, "first"), add(sql, "taken"), add(sql, "last")]))
        .pipe(Effect.flip);
      assert.equal(atCommit.reason._tag, "UniqueViolation");
      assert.deepEqual(yield* names(sql), ["taken"]);

      // Handling the failure where it surfaces must not commit around the write it is about.
      const handled = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* add(sql, "taken");
            assert.deepEqual(yield* names(sql).pipe(Effect.orElseSucceed(() => [])), []);
            yield* add(sql, "after").pipe(Effect.ignore);
          }),
        )
        .pipe(Effect.flip);
      assert.equal(handled.reason._tag, "UniqueViolation");

      // SQLite itself ends the transaction here, and nothing after it may commit alone.
      trips();
      const ended = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* add(sql, "before");
            yield* sql`INSERT OR ROLLBACK INTO entries VALUES ('taken') RETURNING name`.pipe(
              Effect.ignore,
            );
            yield* add(sql, "alone").pipe(Effect.ignore);
          }),
        )
        .pipe(Effect.flip);
      assert.equal(ended.reason._tag, "UniqueViolation");
      assert.deepEqual(trips(), [["BEGIN", "INSERT", "INSERT"]]);

      yield* sql.withTransaction(add(sql, "next"));
      assert.deepEqual(yield* names(sql), ["taken", "next"]);
    }),
  ),
);

it.effect("keeps a failed write inside the savepoint that issued it", () =>
  withWriterThread((sql) =>
    Effect.gen(function* () {
      yield* add(sql, "taken");
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* add(sql, "outer");
          const nested = yield* sql
            .withTransaction(Effect.andThen(add(sql, "undone"), add(sql, "taken")))
            .pipe(Effect.flip);
          assert.equal(nested.reason._tag, "UniqueViolation");
          yield* sql.withTransaction(add(sql, "sibling"));
          yield* sql
            .withTransaction(Effect.andThen(add(sql, "abandoned"), Effect.fail("no")))
            .pipe(Effect.flip);
        }),
      );
      assert.deepEqual(yield* names(sql), ["taken", "outer", "sibling"]);

      // A write of the enclosing level that fails inside a savepoint is not the savepoint's to undo.
      const enclosing = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* add(sql, "taken");
            yield* sql.withTransaction(names(sql)).pipe(Effect.ignore);
            yield* sql.withTransaction(add(sql, "later")).pipe(Effect.ignore);
          }),
        )
        .pipe(Effect.flip);
      assert(enclosing._tag === "SqlError");
      assert.equal(enclosing.reason._tag, "UniqueViolation");
      assert.deepEqual(yield* names(sql), ["taken", "outer", "sibling"]);
    }),
  ),
);

it.effect("loses a detached savepoint alone when a write in it fails after it ended", () =>
  withWriterThread((sql, trips) =>
    Effect.gen(function* () {
      yield* add(sql, "taken");
      trips();
      const lost = yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* add(sql, "outer");
          const parts = [
            yield* SqliteClient.withDetachedSavepoint(sql, add(sql, "first")),
            yield* SqliteClient.withDetachedSavepoint(
              sql,
              Effect.gen(function* () {
                yield* add(sql, "undone");
                yield* SqliteClient.withUnsettledSavepoint(sql, add(sql, "taken"));
                yield* add(sql, "also undone");
              }),
            ),
            yield* SqliteClient.withDetachedSavepoint(sql, add(sql, "third")),
          ];
          yield* add(sql, "last");
          return parts;
        }),
      );
      assert.deepEqual(
        lost.map((reason) => reason()?.reason._tag),
        [undefined, "UniqueViolation", undefined],
      );
      // Everything went in one trip, and only the failure cost another.
      assert.lengthOf(trips(), 2);
      assert.deepEqual(yield* names(sql), ["taken", "outer", "first", "third", "last"]);

      // The enclosing level still answers for its own writes, and a caller that ends a savepoint
      // itself is told at once.
      const enclosing = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* SqliteClient.withDetachedSavepoint(sql, add(sql, "with outer"));
            yield* add(sql, "taken");
          }),
        )
        .pipe(Effect.flip);
      assert.equal(enclosing.reason._tag, "UniqueViolation");
      const failed = yield* sql.withTransaction(
        SqliteClient.withDetachedSavepoint(
          sql,
          Effect.andThen(add(sql, "abandoned"), Effect.fail("no")),
        ).pipe(Effect.flip),
      );
      assert.equal(failed, "no");
      yield* sql.withTransaction(
        SqliteClient.withDetachedSavepoint(
          sql,
          Effect.gen(function* () {
            yield* add(sql, "before inner");
            yield* SqliteClient.withUnsettledSavepoint(sql, add(sql, "inner"));
            yield* SqliteClient.withUnsettledSavepoint(sql, add(sql, "second inner"));
            return yield* Effect.fail("no");
          }),
        ).pipe(Effect.flip),
      );
      assert.deepEqual(yield* names(sql), ["taken", "outer", "first", "third", "last"]);
    }),
  ),
);
