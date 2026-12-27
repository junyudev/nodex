import * as Effect from "effect/Effect";
import type { SqlError } from "effect/sql/SqlError";

/**
 * Sends a write transaction to its connection's thread in as few trips as its reads allow.
 *
 * Each trip wakes two threads, which a busy computer delays by milliseconds every time, so a
 * transaction that waits for each statement spends its time, and the writer everyone shares,
 * waiting. Only a statement whose result the caller reads has to be waited for. `BEGIN`,
 * savepoints and writes that return nothing are kept back and travel, in order, with the next
 * statement that does: a read, a write with `RETURNING`, or `COMMIT`. A transaction that ends
 * without either never reaches the connection.
 *
 * A write kept back can therefore fail later than it was issued. It still fails the transaction or
 * savepoint it was issued in and nothing else: `settle` runs before a savepoint is released, and
 * until the level that lost a write rolls back, every later statement fails with that error, so a
 * caller that handles one failure can never commit around another.
 *
 * A savepoint opened with `detach` gives up that last guarantee to save its trip. It ends without
 * waiting, and if one of its writes fails after that, this module rolls it back alone and sends what
 * followed again. Its caller learns after the commit that it was lost.
 */
export interface ConnectionStatement {
  readonly sql: string;
  readonly params: ReadonlyArray<unknown>;
  readonly cached: boolean;
  readonly values: boolean;
  readonly raw: boolean;
  readonly safeIntegers: boolean;
}

/** What the connection did with statements it ran in order up to the first failure. */
export interface StatementsOutcome {
  /** The last statement's result. */
  readonly rows: ReadonlyArray<any>;
  /** Whether the connection is inside a transaction now. SQLite ends one itself on some errors. */
  readonly open: boolean;
  readonly failure?: { readonly index: number; readonly error: SqlError };
}

type StatementKind =
  "begin" | "commit" | "rollback" | "savepoint" | "rollbackTo" | "release" | "write" | "read";

/** Anything not recognized as a write without a result is waited for. */
const kindOf = ({ sql, raw }: ConnectionStatement): StatementKind => {
  switch (/^\s*(\w+)/.exec(sql)?.[1]?.toUpperCase()) {
    case "INSERT":
    case "REPLACE":
    case "UPDATE":
    case "DELETE":
      return raw || /\bRETURNING\b/i.test(sql) ? "read" : "write";
    case "BEGIN":
      return "begin";
    case "COMMIT":
      return "commit";
    case "ROLLBACK":
      return /^\s*ROLLBACK\s+TO\b/i.test(sql) ? "rollbackTo" : "rollback";
    case "SAVEPOINT":
      return "savepoint";
    case "RELEASE":
      return "release";
    default:
      return "read";
  }
};

// Bounds what a transaction that only writes keeps on the calling thread.
const MAX_WAITING_STATEMENTS = 512;
const MAX_WAITING_LENGTH = 1024 * 1024;

const lengthOf = (params: ReadonlyArray<unknown>) =>
  params.reduce<number>(
    (length, param) =>
      length +
      (typeof param === "string" ? param.length : ArrayBuffer.isView(param) ? param.byteLength : 8),
    0,
  );

/** A savepoint that rolls back alone even after its caller moved on. */
export interface DetachedSavepoint {
  /** Why its writes were lost, known once the transaction has ended. */
  lost: SqlError | undefined;
  /** Its `SAVEPOINT` statement's name, once issued. */
  name: string | undefined;
  ended: boolean;
}

interface Waiting {
  readonly statement: ConnectionStatement;
  readonly kind: StatementKind;
  /** How many savepoints it is inside; a savepoint counts itself. */
  depth: number;
  readonly part: DetachedSavepoint | undefined;
}

