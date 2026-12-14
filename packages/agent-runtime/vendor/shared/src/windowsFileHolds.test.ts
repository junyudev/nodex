import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as PlatformError from "effect/PlatformError";
import * as TestClock from "effect/testing/TestClock";

import { isWindowsFileHold, outlastWindowsFileHolds } from "./windowsFileHolds.ts";

const failure = (_tag: PlatformError.SystemErrorTag, code: string) =>
  PlatformError.systemError({
    _tag,
    module: "FileSystem",
    method: "rename",
    cause: Object.assign(new Error(code), { code }),
  });

/** Fails with `error` the first `holds` times, then succeeds; counts every attempt. */
const heldFor = (holds: number, error: PlatformError.PlatformError) => {
  let attempts = 0;
  const effect = Effect.suspend(() => {
    attempts += 1;
    return attempts <= holds ? Effect.fail(error) : Effect.succeed("renamed");
  });
  return { effect, attempts: () => attempts };
};

it("tells a Windows file hold from a real failure", () => {
  for (const code of ["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"]) {
    assert.isTrue(isWindowsFileHold(Object.assign(new Error(code), { code }), "win32"), code);
    assert.isFalse(isWindowsFileHold(Object.assign(new Error(code), { code }), "darwin"), code);
  }
  assert.isFalse(isWindowsFileHold(Object.assign(new Error("ENOENT"), { code: "ENOENT" }), "win32"));
  // A PlatformError carries the Node error, including codes its tags do not name.
  assert.isTrue(isWindowsFileHold(failure("Unknown", "ENOTEMPTY"), "win32"));
  assert.isFalse(isWindowsFileHold(failure("NotFound", "ENOENT"), "win32"));
  assert.isTrue(
    isWindowsFileHold(
      PlatformError.systemError({ _tag: "Busy", module: "FileSystem", method: "rename" }),
      "win32",
    ),
  );
});

it.effect("waits out a Windows hold and returns once the path is free", () =>
  Effect.gen(function* () {
    const held = heldFor(3, failure("Busy", "EBUSY"));
    const fiber = yield* held.effect.pipe(outlastWindowsFileHolds("win32"), Effect.forkChild);
    yield* TestClock.adjust("1 second");
    assert.strictEqual(yield* Fiber.join(fiber), "renamed");
    assert.strictEqual(held.attempts(), 4);
  }),
);

it.effect("fails at once on a real failure or off Windows", () =>
  Effect.gen(function* () {
    const missing = heldFor(1, failure("NotFound", "ENOENT"));
    const missingExit = yield* missing.effect.pipe(outlastWindowsFileHolds("win32"), Effect.exit);
    assert.isTrue(Exit.isFailure(missingExit));
    assert.strictEqual(missing.attempts(), 1);

    const busy = heldFor(1, failure("Busy", "EBUSY"));
    const busyExit = yield* busy.effect.pipe(outlastWindowsFileHolds("linux"), Effect.exit);
    assert.isTrue(Exit.isFailure(busyExit));
    assert.strictEqual(busy.attempts(), 1);
  }),
);
