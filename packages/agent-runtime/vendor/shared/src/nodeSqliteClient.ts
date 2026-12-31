/**
 * Port of `@effect/sql-sqlite-node` that uses the native `node:sqlite`
 * bindings instead of `better-sqlite3`.
 *
 * @module SqliteClient
 */
import * as NodeSqlite from "node:sqlite";
import * as NodeUtil from "node:util";
import * as NodeWorkerThreads from "node:worker_threads";
import * as NodeZlib from "node:zlib";

import * as Cache from "effect/Cache";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { identity } from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scheduler from "effect/Scheduler";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import type * as Semaphore from "effect/Semaphore";
import * as Context from "effect/Context";
import * as Stream from "effect/Stream";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as Client from "effect/sql/SqlClient";
import type { Borrower, Connection } from "effect/sql/SqlConnection";
import { SqlError, classifySqliteError } from "effect/sql/SqlError";
import * as Statement from "effect/sql/Statement";

import * as FairSemaphore from "./FairSemaphore.ts";
import {
  type ConnectionStatement,
  type DetachedSavepoint,
  makeTransactionBatch,
  type StatementsOutcome,
} from "./sqliteTransactionBatch.ts";

const ATTR_DB_SYSTEM_NAME = "db.system.name";

export interface SqliteClientConfig {
  readonly filename: string;
  /**
   * File databases only. The writer, its WAL checkpoints and every reader run on their own worker
   * thread, so SQLite I/O never blocks the calling thread and commits never wait for a
   * checkpoint's sync. Background reads share one reader; foreground reads lease any of a few.
   * Reads require WAL and fall back to the writer if a reader cannot start. A write transaction
   * crosses to the writer only when it needs a result; see `sqliteTransactionBatch`.
   */
  readonly workerConnections?: boolean;
  /**
   * A second writer to a database whose worker-backed client checkpoints beside its writes. Its
   * commits then leave checkpoints to that worker and copy the WAL only as the same backstop.
   */
  readonly checkpointedElsewhere?: boolean;
  readonly workerStartupTimeout?: Duration.Input;
  readonly readonly?: boolean | undefined;
  readonly allowExtension?: boolean | undefined;
  readonly prepareCacheSize?: number | undefined;
  readonly prepareCacheTTL?: Duration.Input | undefined;
  readonly spanAttributes?: Record<string, unknown> | undefined;
  readonly transformResultNames?: ((str: string) => string) | undefined;
  readonly transformQueryNames?: ((str: string) => string) | undefined;
}

// SqlClient masks transaction acquisition, so readOnly carries the caller's interruption policy.
const ReadOnly = Context.Reference<typeof Effect.interruptible | undefined>(
  "@nodex/runtime-shared/nodeSqliteClient/ReadOnly",
  { defaultValue: () => undefined },
);

/** Wrap the whole transaction; existing write transactions retain the writer, and writes on the reader fail as readonly. */
export const readOnly = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.uninterruptibleMask((restore) =>
    restore(Effect.provideService(effect, ReadOnly, restore)),
  );

type ReadLaneName = "foreground" | "background";

const ReadLane = Context.Reference<ReadLaneName>("@nodex/runtime-shared/nodeSqliteClient/ReadLane", {
  defaultValue: () => "background",
});

/**
 * Reads inside take the lane kept for what a person is waiting to see, so a chat opening never
 * queues behind maintenance, search or other background reads on a worker-backed database.
 */
export const foregroundReads = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.provideService(effect, ReadLane, "foreground");

/** Returns work forked under `foregroundReads` that outlives that read to the background lane. */
export const backgroundReads = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.provideService(effect, ReadLane, "background");

const writerLocks = new WeakMap<Client.SqlClient, FairSemaphore.FairSemaphore>();

/**
 * Let a separate SQLite connection publish without making this client's writers block in SQLite.
 * Returns the milliseconds it held the writer if that kept anyone waiting, otherwise 0.
 */
export const withExternalWriter = <E, R>(
  client: Client.SqlClient,
  effect: Effect.Effect<unknown, E, R>,
): Effect.Effect<number, E, R> => {
  const lock = writerLocks.get(client)!;
  return lock.withPermit(
    Effect.uninterruptible(
      Effect.map(Effect.timed(effect), ([held]) =>
        lock.contended() ? Duration.toMillis(held) : 0,
      ),
    ),
  );
};

export class UnsupportedNodeSqliteVersionError extends Schema.TaggedError<UnsupportedNodeSqliteVersionError>()(
  "UnsupportedNodeSqliteVersionError",
  {
    nodeVersion: Schema.String,
    requirement: Schema.String,
  },
) {
  override get message(): string {
    return `Node.js ${this.nodeVersion} is missing required node:sqlite APIs. Upgrade to ${this.requirement}.`;
  }
}

export class UnsupportedNodeSqliteOperationError extends Schema.TaggedError<UnsupportedNodeSqliteOperationError>()(
  "UnsupportedNodeSqliteOperationError",
  {},
) {
  override get message(): string {
    return "Node SQLite does not support executeStream.";
  }
}

/**
 * Verify that the current Node.js version includes the `node:sqlite` APIs
 * used by `NodeSqliteClient` — specifically `StatementSync.columns()` and
 * `DatabaseSync.isTransaction` (added in Node 22.16.0 / 24.0.0).
 *
 * @see https://github.com/nodejs/node/pull/57490
 */
