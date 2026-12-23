import * as Effect from "effect/Effect";

import { ASYNC_WAIT_TIMEOUT_MS } from "./testTimeouts.ts";

/**
 * Waits until the code under test reaches a state. The deadline is real time, whatever clock the
 * test runs on: what is awaited can read files or start processes, which finish on their own time,
 * so counting yields instead would fail whenever the computer is busy.
 */
export const awaitUntil = (predicate: () => boolean, label: string): Effect.Effect<void> =>
  Effect.gen(function* () {
    const deadline = performance.now() + ASYNC_WAIT_TIMEOUT_MS;
    while (!predicate()) {
      if (performance.now() > deadline) return yield* Effect.die(`Timed out waiting for ${label}.`);
      yield* Effect.yieldNow;
    }
  });
