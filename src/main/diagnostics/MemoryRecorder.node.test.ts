import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { CoreSessionAccess } from "../core-runtime/CoreAuthority";
import { ElectronProcesses } from "../platform/electron/ElectronProcesses";
import { ElectronWindowHost } from "../platform/electron/ElectronWindowHost";
import { ProcessTelemetry, ProcessTelemetryError } from "../platform/node/ProcessTelemetry";
import { layer } from "./MemoryRecorder";
import type { memoryReading } from "./memory-reading";

const harness = () => {
  const state = { focused: true, tableReadable: true };
  const readings: ReturnType<typeof memoryReading>[] = [];
  const services = Layer.mergeAll(
    Layer.succeed(CoreSessionAccess, {
      use: () => Effect.succeed({ pid: 50 }),
    } as unknown as CoreSessionAccess["Service"]),
    Layer.succeed(
      ElectronProcesses,
      ElectronProcesses.of({
        list: Effect.succeed([{ pid: 11, kind: "renderer" }]),
        renderers: Effect.succeed([
          { content: "browser", pages: 1, rssKb: 100 * 1024 },
          { content: "window", pages: 1, rssKb: 900 * 1024 },
        ]),
        onGone: () => Effect.void,
      }),
    ),
    Layer.succeed(
      ProcessTelemetry,
      ProcessTelemetry.of({
        sample: ({ groups }) =>
          state.tableReadable
            ? Effect.succeed({
                sampledAtMs: 0,
                groups: groups.map((group) => ({
                  key: group.key,
                  processes: group.key === "work" ? 3 : group.roots.length,
                  cpuPercent: null,
                  rssKb: 2 * 1024,
                  ...(group.largest === undefined
                    ? {}
                    : { largest: [{ name: "codex", processes: 1, rssKb: 3_000 * 1024 }] }),
                })),
              })
            : Effect.fail(new ProcessTelemetryError({ message: "no table" })),
      }),
    ),
    Layer.succeed(ElectronWindowHost, {
      all: Effect.sync(() => [{ isDestroyed: () => false, isFocused: () => state.focused }]),
    } as unknown as ElectronWindowHost["Service"]),
  );
  return {
    readings,
    state,
    recorder: layer((reading) => readings.push(reading)).pipe(Layer.provide(services)),
  };
};

it.effect("records what each part holds, only while a window has the keyboard", () =>
  Effect.gen(function* () {
    const { readings, recorder, state } = harness();
    yield* Effect.gen(function* () {
      yield* TestClock.adjust("1 second");
      assert.strictEqual(readings.length, 1);
      assert.deepInclude(readings[0], {
        largestRenderers: [
          { content: "window", pages: 1, rssMb: 900 },
          { content: "browser", pages: 1, rssMb: 100 },
        ],
        largestWork: [{ name: "codex", processes: 1, rssMb: 3_000 }],
      });
      assert.deepStrictEqual(readings[0]?.processes?.renderer, { processes: 1, rssMb: 2 });

      state.focused = false;
      yield* TestClock.adjust("10 minutes");
      assert.strictEqual(readings.length, 1);

      state.focused = true;
      yield* TestClock.adjust("30 seconds");
      assert.strictEqual(readings.length, 2);
    }).pipe(Effect.provide(recorder));
  }),
);

it.effect("still records Main and the windows when the process table cannot be read", () =>
  Effect.gen(function* () {
    const { readings, recorder, state } = harness();
    state.tableReadable = false;
    yield* TestClock.adjust("1 second").pipe(Effect.provide(recorder));
    assert.strictEqual(readings.length, 1);
    assert.isNull(readings[0]?.processes);
    assert.isAbove(readings[0]?.mainMemory.rssMb ?? 0, 0);
    assert.strictEqual(readings[0]?.largestRenderers.length, 2);
  }),
);