const checkNodeSqliteCompat = () => {
  const parts = process.versions.node.split(".").map(Number);
  const major = parts[0] ?? 0;
  const minor = parts[1] ?? 0;
  const supported = (major === 22 && minor >= 16) || major >= 24;

  if (!supported) {
    return Effect.die(
      new UnsupportedNodeSqliteVersionError({
        nodeVersion: process.versions.node,
        requirement: "Node.js >=22.16 or >=24",
      }),
    );
  }
  return Effect.void;
};

/**
 * `node:sqlite` reports the SQLite result code as `errcode`, while
 * `classifySqliteError` reads `errno`. Copy it across so busy, locked and
 * constraint failures get their own reasons instead of `UnknownError`.
 */
const classifyError = (cause: unknown, message: string, operation: string) => {
  if (
    Predicate.hasProperty(cause, "errcode") &&
    typeof cause.errcode === "number" &&
    !Predicate.hasProperty(cause, "errno")
  ) {
    Object.assign(cause, { errno: cause.errcode });
  }
  return classifySqliteError(cause, { message, operation });
};

const LARGE_BINDING_SIZE = 64 * 1024;

const isBlob = (value: unknown): value is ArrayBufferView | ArrayBufferLike =>
  ArrayBuffer.isView(value) || NodeUtil.types.isAnyArrayBuffer(value);

const bindingSize = (value: unknown): number => {
  if (typeof value === "string") {
    return value.length;
  }
  return isBlob(value) ? value.byteLength : 0;
};

const hasLargeBinding = (params: ReadonlyArray<unknown>): boolean => {
  try {
    let size = 0;
    for (const param of params) {
      if (
        (typeof param === "object" || typeof param === "function") &&
        param !== null &&
        !isBlob(param)
      ) {
        // Named parameters may be callable objects; read data properties only to avoid invoking getters twice.
        for (const property of Object.values(Object.getOwnPropertyDescriptors(param))) {
          if (!property.enumerable) continue;
          if (!("value" in property)) return true;
          size += bindingSize(property.value);
        }
      } else {
        size += bindingSize(param);
      }
    }
    return size > LARGE_BINDING_SIZE;
  } catch {
    return true;
  }
};

/**
 * Prepared statements each connection keeps. The Runtime runs over a thousand distinct
 * statements, and a writer that evicts one pays to compile it again inside its transaction.
 */
const PREPARE_CACHE_SIZE = 1024;

/**
 * The WAL is copied back into the database once it holds about 32 MiB (the size it is truncated
 * to), so a page rewritten by many commits is written to the database once per checkpoint, not
 * once per thousand pages of WAL.
 */
const CHECKPOINT_FRAMES = 8192;

/**
 * Every connection keeps statement journals and sort spills in memory: on disk they are files
 * created and unlinked per statement, which wrote over a quarter of the execution store's bytes.
 * A single connection checkpoints its own WAL; a worker-backed writer hands that to its own thread.
 */
const CONNECTION_PRAGMAS = `PRAGMA temp_store = MEMORY; PRAGMA wal_autocheckpoint = ${CHECKPOINT_FRAMES};`;

/**
 * How long each connection of a worker-backed client waits for another. They open the same file, and
 * the first to reach a WAL without an index rebuilds it, which locks the others out for a moment.
 */
const BUSY_TIMEOUT_MS = 5_000;

const defineStoredTextFunctions = (db: NodeSqlite.DatabaseSync) => {
  // The read-only worker also registers this function when opening its connection.
  db.function("zstd_text", { deterministic: true }, (value) =>
    value === null ? null : NodeZlib.zstdDecompressSync(value as Uint8Array).toString("utf8"),
  );
};

// Inline worker source also runs in bundles and single-executable builds without module files.
const connectionWorkerSource = `
const { parentPort, workerData } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");
const { zstdDecompressSync } = require("node:zlib");
const reading = workerData.role === "reader";
let db;
try {
  // A read-only open cannot be undone by SQL, unlike PRAGMA query_only.
  const next = new DatabaseSync(workerData.filename, {
    readOnly: reading,
    allowExtension: workerData.allowExtension,
    timeout: workerData.busyTimeoutMs,
  });
  next.function("zstd_text", { deterministic: true }, (value) =>
    value === null ? null : zstdDecompressSync(value).toString("utf8"),
  );
  next.exec("PRAGMA cache_size = -" + workerData.cacheKiB + ";");
  next.exec(workerData.connectionPragmas);
  if (reading) {
    // Without WAL a reader's shared lock blocks the writer's commits, so refuse.
    const mode = String(next.prepare("PRAGMA journal_mode").get().journal_mode).toLowerCase();
    if (mode !== "wal") throw new Error("database uses journal_mode " + mode + ", not wal");
  }
  db = next;
  parentPort.postMessage({ type: "ready" });
} catch (error) {
  parentPort.postMessage({
    type: "unavailable",
    message: String(error && error.message ? error.message : error),
    code: error && error.code,
    errcode: error && error.errcode,
    errstr: error && error.errstr,
  });
}
const statements = new Map();
const prepare = (sql, cached) => {
  if (!cached) return db.prepare(sql);
  let statement = statements.get(sql);
  if (statement === undefined) {
    statement = db.prepare(sql);
    if (statements.size >= workerData.prepareCacheSize) statements.delete(statements.keys().next().value);
  } else {
    statements.delete(sql);
  }
  statements.set(sql, statement);
  return statement;
};
parentPort.on("message", (message) => {
  if (message.type === "close") {
    try {
      statements.clear();
      db?.close();
    } catch {}
    db = undefined;
    parentPort.postMessage({ type: "closed" });
    return;
  }
  const { id, statements: requested, insideTransaction } = message;
  let operation = "open";
  let index = 0;
  try {
    if (db === undefined) throw new Error("database connection is unavailable");
    operation = "execute";
    if (insideTransaction && !db.isTransaction) throw new Error("the transaction has already ended");
    let rows = [];
    for (; index < requested.length; index++) {
      const { sql, params, cached, values, raw, safeIntegers } = requested[index];
      operation = "prepare";
      const statement = prepare(sql, cached);
      operation = "execute";
      statement.setReadBigInts(safeIntegers);
      if (statement.columns().length > 0) {
        statement.setReturnArrays(values);
        rows = statement.all(...params);
      } else {
        const result = statement.run(...params);
        rows = raw ? result : [];
      }
    }
    parentPort.postMessage({ id, rows, open: db.isTransaction });
  } catch (error) {
    parentPort.postMessage({
      id,
      open: db !== undefined && db.isTransaction,
      error: {
        index,
        operation,
        message: String(error && error.message ? error.message : error),
        code: error && error.code,
        errcode: error && error.errcode,
        errstr: error && error.errstr,
      },
    });
  }
});
`;

