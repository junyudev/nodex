import { basename } from "node:path";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { replaceFile } from "./platform/node/filesystem-durability";

const FIRST_RETRY_MS = 1_000;
const LONGEST_RETRY_MS = 60_000;

export class DurableFileError extends Schema.TaggedError<DurableFileError>()("DurableFileError", {
  operation: Schema.Literals(["read", "change", "save", "remove"]),
  cause: Schema.Defect(),
}) {}

const failed = (operation: DurableFileError["operation"]) => (cause: unknown) =>
  new DurableFileError({ operation, cause });

const setAsidePath = (filePath: string) => `${filePath}.corrupt`;

/**
 * Reads what a file holds, or starts with `empty` when there is no file. A file nobody can read or
 * understand is set aside under another name, where it replaces the copy before it, so that the
 * next save does not destroy it.
 */
export const readDurableFile = <A>(
  fs: FileSystem.FileSystem,
  filePath: string,
  options: {
    readonly empty: () => A;
    /** Throws when it cannot make sense of the contents. */
    readonly decode: (contents: string) => A;
  },
): Effect.Effect<A, DurableFileError> =>
  fs.readFileString(filePath).pipe(
    Effect.flatMap((contents) => Effect.try(() => options.decode(contents))),
    Effect.catchReason("PlatformError", "NotFound", () => Effect.sync(options.empty)),
    Effect.catch((cause) =>
      fs
        .rename(filePath, setAsidePath(filePath))
        .pipe(
          Effect.mapError(failed("read")),
          Effect.andThen(
            Effect.logWarning("Set aside a file that could not be read").pipe(
              Effect.annotateLogs({ file: basename(filePath), cause }),
            ),
          ),
          Effect.andThen(Effect.sync(options.empty)),
        ),
    ),
  );

/**
 * Runs `save` some time after something changed, so that nobody waits for the disk and changes in
 * quick succession share one write. The returned function asks for a save within the given time; a
 * save that is due sooner takes the request along. One that fails is repeated with growing pauses,
 * and whatever still waits when the scope closes is saved then.
 */
export const makeDeferredSave = Effect.fnUntraced(function* <E>(
  name: string,
  save: Effect.Effect<void, E>,
): Effect.fn.Return<(delay: Duration.Input) => Effect.Effect<void>, never, Scope.Scope> {
  const clock = yield* Clock.Clock;
  /** When the waiting save is due; nothing waits while this is null. */
  let dueAt: number | null = null;
  let failures = 0;

  const run: Effect.Effect<void> = Effect.suspend(() => {
    dueAt = null;
    return save;
  }).pipe(
    Effect.matchCauseEffect({
      onSuccess: () =>
        Effect.sync(() => {
          failures = 0;
        }),
      onFailure: (cause) => {
        const again = within(Math.min(FIRST_RETRY_MS * 2 ** failures, LONGEST_RETRY_MS));
        failures += 1;
        if (failures > 1) return again;
        return Effect.logWarning("Could not save changes; trying again").pipe(
          Effect.annotateLogs({ file: name, cause }),
          Effect.andThen(again),
        );
      },
    }),
    // A scope that closes meanwhile waits for the save instead of cutting it off.
    Effect.uninterruptible,
  );

  // Added before the timer, so it runs after the timer has stopped and its last save has ended.
  yield* Effect.addFinalizer(() => (dueAt === null ? Effect.void : run));
  const startTimer = yield* FiberHandle.makeRuntime<never, never, void>();

  const within = (delay: Duration.Input) =>
    Effect.sync(() => {
      const at = clock.currentTimeMillisUnsafe() + Duration.toMillis(delay);
      if (dueAt !== null && dueAt <= at) return;
      dueAt = at;
      startTimer(
        Effect.sleep(delay).pipe(
          // The handle has to hold this timer before its save can fail and ask for the next one.
          Effect.andThen(Effect.yieldNow),
          Effect.andThen(run),
        ),
      );
    });
  return within;
});

/** One immutable value and the file that keeps it across runs. */
export interface DurableFile<A> {
  /** What the file is meant to hold now, also for a caller that cannot wait. */
  readonly current: () => A;
  /**
   * Makes a change once it is saved, for something a person decided: when the save fails, nothing
   * has changed and the caller hears why.
   */
  readonly commit: (update: (current: A) => A) => Effect.Effect<A, DurableFileError>;
  /** Commits a removal that must leave no trace, so a copy that was set aside goes as well. */
  readonly erase: (update: (current: A) => A) => Effect.Effect<A, DurableFileError>;
  /**
   * Makes a change at once and saves it within `delay`, for something that happened by itself or
   * has to keep up with a person's hand.
   */
  readonly change: (update: (current: A) => A, delay: Duration.Input) => Effect.Effect<void>;
}

/** Opens a file that is always written whole, so a crash leaves the old contents or the new. */
export const makeDurableFile = Effect.fnUntraced(function* <A>(options: {
  readonly filePath: string;
  readonly empty: () => A;
  /** Throws when the contents are not what `encode` wrote. */
  readonly decode: (contents: string) => A;
  readonly encode: (value: A) => string;
}): Effect.fn.Return<DurableFile<A>, DurableFileError, FileSystem.FileSystem | Scope.Scope> {
  const fs = yield* FileSystem.FileSystem;
  const writing = yield* Semaphore.make(1);
  let value = yield* readDurableFile(fs, options.filePath, options);
  /** What the file holds. */
  let saved = value;

  const write = (next: A): Effect.Effect<void, DurableFileError> => {
    if (next === saved) return Effect.void;
    return Effect.try(() => options.encode(next)).pipe(
      Effect.flatMap((contents) => replaceFile(fs, options.filePath, contents)),
      Effect.mapError(failed("save")),
      Effect.andThen(
        Effect.sync(() => {
          saved = next;
        }),
      ),
    );
  };
  const saveWithin = yield* makeDeferredSave(
    basename(options.filePath),
    writing.withPermits(1)(Effect.suspend(() => write(value))),
  );

  const commit: DurableFile<A>["commit"] = (update) =>
    writing.withPermits(1)(
      Effect.gen(function* () {
        const before = value;
        const next = yield* Effect.try({ try: () => update(before), catch: failed("change") });
        yield* write(next);
        // What changed by itself while the file was being written stays changed.
        value = value === before ? next : update(value);
        return value;
      }).pipe(Effect.uninterruptible),
    );
  return {
    current: () => value,
    commit,
    erase: (update) =>
      commit(update).pipe(
        Effect.tap(() =>
          fs
            .remove(setAsidePath(options.filePath), { force: true })
            .pipe(Effect.mapError(failed("remove"))),
        ),
      ),
    change: (update, delay) =>
      Effect.suspend(() => {
        const next = update(value);
        if (next === value) return Effect.void;
        value = next;
        return saveWithin(delay);
      }),
  };
});