export const makeTransactionBatch = (
  /**
   * Runs statements in order. `insideTransaction` refuses them once that transaction has ended, so
   * a statement already on its way can never commit on its own.
   */
  send: (
    statements: ReadonlyArray<ConnectionStatement>,
    insideTransaction: boolean,
  ) => Effect.Effect<StatementsOutcome>,
) => {
  const nothing: Effect.Effect<ReadonlyArray<any>> = Effect.succeed([]);
  /** Between `BEGIN` and the `COMMIT` or `ROLLBACK` that ends it, as the caller sees it. */
  let active = false;
  /** Whether the connection has that transaction open. */
  let open = false;
  let depth = 0;
  let waiting: Array<Waiting> = [];
  let waitingLength = 0;
  /** A write that failed after its caller moved on, until the level that issued it rolls back. */
  let lost: { readonly error: SqlError; readonly depth: number } | undefined;
  /** The detached savepoint the caller is in or about to open, and the depth it was opened at. */
  let part: DetachedSavepoint | undefined;
  let partDepth = 0;

  const take = () => {
    const taken = waiting;
    waiting = [];
    waitingLength = 0;
    return taken;
  };

  const run = (
    statements: ReadonlyArray<Waiting>,
    awaited: boolean,
  ): Effect.Effect<ReadonlyArray<any>, SqlError> =>
    Effect.flatMap(
      send(
        statements.map(({ statement }) => statement),
        active && statements[0]?.kind !== "begin",
      ),
      ({ rows, open: stillOpen, failure }): Effect.Effect<ReadonlyArray<any>, SqlError> => {
        open = stillOpen;
        if (failure === undefined) return Effect.succeed(rows);
        const failed = statements[failure.index];
        if (open && failed?.part?.ended && failed.part.name !== undefined) {
          const { part: detached } = failed;
          detached.lost = failure.error;
          const undo = (sql: string, kind: StatementKind): Waiting => ({
            statement: { ...failed.statement, sql, params: [], cached: false },
            kind,
            depth: failed.depth,
            part: undefined,
          });
          return run(
            [
              undo(`ROLLBACK TO SAVEPOINT ${detached.name}`, "rollbackTo"),
              undo(`RELEASE SAVEPOINT ${detached.name}`, "release"),
              ...statements.slice(failure.index).filter((entry) => entry.part !== detached),
            ],
            awaited,
          );
        }
        if (active && !open) lost = { error: failure.error, depth: 0 };
        else if (!awaited || failure.index < statements.length - 1)
          lost = {
            error: failure.error,
            depth: Math.min(statements[failure.index]!.depth, lost?.depth ?? Infinity),
          };
        return Effect.fail(failure.error);
      },
    );

  const execute = (
    statement: ConnectionStatement,
  ): Effect.Effect<ReadonlyArray<any>, SqlError> => {
    const kind = kindOf(statement);
    if (kind === "begin") {
      active = true;
      depth = 0;
      lost = undefined;
      part = undefined;
      waiting = [{ statement, kind, depth, part }];
      return nothing;
    }
    if (!active) return run([{ statement, kind, depth: 0, part: undefined }], true);
    switch (kind) {
      case "rollback": {
        take();
        active = false;
        lost = undefined;
        part = undefined;
        return open ? run([{ statement, kind, depth: 0, part }], true) : nothing;
      }
      case "rollbackTo": {
        if (depth === partDepth) part = undefined;
        const savepoint = waiting.findLastIndex(
          (entry) => entry.kind === "savepoint" && entry.depth === depth,
        );
        if (savepoint >= 0) {
          waiting.length = savepoint + 1;
          return nothing;
        }
        take();
        // The connection may never have reached this savepoint, and rolling back to it would not
        // bring back the outer write that failed.
        if (lost !== undefined && lost.depth < depth) return nothing;
        lost = undefined;
        return run([{ statement, kind, depth, part: undefined }], true);
      }
      case "release": {
        const last = waiting.at(-1);
        const empty = last?.kind === "savepoint" && last.depth === depth;
        depth--;
        if (empty) waiting.pop();
        else if (lost === undefined) {
          // What the savepoint kept is now the enclosing level's. The savepoint itself is not, or
          // rolling that level back would stop here.
          for (const entry of waiting)
            if (entry.kind !== "savepoint") entry.depth = Math.min(entry.depth, depth);
          waiting.push({ statement, kind, depth, part });
        }
        if (part !== undefined && depth < partDepth) {
          part.ended = true;
          part = undefined;
        }
        return nothing;
      }
    }
    if (lost !== undefined) return Effect.fail(lost.error);
    switch (kind) {
      case "savepoint": {
        depth++;
        if (part !== undefined && part.name === undefined) {
          part.name = /^\s*SAVEPOINT\s+(\S+)/i.exec(statement.sql)?.[1];
          partDepth = depth;
        }
        waiting.push({ statement, kind, depth, part });
        return nothing;
      }
      case "write": {
        waiting.push({ statement, kind, depth, part });
        waitingLength += lengthOf(statement.params);
        return waiting.length >= MAX_WAITING_STATEMENTS || waitingLength >= MAX_WAITING_LENGTH
          ? Effect.andThen(run(take(), false), nothing)
          : nothing;
      }
      case "commit": {
        const statements = take();
        if (!open && !statements.some((entry) => entry.kind === "write")) {
          active = false;
          return nothing;
        }
        return Effect.tap(run([...statements, { statement, kind, depth: 0, part }], true), () =>
          Effect.sync(() => {
            active = false;
          }),
        );
      }
      case "read":
        return run([...take(), { statement, kind, depth, part }], true);
    }
  };

  return {
    execute: (statement: ConnectionStatement) =>
      Effect.uninterruptible(Effect.suspend(() => execute(statement))),
    /** Makes the next savepoint a detached one. */
    detach: (): DetachedSavepoint => {
      part = { lost: undefined, name: undefined, ended: false };
      return part;
    },
    /** Fails if a write is already known to have failed, without a trip to find out. */
    check: Effect.suspend(
      (): Effect.Effect<void, SqlError> =>
        lost === undefined ? Effect.void : Effect.fail(lost.error),
    ),
    /** Runs the writes kept back so far, so that they fail here if they fail at all. */
    settle: Effect.uninterruptible(
      Effect.suspend((): Effect.Effect<void, SqlError> => {
        if (lost !== undefined) return Effect.fail(lost.error);
        return waiting.some((entry) => entry.kind === "write")
          ? Effect.asVoid(run(take(), false))
          : Effect.void;
      }),
    ),
  };
};