/**
 * The writer keeps more of the store's index pages resident than each reader; together they stay
 * small next to the process's heap while sparing most cold page reads on a large store.
 */
const CACHE_KIB = { writer: 16 * 1024, reader: 8 * 1024 } as const;

/**
 * Readers kept for what a person is waiting to see. A read holds its reader for its whole
 * transaction, including decoding on the calling thread, so one reader would queue each chat
 * opening behind another's decoding. Readers past the first start only when reads overlap.
 */
const FOREGROUND_READERS = 3;

type WorkerRole = keyof typeof CACHE_KIB;

interface FailureCodes {
  readonly code?: unknown;
  readonly errcode?: unknown;
  readonly errstr?: unknown;
}

type WorkerStartup =
  | { readonly type: "ready" }
  | ({ readonly type: "unavailable"; readonly message: string } & FailureCodes);

type WorkerReply = { readonly id: number; readonly open: boolean } & (
  | { readonly rows: ReadonlyArray<any> }
  | {
      readonly error: {
        /** The statement that failed; the ones after it did not run. */
        readonly index: number;
        readonly operation: "open" | "prepare" | "execute";
        readonly message: string;
      } & FailureCodes;
    }
);

const workerFailureMessages = {
  open: "Failed to open database",
  prepare: "Failed to prepare statement",
  execute: "Failed to execute statement",
} as const;

const failed = (cause: unknown, message: string, operation: string) =>
  new SqlError({ reason: classifyError(cause, message, operation) });

// Read-transaction cleanup succeeds after worker exit because it can no longer change anything.
const endsReadTransaction = (sql: string) => /^\s*(?:ROLLBACK|COMMIT|RELEASE)\b/i.test(sql);

interface ConnectionWorker {
  readonly worker: NodeWorkerThreads.Worker;
  readonly connection: Connection;
  /** Runs the open transaction's writes that were kept back, so a failure among them surfaces. */
  readonly settle: Effect.Effect<void, SqlError>;
  readonly check: Effect.Effect<void, SqlError>;
  readonly detach: () => DetachedSavepoint;
  readonly started: Promise<WorkerStartup>;
  /** Closes the database before the thread ends, so its locks and WAL are released in order. */
  readonly close: () => Promise<void>;
}

/**
 * One SQLite connection on its own thread. A reader generation is disposable: interrupting a read
 * retires it, because SQLite may still be executing. The writer is never retired mid-statement:
 * like a synchronous call, a write runs to its reply, and statements keep the order they were sent.
 */
