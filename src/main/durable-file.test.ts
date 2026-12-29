import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as PlatformError from "effect/PlatformError";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { makeDurableFile } from "./durable-file";

const FILE = "/profile/notes.json";

/** A disk in memory: saves take no time unless held, and can be refused. */
const makeDisk = (initial?: string) => {
  const files = new Map<string, string>(initial === undefined ? [] : [[FILE, initial]]);
  const saves: string[] = [];
  let refusals = 0;
  let hold: Effect.Effect<void> = Effect.void;
  const fail = (method: string, path: string, tag: "NotFound" | "PermissionDenied") =>
    Effect.fail(
      PlatformError.systemError({
        _tag: tag,
        module: "FileSystem",
        method,
        pathOrDescriptor: path,
      }),
    );
  const fs = FileSystem.makeNoop({
    makeDirectory: () => Effect.void,
    open: (path) =>
      Effect.succeed({
        sync: Effect.void,
        writeAll: (contents: Uint8Array) =>
          Effect.sync(() => void files.set(path, new TextDecoder().decode(contents))),
      } as unknown as FileSystem.File),
    readFileString: (path) => {
      const contents = files.get(path);
      return contents === undefined
        ? fail("readFileString", path, "NotFound")
        : Effect.succeed(contents);
    },
    remove: (path) => Effect.sync(() => void files.delete(path)),
    rename: (from, to) =>
      Effect.suspend(() => {
        if (to === FILE && refusals > 0) {
          refusals -= 1;
          return fail("rename", to, "PermissionDenied");
        }
        return hold.pipe(
          Effect.andThen(
            Effect.sync(() => {
              const contents = files.get(from)!;
              files.delete(from);
              files.set(to, contents);
              if (to === FILE) saves.push(contents);
            }),
          ),
        );
      }),
  });
  return {
    files,
    saves,
    refuse: (times: number) => {
      refusals = times;
    },
    holdUntil: (released: Effect.Effect<void>) => {
      hold = released;
    },
    /** One run of Nodex on this disk; quitting it closes its scope. */
    open: Effect.gen(function* () {
      const scope = yield* Scope.make();
      const file = yield* makeDurableFile<readonly string[]>({
        filePath: FILE,
        empty: () => [],
        decode: (contents) => {
          const notes: unknown = JSON.parse(contents);
          if (!Array.isArray(notes)) throw new TypeError("Not a list of notes");
          return notes;
        },
        encode: (notes) => JSON.stringify(notes),
      }).pipe(Scope.provide(scope), Effect.provideService(FileSystem.FileSystem, fs));
      return {
        ...file,
        note: (text: string, delay: string | number) =>
          file.change((notes) => [...notes, text], delay as "1 second"),
        quit: Scope.close(scope, Exit.void),
      };
    }),
  };
};

describe("durable-file", () => {
  it.effect("shares one save among changes until the first of them is due", () =>
    Effect.gen(function* () {
      const disk = makeDisk();
      const file = yield* disk.open;
      yield* file.note("a", "1 minute");
      yield* TestClock.adjust("30 seconds");
      yield* file.note("b", "1 minute");
      assert.deepEqual(file.current(), ["a", "b"]);
      assert.isEmpty(disk.saves);

      yield* file.note("c", "2 seconds");
      yield* TestClock.adjust("2 seconds");
      assert.deepEqual(disk.saves, ['["a","b","c"]']);

      // Nothing has changed since, so neither the later request nor quitting saves again.
      yield* TestClock.adjust("5 minutes");
      yield* file.quit;
      assert.lengthOf(disk.saves, 1);
    }),
  );

  it.effect("repeats a save the system refuses, with growing pauses", () =>
    Effect.gen(function* () {
      const disk = makeDisk();
      const file = yield* disk.open;
      disk.refuse(3);
      yield* file.note("a", 0);
      yield* TestClock.adjust(0);
      yield* TestClock.adjust("1 second");
      yield* TestClock.adjust("2 seconds");
      yield* file.note("b", "1 hour");
      yield* TestClock.adjust("3 seconds");
      assert.isEmpty(disk.saves);
      yield* TestClock.adjust("1 second");
      assert.deepEqual(disk.saves, ['["a","b"]']);
      assert.deepEqual([...disk.files.keys()], [FILE]);
    }),
  );

  it.effect("saves what still waits when Nodex quits, also after a refusal", () =>
    Effect.gen(function* () {
      const disk = makeDisk();
      const file = yield* disk.open;
      yield* file.note("a", "1 minute");
      yield* file.quit;
      assert.deepEqual(disk.saves, ['["a"]']);

      const next = yield* disk.open;
      disk.refuse(1);
      yield* next.note("b", 0);
      yield* TestClock.adjust(0);
      yield* next.quit;
      assert.deepEqual((yield* disk.open).current(), ["a", "b"]);
    }),
  );

  it.effect("waits for a save that is under way when Nodex quits", () =>
    Effect.gen(function* () {
      const disk = makeDisk();
      const file = yield* disk.open;
      const release = yield* Deferred.make<void>();
      disk.holdUntil(Deferred.await(release));
      yield* file.note("a", 0);
      yield* TestClock.adjust(0);
      yield* file.note("b", "1 minute");
      const quitting = yield* Effect.forkChild(file.quit);
      yield* Effect.yieldNow;
      assert.isEmpty(disk.saves);
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(quitting);
      assert.deepEqual(disk.saves, ['["a"]', '["a","b"]']);
    }),
  );

  it.effect("commits a decision only once it is saved, and keeps what changed meanwhile", () =>
    Effect.gen(function* () {
      const disk = makeDisk('["old"]');
      const file = yield* disk.open;
      disk.refuse(1);
      const refused = yield* Effect.flip(file.commit(() => []));
      assert.strictEqual(refused.operation, "save");
      assert.deepEqual(file.current(), ["old"]);

      const release = yield* Deferred.make<void>();
      disk.holdUntil(Deferred.await(release));
      const committing = yield* Effect.forkChild(
        file.commit((notes) => notes.filter((note) => note !== "old")),
      );
      yield* Effect.yieldNow;
      yield* file.note("new", "1 minute");
      assert.deepEqual(file.current(), ["old", "new"]);
      yield* Deferred.succeed(release, undefined);
      assert.deepEqual(yield* Fiber.join(committing), ["new"]);
      yield* file.quit;
      assert.deepEqual(disk.saves, ["[]", '["new"]']);
    }),
  );

  it.effect("sets aside a file it cannot read, until something is erased for good", () =>
    Effect.gen(function* () {
      const disk = makeDisk('{"private":"note"}');
      const file = yield* disk.open;
      assert.deepEqual(file.current(), []);
      yield* file.commit(() => ["kept", "gone"]);
      assert.strictEqual(disk.files.get(`${FILE}.corrupt`), '{"private":"note"}');

      yield* file.erase((notes) => notes.filter((note) => note !== "gone"));
      assert.deepEqual([...disk.files], [[FILE, '["kept"]']]);
    }),
  );
});
