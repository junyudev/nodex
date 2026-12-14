// @effect-diagnostics nodeBuiltinImport:off
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as Effect from "effect/Effect";
import { acquire } from "./RuntimeHomeLease.ts";

it.live("takes over a free lock whatever description a previous writer left behind", () =>
  Effect.gen(function* () {
    const home = yield* Effect.acquireRelease(
      Effect.promise(() => fs.mkdtemp(path.join(os.tmpdir(), "nodex-writer-takeover-"))),
      (directory) => Effect.promise(() => fs.rm(directory, { recursive: true, force: true })),
    );
    const lock = path.join(home, ".writer.lock");
    const ownerPath = path.join(lock, "owner.json");
    const mode = (file: string) =>
      Effect.promise(() => fs.stat(file)).pipe(Effect.map((stat) => stat.mode & 0o777));
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* acquire(home);
        expect(yield* mode(lock)).toBe(0o700);
        expect(yield* mode(ownerPath)).toBe(0o600);
      }),
    );
    // A killed writer's lock is gone with its process; its description and claims are not.
    yield* Effect.promise(async () => {
      await fs.mkdir(path.join(lock, ".recovering"));
      await fs.writeFile(ownerPath, "{}");
    });
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* acquire(home);
        expect(
          JSON.parse(yield* Effect.promise(() => fs.readFile(ownerPath, "utf8"))),
        ).toMatchObject({ pid: process.pid, executable: process.execPath });
      }),
    );
    // Release withdraws the description and keeps the lock file a contender may hold open.
    expect(yield* Effect.promise(() => fs.readdir(lock))).toEqual(expect.arrayContaining(["lock"]));
    expect(yield* Effect.promise(() => fs.readdir(lock))).not.toContain("owner.json");
  }),
);

it.effect("retries a live writer, then names it", () =>
  Effect.gen(function* () {
    const home = yield* Effect.acquireRelease(
      Effect.promise(() => fs.mkdtemp(path.join(os.tmpdir(), "nodex-writer-conflict-"))),
      (directory) => Effect.promise(() => fs.rm(directory, { recursive: true, force: true })),
    );
    yield* acquire(home);
    const delays: number[] = [];
    const clock = yield* Clock.Clock;
    const error = yield* Effect.scoped(acquire(home)).pipe(
      Effect.provideService(Clock.Clock, {
        ...clock,
        sleep: (delay) =>
          Effect.sync(() => {
            delays.push(Duration.toMillis(delay));
          }),
      }),
      Effect.flip,
    );
    expect(delays).toEqual([100, 200, 400, 800, 1600]);
    expect(error.conflict).toMatchObject({
      pid: process.pid,
      startedAt: expect.stringMatching(/^[0-9]{4}-/u),
      executable: process.execPath,
      heldMs: expect.any(Number),
    });
    expect(error.message).toContain(home);
    expect(error.message).toContain("Agent Runtime");
  }),
);

it.effect("acquires the lease when the previous writer releases it during backoff", () =>
  Effect.gen(function* () {
    const home = yield* Effect.acquireRelease(
      Effect.promise(() => fs.mkdtemp(path.join(os.tmpdir(), "nodex-writer-restart-"))),
      (directory) => Effect.promise(() => fs.rm(directory, { recursive: true, force: true })),
    );
    const previous = yield* Scope.fork(yield* Effect.scope);
    yield* acquire(home).pipe(Effect.provideService(Scope.Scope, previous));
    const ownerPath = path.join(home, ".writer.lock", "owner.json");
    const read = () => Effect.promise(() => fs.readFile(ownerPath, "utf8"));
    const previousOwner = yield* read();

    const clock = yield* Clock.Clock;
    yield* acquire(home).pipe(
      Effect.provideService(Clock.Clock, {
        ...clock,
        sleep: () => Scope.close(previous, Exit.void),
      }),
    );
    expect(yield* read()).not.toBe(previousOwner);
  }),
);