const startConnectionWorker = (
  options: SqliteClientConfig,
  role: WorkerRole,
  onStop: (worker: ConnectionWorker) => void,
  onReply?: () => void,
): ConnectionWorker => {
  const worker = new NodeWorkerThreads.Worker(connectionWorkerSource, {
    eval: true,
    name: `sqlite-${role}`,
    workerData: {
      role,
      filename: options.filename,
      allowExtension: options.allowExtension ?? false,
      prepareCacheSize: options.prepareCacheSize ?? PREPARE_CACHE_SIZE,
      cacheKiB: CACHE_KIB[role],
      connectionPragmas: CONNECTION_PRAGMAS,
      busyTimeoutMs: BUSY_TIMEOUT_MS,
    },
  });
  let announce: (startup: WorkerStartup) => void = () => {};
  const started = new Promise<WorkerStartup>((resolve) => {
    announce = resolve;
  });
  let closed: () => void = () => {};
  const closing = new Promise<void>((resolve) => {
    closed = resolve;
  });
  let nextRequestId = 0;
  let stoppedMessage: string | undefined;
  const pending = new Map<
    number,
    { readonly endsTransaction: boolean; readonly resume: (reply: WorkerReply) => void }
  >();
  const stop = (message: string) => {
    if (stoppedMessage !== undefined) return;
    stoppedMessage = message;
    announce({ type: "unavailable", message });
    closed();
    onStop(self);
    for (const [id, request] of pending) {
      request.resume(
        role === "reader" && request.endsTransaction
          ? { id, open: false, rows: [] }
          : { id, open: false, error: { index: 0, operation: "execute", message } },
      );
    }
    pending.clear();
  };
  worker.on("message", (reply: WorkerReply | WorkerStartup | { readonly type: "closed" }) => {
    if ("type" in reply) {
      if (reply.type === "closed") closed();
      else announce(reply);
      if (pending.size === 0) worker.unref();
      return;
    }
    const request = pending.get(reply.id);
    if (request === undefined) return;
    pending.delete(reply.id);
    if (pending.size === 0) worker.unref();
    onReply?.();
    request.resume(reply);
  });
  const label = role === "reader" ? "Database reader" : "Database writer";
  worker.on("error", (cause) => stop(`${label} failed: ${cause.message}`));
  worker.on("exit", (code) => stop(`${label} exited with code ${code}`));

  const send = (
    statements: ReadonlyArray<ConnectionStatement>,
    insideTransaction = false,
  ): Effect.Effect<StatementsOutcome> => {
    const endsTransaction =
      role === "reader" && statements.every((statement) => endsReadTransaction(statement.sql));
    const failure = (error: SqlError, index = 0): StatementsOutcome => ({
      rows: [],
      open: false,
      failure: { index, error },
    });
    return Effect.suspend(() => {
      if (stoppedMessage !== undefined)
        return Effect.succeed<StatementsOutcome>(
          endsTransaction
            ? { rows: [], open: false }
            : failure(failed(new Error(stoppedMessage), workerFailureMessages.execute, "execute")),
        );
      const call = Effect.callback<StatementsOutcome>((resume) => {
        const id = nextRequestId++;
        pending.set(id, {
          endsTransaction,
          resume: (reply) => {
            if ("rows" in reply) {
              resume(Effect.succeed({ rows: reply.rows, open: reply.open }));
              return;
            }
            const { index, operation, message, ...codes } = reply.error;
            const error = failed(
              Object.assign(new Error(message), codes),
              workerFailureMessages[operation],
              operation,
            );
            resume(Effect.succeed({ ...failure(error, index), open: reply.open }));
          },
        });
        if (pending.size === 1) worker.ref();
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node workers do not accept a target origin.
        worker.postMessage({ id, statements, insideTransaction });
        if (role === "writer") return;
        return Effect.sync(() => {
          if (!pending.delete(id)) return;
          // SQLite may still be executing native code. Retire this generation before
          // releasing its lease so neither transaction cleanup nor the next read queues behind it.
          stop("Database reader query was interrupted");
          worker.unref();
          void worker.terminate();
        });
      });
      return role === "writer" ? Effect.uninterruptible(call) : call;
    });
  };

  const batch = makeTransactionBatch(send);
  const request = (input: Omit<ConnectionStatement, "safeIntegers">) =>
    Effect.withFiber<ReadonlyArray<any>, SqlError>((fiber) => {
      const statement: ConnectionStatement = {
        ...input,
        cached: input.cached && !hasLargeBinding(input.params),
        safeIntegers: Boolean(Context.get(fiber.context, Client.SafeIntegers)),
      };
      return role === "writer"
        ? batch.execute(statement)
        : Effect.flatMap(send([statement]), ({ rows, failure }) =>
            failure === undefined ? Effect.succeed(rows) : Effect.fail(failure.error),
          );
    });

  const connection = identity<Connection>({
    execute(sql, params, rowTransform) {
      const effect = request({ sql, params, cached: true, values: false, raw: false });
      return rowTransform ? Effect.map(effect, rowTransform) : effect;
    },
    executeRaw(sql, params) {
      return request({ sql, params, cached: true, values: false, raw: true });
    },
    executeValues(sql, params) {
      return request({ sql, params, cached: true, values: true, raw: false });
    },
    executeValuesUnprepared(sql, params) {
      return request({ sql, params: params ?? [], cached: false, values: true, raw: false });
    },
    executeUnprepared(sql, params, rowTransform) {
      // Read snapshots need deferred BEGIN; readonly connections reject IMMEDIATE and EXCLUSIVE.
      const statement = role === "reader" && /^\s*BEGIN\b/i.test(sql) ? "BEGIN" : sql;
      const effect = request({
        sql: statement,
        params: params ?? [],
        cached: false,
        values: false,
        raw: false,
      });
      return rowTransform ? Effect.map(effect, rowTransform) : effect;
    },
    executeStream(_sql, _params) {
      return Stream.die(new UnsupportedNodeSqliteOperationError());
    },
  });
  const close = async () => {
    if (stoppedMessage === undefined) {
      worker.ref();
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node workers do not accept a target origin.
      worker.postMessage({ type: "close" });
      await closing;
    }
    await worker.terminate();
  };
  const { settle, check, detach } = batch;
  const self: ConnectionWorker = { worker, connection, settle, check, detach, started, close };
  return self;
};

const startupTimeoutOf = (options: SqliteClientConfig) =>
  Duration.fromInputUnsafe(options.workerStartupTimeout ?? Duration.seconds(10));

