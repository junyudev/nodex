// @effect-diagnostics nodeBuiltinImport:off
import { renamePath } from "@nodex/runtime-shared/windowsFileHolds";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

export class RuntimeHomeLeaseError extends Schema.TaggedError<RuntimeHomeLeaseError>()(
  "RuntimeHomeLeaseError",
  {
    message: Schema.String,
    conflict: Schema.optionalKey(
      Schema.Struct({
        pid: Schema.Number,
        startedAt: Schema.NullOr(Schema.String),
        executable: Schema.NullOr(Schema.String),
        heldMs: Schema.Number,
      }),
    ),
    retryable: Schema.Boolean,
  },
) {}

/**
 * One execution writer owns a runtime home. Ownership is an exclusive SQLite lock on
 * `.writer.lock/lock`, which the operating system releases when the owning process exits,
 * however it exits: a killed writer never leaves a lease anyone has to recover. The lock file is
 * never deleted, because a contender that opened a deleted file could lock it alongside the
 * owner of its replacement. `owner.json` beside it only describes the owner for diagnostics.
 */
const LOCK_DIRECTORY = ".writer.lock";
const OWNER_FILE = "owner.json";

interface Owner {
  readonly pid: number;
  readonly startedAt: number;
  readonly acquiredAt: number;
  readonly executable: string;
}
interface Held {
  readonly database: DatabaseSync;
  readonly directory: string;
}

const processStartedAt = Math.round(Date.now() - process.uptime() * 1_000);
const boundedExecutable = (value: string) => value.replace(/[\x00-\x1f\x7f]/gu, " ").slice(0, 1024);
const validTime = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 8.64e15;
/** SQLITE_BUSY, including its extended codes. */
const isBusy = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "errcode" in error &&
  typeof error.errcode === "number" &&
  (error.errcode & 0xff) === 5;
const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { readonly code?: unknown }).code !== "ESRCH";
  }
};

function lock(file: string): DatabaseSync {
  const database = new DatabaseSync(file, { timeout: 0 });
  try {
    // The file never holds data; without a journal, the exclusive transaction creates none.
    database.exec("PRAGMA journal_mode = OFF");
    database.exec("BEGIN EXCLUSIVE");
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

/** Only a live process's description is reported; a killed owner's may outlast its lock. */
async function readOwner(directory: string): Promise<Owner | null> {
  try {
    const owner = JSON.parse(await fs.readFile(path.join(directory, OWNER_FILE), "utf8")) as
      | {
          readonly [key in keyof Owner]?: unknown;
        }
      | null;
    if (
      typeof owner?.pid !== "number" ||
      !Number.isSafeInteger(owner.pid) ||
      owner.pid <= 0 ||
      !validTime(owner.startedAt) ||
      !validTime(owner.acquiredAt) ||
      typeof owner.executable !== "string" ||
      !isAlive(owner.pid)
    )
      return null;
    return {
      pid: owner.pid,
      startedAt: owner.startedAt,
      acquiredAt: owner.acquiredAt,
      executable: boundedExecutable(owner.executable),
    };
  } catch {
    return null;
  }
}

/** Best effort: the lock, not this description, is the ownership. */
async function describe(directory: string): Promise<void> {
  const owner: Owner = {
    pid: process.pid,
    startedAt: processStartedAt,
    acquiredAt: Date.now(),
    executable: boundedExecutable(process.execPath),
  };
  const pending = path.join(directory, `${OWNER_FILE}.${process.pid}.tmp`);
  try {
    await fs.writeFile(pending, JSON.stringify(owner), { mode: 0o600 });
    await renamePath(pending, path.join(directory, OWNER_FILE));
  } catch {
    await fs.rm(pending, { force: true }).catch(() => undefined);
    await fs.rm(path.join(directory, OWNER_FILE), { force: true }).catch(() => undefined);
  }
}

async function busy(home: string, directory: string): Promise<RuntimeHomeLeaseError> {
  const owner = await readOwner(directory);
  if (owner === null)
    return new RuntimeHomeLeaseError({
      message: `Execution writer ownership is changing in runtime home ${JSON.stringify(home)}.`,
      retryable: true,
    });
  const startedAt = new Date(owner.startedAt).toISOString();
  const heldMs = Math.max(0, Math.floor(Date.now() - owner.acquiredAt));
  return new RuntimeHomeLeaseError({
    message:
      `Another execution writer owns runtime home ${JSON.stringify(home)} ` +
      `(pid ${owner.pid}, started ${startedAt}, ` +
      `executable: ${JSON.stringify(owner.executable)} [Agent Runtime], held ${heldMs}ms).`,
    conflict: { pid: owner.pid, startedAt, executable: owner.executable, heldMs },
    retryable: true,
  });
}

async function acquireLock(home: string): Promise<Held> {
  const directory = path.join(home, LOCK_DIRECTORY);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  let database: DatabaseSync;
  try {
    database = lock(path.join(directory, "lock"));
  } catch (error) {
    if (isBusy(error)) throw await busy(home, directory);
    throw error;
  }
  await describe(directory);
  return { database, directory };
}

async function release({ database, directory }: Held): Promise<void> {
  // Withdraw the description first, so nobody reads it once the lock is free.
  await fs.rm(path.join(directory, OWNER_FILE), { force: true }).catch(() => undefined);
  database.close();
}

/** Acquired before SQLite opens the execution store or any provider starts. */
export const acquire = (home: string) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: () => acquireLock(home),
      catch: (cause) =>
        cause instanceof RuntimeHomeLeaseError
          ? cause
          : new RuntimeHomeLeaseError({
              message:
                `Could not acquire execution writer ownership in ${JSON.stringify(home)}.` +
                (cause instanceof Error ? ` ${cause.message}` : ""),
              retryable: false,
            }),
    }),
    (held) => Effect.promise(() => release(held)),
  ).pipe(
    // Retry contention in place, so a writer that is just exiting can hand over.
    Effect.retry(
      Schedule.max([Schedule.exponential("100 millis"), Schedule.recurs(5)]).pipe(
        Schedule.setInputType<RuntimeHomeLeaseError>(),
        Schedule.while(({ input }) => input.retryable),
      ),
    ),
    Effect.asVoid,
  );
