import { it } from "@effect/vitest";
import { runSteadyGate, STEADY_REASONING_BYTES } from "./StreamSteadyWork.testkit.ts";

// oxlint-disable-next-line nodex/no-explicit-test-timeout -- 159 s of virtual provider frames cross the Adapter one tick at a time.
it.effect(
  "persists and encodes each streamed suffix once per path",
  () => runSteadyGate(STEADY_REASONING_BYTES),
  { timeout: 600_000 },
);