/**
 * A checkpoint copies WAL frames into the database and syncs both files. On the writer's thread
 * every write would wait for those syncs, so a separate connection checkpoints beside the writes
 * once the WAL holds CHECKPOINT_FRAMES. Frames committed during a checkpoint are copied every
 * CHECKPOINT_CATCH_UP_MS until none remain, because only then can the writer's next commit restart
 * the WAL and cut the file back to its size limit. A reader pinning the WAL stops that progress, and
 * the next write retries instead of a timer loop.
 */
const CHECKPOINT_CATCH_UP_MS = 100;
const CHECKPOINT_NOTIFY_MS = 50;
// If the worker falls behind or stops, the writer checkpoints itself, delaying only writes.
const WRITER_BACKSTOP_FRAMES = 4 * CHECKPOINT_FRAMES;

const checkpointWorkerSource = `
const { parentPort, workerData } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");
let db;
let frames;
let passive;
let catchUp;
const check = (force) => {
  if (db === undefined) {
    db = new DatabaseSync(workerData.filename, { timeout: workerData.busyTimeoutMs });
    // macOS only reaches the disk through the drive's cache with F_FULLFSYNC.
    db.exec("PRAGMA checkpoint_fullfsync = ON;");
    frames = db.prepare("PRAGMA wal_checkpoint(NOOP)");
    passive = db.prepare("PRAGMA wal_checkpoint(PASSIVE)");
  }
  const before = frames.get();
  let state = before;
  if (state.log - state.checkpointed >= workerData.frames || (force && state.log > state.checkpointed)) {
    passive.get();
    state = frames.get();
  }
  const progressed = !force || state.checkpointed > before.checkpointed;
  if (catchUp === undefined && state.checkpointed > 0 && state.log > state.checkpointed && progressed) {
    catchUp = setTimeout(() => {
      catchUp = undefined;
      run(true);
    }, workerData.catchUpMs);
  }
};
const run = (force) => {
  try {
    check(force);
  } catch (error) {
    parentPort.postMessage({ type: "failed", message: String(error && error.message ? error.message : error) });
  }
};
parentPort.on("message", () => run(false));
`;

const sqliteVersion = () => {
  const db = new NodeSqlite.DatabaseSync(":memory:");
  try {
    return String(db.prepare("SELECT sqlite_version() AS version").get()?.version);
  } finally {
    db.close();
  }
};

/** Returns the writer's reply notification, or undefined when the writer checkpoints alone. */
const startCheckpointWorker = Effect.fnUntraced(function* (filename: string) {
  const warn = (reason: string) =>
    Effect.logWarning("SQLite checkpoint worker unavailable; the writer checkpoints its own WAL", {
      reason,
    });
  const version = sqliteVersion();
  const [major = 0, minor = 0] = version.split(".").map(Number);
  // Older SQLite treats NOOP as PASSIVE, so counting frames would checkpoint on every write.
  if (major < 3 || (major === 3 && minor < 51)) {
    yield* warn(`SQLite ${version} has no NOOP checkpoint`);
    return undefined;
  }
  const started = yield* Effect.try(
    () =>
      new NodeWorkerThreads.Worker(checkpointWorkerSource, {
        eval: true,
        name: "sqlite-checkpoint",
        workerData: {
          filename,
          frames: CHECKPOINT_FRAMES,
          catchUpMs: CHECKPOINT_CATCH_UP_MS,
          busyTimeoutMs: BUSY_TIMEOUT_MS,
        },
      }),
  ).pipe(Effect.result);
  if (Result.isFailure(started)) {
    yield* warn(String(started.failure));
    return undefined;
  }
  const worker = started.success;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  let stopped = false;
  const stop = (reason: string) => {
    if (stopped) return;
    stopped = true;
    void worker.terminate();
    runFork(warn(reason));
  };
  worker.on("message", (message: { readonly type?: unknown; readonly message?: unknown }) => {
    if (message?.type === "failed") stop(String(message.message));
  });
  worker.on("error", (cause) => stop(cause.message));
  worker.on("exit", (code) => stop(`exited with code ${code}`));
  // Attaching the "message" listener refs the worker port, so unref after listeners are registered.
  worker.unref();
  yield* Effect.addFinalizer(() =>
    Effect.promise(() => {
      stopped = true;
      return worker.terminate();
    }),
  );
  let scheduled = false;
  return () => {
    if (stopped || scheduled) return;
    scheduled = true;
    // Replies in one window share a check, which also covers the window's last write.
    setTimeout(() => {
      scheduled = false;
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node workers do not accept a target origin.
      if (!stopped) worker.postMessage(0);
    }, CHECKPOINT_NOTIFY_MS);
  };
});

/** The primary connection of a worker-backed file database; it opens before the client exists. */
const makeWriter = Effect.fnUntraced(function* (options: SqliteClientConfig) {
  const openFailure = (message: string, codes?: FailureCodes) =>
    failed(Object.assign(new Error(message), codes), workerFailureMessages.open, "open");
  let checkpointAfterReply: (() => void) | undefined;
  const writer = yield* Effect.acquireRelease(
    Effect.try({
      try: () =>
        startConnectionWorker(
          options,
          "writer",
          () => {},
          () => checkpointAfterReply?.(),
        ),
      catch: (cause) => openFailure(String(cause)),
    }),
    (writer) => Effect.promise(writer.close),
  );
  const startupTimeout = startupTimeoutOf(options);
  const startup = yield* Effect.promise(() => writer.started).pipe(
    Effect.timeoutOption(startupTimeout),
  );
  if (Option.isNone(startup))
    return yield* openFailure(
      `the database writer did not open within ${Duration.toMillis(startupTimeout)} ms`,
    );
  if (startup.value.type === "unavailable") {
    const { type: _type, message, ...codes } = startup.value;
    return yield* openFailure(message, codes);
  }
  // Started after the writer, so it stops first and the writer's close can checkpoint the rest.
  checkpointAfterReply = yield* startCheckpointWorker(options.filename);
  if (checkpointAfterReply !== undefined)
    for (const pragma of [
      `PRAGMA wal_autocheckpoint = ${WRITER_BACKSTOP_FRAMES}`,
      "PRAGMA checkpoint_fullfsync = ON",
    ])
      yield* writer.connection.executeUnprepared(pragma, [], undefined);
  return writer;
});

