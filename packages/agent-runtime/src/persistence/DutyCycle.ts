import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

const SLICE_NANOS = 25_000_000n;
const FOREGROUND_SHARE = 9;

/**
 * A rest to take between small writes. It keeps background work at 10% duty on the writer,
 * including pages that exceed their slice.
 */
export const makeDutyCycle = Effect.gen(function* () {
  let sliceStarted = yield* Clock.monotonicTimeNanos;
  return Effect.gen(function* () {
    const elapsed = (yield* Clock.monotonicTimeNanos) - sliceStarted;
    if (elapsed < SLICE_NANOS) return;
    yield* Effect.sleep((Number(elapsed) / 1_000_000) * FOREGROUND_SHARE);
    sliceStarted = yield* Clock.monotonicTimeNanos;
  });
});
