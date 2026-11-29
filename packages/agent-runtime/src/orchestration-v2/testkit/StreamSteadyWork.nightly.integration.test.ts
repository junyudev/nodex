import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { runSteadyGate, STEADY_REASONING_BYTES } from "./StreamSteadyWork.testkit.ts";

// oxlint-disable-next-line nodex/no-explicit-test-timeout -- the longer replay drives the same Adapter at 1 KiB/s in virtual time.
it.effect(
  "grows durable bytes by at most five times for four times as much reasoning",
  () =>
    Effect.gen(function* () {
      const short = yield* runSteadyGate(STEADY_REASONING_BYTES);
      const long = yield* runSteadyGate(4 * STEADY_REASONING_BYTES);
      assert.isAtMost(long.eventBytes, short.eventBytes * 5);
      assert.isAtMost(long.projectionBytes, short.projectionBytes * 5);
    }),
  { timeout: 600_000 },
);