/** One reader connection, started on first use; undefined once it cannot start. */
type Reader = Effect.Effect<Connection | undefined>;

// Bind transactions to one worker; fail after its exit instead of resuming outside the transaction on a replacement.
const makeReader = Effect.fnUntraced(function* (options: SqliteClientConfig) {
  let current: ConnectionWorker | undefined;
  let unavailable = false;
  // Every generation whose thread still runs. A retired one holds the database's files until the
  // statement it was given up on ends, so the client is closed only once all of them are gone.
  const threads = new Set<NodeWorkerThreads.Worker>();

  const start = () => {
    const reader = startConnectionWorker(options, "reader", (stopped) => {
      if (current === stopped) current = undefined;
    });
    threads.add(reader.worker);
    reader.worker.once("exit", () => threads.delete(reader.worker));
    current = reader;
    return reader;
  };

  yield* Effect.addFinalizer(() =>
    Effect.promise(() => {
      // A read that comes later must not open the file again on a thread that nothing ends.
      unavailable = true;
      return Promise.all(Array.from(threads, (thread) => thread.terminate()));
    }),
  );

  const startupTimeout = startupTimeoutOf(options);

  const turnOff = (reader: typeof current, reason: string) =>
    Effect.suspend(() => {
      if (reader !== undefined) {
        if (current === reader) current = undefined;
        void reader.worker.terminate();
      }
      // @effect-diagnostics-next-line effectSucceedWithVoid:off - The connection result distinguishes undefined from void.
      if (unavailable) return Effect.succeed(undefined);
      unavailable = true;
      return Effect.logWarning("SQLite reader worker unavailable; reads use the main connection", {
        reason,
      }).pipe(Effect.as(undefined));
    });

  return Effect.suspend((): Effect.Effect<Connection | undefined> => {
    // @effect-diagnostics-next-line effectSucceedWithVoid:off - The connection result distinguishes undefined from void.
    if (unavailable) return Effect.succeed(undefined);
    let reader: ConnectionWorker;
    try {
      reader = current ?? start();
    } catch (cause) {
      return turnOff(undefined, String(cause));
    }
    return Effect.flatMap(
      Effect.withFiber((fiber) => {
        const restore = Context.get(fiber.context, ReadOnly) ?? identity;
        return restore(
          Effect.timeoutOption(
            Effect.promise(() => reader.started),
            startupTimeout,
          ),
        );
      }),
      (startup): Effect.Effect<Connection | undefined> =>
        // A late ready event must not hand out a worker retired by another acquire timeout.
        unavailable || current !== reader
          ? // @effect-diagnostics-next-line effectSucceedWithVoid:off - The connection result distinguishes undefined from void.
            Effect.succeed(undefined)
          : Option.isSome(startup) && startup.value.type === "ready"
            ? Effect.succeed(reader.connection)
            : turnOff(
                reader,
                Option.isSome(startup) && startup.value.type === "unavailable"
                  ? startup.value.message
                  : `worker did not open the database within ${Duration.toMillis(startupTimeout)} ms`,
              ),
    );
  });
});

const make = Effect.fn("makeWithDatabase")(function* (
  options: SqliteClientConfig,
): Effect.fn.Return<Client.SqlClient, SqlError, Scope.Scope | Reactivity.Reactivity> {
  yield* checkNodeSqliteCompat();

  const compiler = Statement.makeCompilerSqlite(options.transformQueryNames);
  const transformRows = options.transformResultNames
    ? Statement.defaultTransforms(options.transformResultNames).array
    : undefined;

  const makeConnection = Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const db = yield* Effect.try({
      try: () => {
        const opened = new NodeSqlite.DatabaseSync(options.filename, {
          readOnly: options.readonly ?? false,
          allowExtension: options.allowExtension ?? false,
        });
        defineStoredTextFunctions(opened);
        opened.exec(CONNECTION_PRAGMAS);
        if (options.checkpointedElsewhere === true)
          opened.exec(`PRAGMA wal_autocheckpoint = ${WRITER_BACKSTOP_FRAMES};`);
        return opened;
      },
      catch: (cause) =>
        new SqlError({
          reason: classifyError(cause, "Failed to open database", "open"),
        }),
    });
    yield* Scope.addFinalizer(
      scope,
      Effect.try({
        try: () => db.close(),
        catch: (cause) =>
          new SqlError({
            reason: classifyError(cause, "Failed to close database", "close"),
          }),
      }).pipe(Effect.orDie),
    );

    const statementReaderCache = new WeakMap<NodeSqlite.StatementSync, boolean>();
    const hasRows = (statement: NodeSqlite.StatementSync): boolean => {
      const cached = statementReaderCache.get(statement);
      if (cached !== undefined) {
        return cached;
      }
      const value = statement.columns().length > 0;
      statementReaderCache.set(statement, value);
      return value;
    };

    const prepare = (sql: string) =>
      Effect.try({
        try: () => db.prepare(sql),
        catch: (cause) =>
          new SqlError({
            reason: classifyError(cause, "Failed to prepare statement", "prepare"),
          }),
      });

    const prepareCache = yield* Cache.makeWith(prepare, {
      capacity: options.prepareCacheSize ?? PREPARE_CACHE_SIZE,
      // A transient prepare failure must not outlive the lock or missing schema.
      timeToLive: (exit) =>
        Exit.isSuccess(exit) ? (options.prepareCacheTTL ?? Duration.minutes(10)) : Duration.zero,
    });

    const runStatement = (
      statement: NodeSqlite.StatementSync,
      params: ReadonlyArray<unknown>,
      raw: boolean,
    ) =>
      Effect.withFiber<ReadonlyArray<any>, SqlError>((fiber) => {
        try {
          statement.setReadBigInts(Boolean(Context.get(fiber.context, Client.SafeIntegers)));
          if (hasRows(statement)) {
            return Effect.succeed(statement.all(...(params as any)));
          }
          const result = statement.run(...(params as any));
          return Effect.succeed(raw ? (result as unknown as ReadonlyArray<any>) : []);
        } catch (cause) {
          return Effect.fail(
            new SqlError({
              reason: classifyError(cause, "Failed to execute statement", "execute"),
            }),
          );
        }
      });

    const run = (sql: string, params: ReadonlyArray<unknown>, raw = false) =>
      Effect.flatMap(Cache.get(prepareCache, sql), (s) => runStatement(s, params, raw));

    const runStatementValues = (
      statement: NodeSqlite.StatementSync,
      params: ReadonlyArray<unknown>,
    ) =>
      Effect.acquireUseRelease(
        Effect.succeed(statement),
        (statement) =>
          Effect.try({
            try: () => {
              if (hasRows(statement)) {
                statement.setReturnArrays(true);
                // Safe to cast to array after we've setReturnArrays(true)
                return statement.all(...(params as any)) as unknown as ReadonlyArray<
                  ReadonlyArray<unknown>
                >;
              }
              statement.run(...(params as any));
              return [];
            },
            catch: (cause) =>
              new SqlError({
                reason: classifyError(cause, "Failed to execute statement", "execute"),
              }),
          }),
        (statement) =>
          Effect.try({
            try: () => {
              if (hasRows(statement)) {
                statement.setReturnArrays(false);
              }
            },
            catch: (cause) =>
              new SqlError({
                reason: classifyError(
                  cause,
                  "Failed to reset statement result mode",
                  "resetResultMode",
                ),
              }),
          }).pipe(Effect.orDie),
      );

    const runValues = (sql: string, params: ReadonlyArray<unknown>) =>
      Effect.flatMap(Cache.get(prepareCache, sql), (statement) =>
        runStatementValues(statement, params),
      );

    return identity<Connection>({
      execute(sql, params, rowTransform) {
        return rowTransform ? Effect.map(run(sql, params), rowTransform) : run(sql, params);
      },
      executeRaw(sql, params) {
        return run(sql, params, true);
      },
      executeValues(sql, params) {
        return runValues(sql, params);
      },
      executeValuesUnprepared(sql, params) {
        return Effect.flatMap(prepare(sql), (statement) =>
          runStatementValues(statement, params ?? []),
        );
      },
      executeUnprepared(sql, params, rowTransform) {
        const effect = prepare(sql).pipe(
          Effect.flatMap((statement) => runStatement(statement, params ?? [], false)),
        );
        return rowTransform ? Effect.map(effect, rowTransform) : effect;
      },
      executeStream(_sql, _params) {
        return Stream.die(new UnsupportedNodeSqliteOperationError());
      },
    });
  });

  // Writers take turns: one that commits back to back must not keep the others waiting.
  const semaphore = yield* FairSemaphore.make(1);
  const fileDatabase = options.filename !== ":memory:" && options.filename !== "";
  const threaded = options.workerConnections === true && fileDatabase && options.readonly !== true;
  const writer = threaded ? yield* makeWriter(options) : undefined;
  const connection = writer?.connection ?? (yield* makeConnection);
  /** Readers leased one at a time each; a reader yields undefined once it cannot start. */
  interface Lane {
    readonly permits: Semaphore.Semaphore;
    readonly idle: Array<Reader>;
  }
  const makeLane = (readers: number) => Effect.gen(function* () {
    const idle: Array<Reader> = [];
    for (let index = 0; index < readers; index += 1) idle.push(yield* makeReader(options));
    return { permits: yield* FairSemaphore.make(readers), idle } satisfies Lane;
  });
  // A permit always finds an idle reader, because each reader returns before its permit does.
  // The most recently returned reader goes first, so more start only for overlapping reads.
  const claim = (lane: Lane) => Effect.sync(() => lane.idle.pop()!);
  const release = (lane: Lane, reader: Reader) =>
    Effect.andThen(Effect.sync(() => { lane.idle.push(reader); }), lane.permits.release(1));
  const lanes: Readonly<Record<ReadLaneName, Lane>> | undefined = threaded
    ? { foreground: yield* makeLane(FOREGROUND_READERS), background: yield* makeLane(1) }
    : undefined;
  // Without a lane, reads share the writer. Bind a reader generation only after taking its lease;
  // waiters must not retain retired workers.
  const route = Effect.withFiber((fiber) =>
    Effect.succeed(
      lanes !== undefined && Context.get(fiber.context, ReadOnly)
        ? lanes[Context.get(fiber.context, ReadLane)]
        : undefined,
    ),
  );
  const writerLeases = Client.makeSqliteAcquirers({ connection: Effect.succeed(connection), semaphore });
  const acquire = Effect.flatMap(route, (lane) => {
    if (lane === undefined) return Effect.withFiber((fiber) => (Context.get(fiber.context, ReadOnly) ?? identity)(writerLeases.acquirer));
    return Effect.uninterruptibleMask((restore) => Effect.withFiber((fiber) => {
      const scope = Context.getUnsafe(fiber.context, Scope.Scope);
      const interruptible = Context.get(fiber.context, ReadOnly) ?? restore;
      const lease = Effect.andThen(interruptible(lane.permits.take(1)), claim(lane)).pipe(
        Effect.tap((reader) => Scope.addFinalizer(scope, release(lane, reader))));
      return Effect.flatMap(
        Effect.provideService(lease, Scheduler.PreventSchedulerYield, true),
        (reader) => Effect.flatMap(reader, (conn) => conn === undefined
          ? interruptible(writerLeases.acquirer)
          : Effect.succeed(conn)),
      );
    }));
  });
  const borrower: Borrower = (use) => Effect.flatMap(route, (lane) =>
    lane === undefined
      ? semaphore.withPermits(1)(use(connection))
      : Effect.uninterruptibleMask((restore) => Effect.flatMap(
        Effect.andThen(restore(lane.permits.take(1)), claim(lane)),
        (reader) => restore(Effect.flatMap(reader, (conn) => conn === undefined
          ? semaphore.withPermits(1)(use(connection))
          : use(conn))).pipe(Effect.ensuring(release(lane, reader))),
      )),
  );

  const client = yield* Client.make({
    driver: "sqlite-node",
    acquirer: acquire,
    borrower,
    compiler,
    transactionAcquirer: acquire,
    onCommitFailure: (conn) => conn === connection ? writerLeases.onCommitFailure(conn)
      : Effect.asVoid(conn.executeUnprepared("ROLLBACK", [], undefined)),
    // A deferred BEGIN only takes the write lock at the first write. If another
    // process commits after this transaction's first read, that write fails at
    // once with SQLITE_BUSY_SNAPSHOT, which busy_timeout cannot wait out. Taking
    // the lock up front makes it wait instead, at the cost of serializing
    // read-only transactions behind other processes' writers. Read-only
    // connections cannot write, so they keep the deferred BEGIN.
    beginTransaction: options.readonly === true ? "BEGIN" : "BEGIN IMMEDIATE",
    releaseSavepoint: (name) => `RELEASE SAVEPOINT ${name}`,
    spanAttributes: [
      ...(options.spanAttributes ? Object.entries(options.spanAttributes) : []),
      [ATTR_DB_SYSTEM_NAME, "sqlite"],
    ],
    transformRows,
  });
  if (writer !== undefined) {
    const { withTransaction } = client;
    unsettled.set(client, { withTransaction, writer });
    // A savepoint is released only after its writes ran, so one that fails still rolls back.
    Object.assign(client, {
      withTransaction: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        Effect.flatMap(Effect.serviceOption(client.transactionService), (enclosing) =>
          withTransaction(
            Option.isSome(enclosing) && enclosing.value[0] === connection
              ? Effect.tap(effect, () => writer.settle)
              : effect,
          ),
        ),
    });
  }
  writerLocks.set(client, semaphore);
  return client;
});

const unsettled = new WeakMap<
  Client.SqlClient,
  Pick<Client.SqlClient, "withTransaction"> & { readonly writer: ConnectionWorker }
>();

/**
 * A savepoint for a caller that can lose it together with the enclosing level. It rolls back alone
 * when `effect` fails, but does not make a trip to learn whether its writes did: one that fails
 * afterwards fails the enclosing level.
 */
export const withUnsettledSavepoint = <A, E, R>(
  client: Client.SqlClient,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | SqlError, R> => {
  const own = unsettled.get(client);
  return own === undefined
    ? client.withTransaction(effect)
    : own.withTransaction(Effect.tap(effect, () => own.writer.check));
};

/**
 * A savepoint that can be lost without the transaction around it, and costs no trip either. If one
 * of its writes fails after it ended, it alone is rolled back. The result tells whether that
 * happened, once the transaction has committed.
 */
export const withDetachedSavepoint = <A, E, R>(
  client: Client.SqlClient,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<() => SqlError | undefined, E | SqlError, R> =>
  Effect.suspend(() => {
    const savepoint = unsettled.get(client)?.writer.detach();
    return Effect.as(withUnsettledSavepoint(client, effect), () => savepoint?.lost);
  });

export const layer = (config: SqliteClientConfig): Layer.Layer<Client.SqlClient, SqlError> =>
  Layer.effect(Client.SqlClient, make(config)).pipe(Layer.provide(Reactivity.layer));
