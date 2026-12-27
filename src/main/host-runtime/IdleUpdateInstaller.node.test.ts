import { join } from "node:path";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import type { AppUpdateSettings, AppUpdateStatus } from "../../shared/types";
import { MainConfig } from "../app/MainConfig";
import { ElectronDesktop } from "../platform/electron/ElectronDesktop";
import { AppUpdateRuntime } from "./AppUpdateRuntime";
import { installUpdatesWhenIdle } from "./IdleUpdateInstaller";

const NODEX_HOME = "/home";
const ATTEMPT = join(NODEX_HOME, "updates", "idle-install.json");

const harness = (input: { readonly attemptFrom?: string } = {}) => {
  const files = new Map<string, string>();
  if (input.attemptFrom) files.set(ATTEMPT, JSON.stringify({ from: input.attemptFrom }));
  const power = new Map<string, Effect.Effect<void>>();
  const state = {
    blockers: [] as string[],
    enabled: true,
    idleMinutes: 60,
    installs: 0,
    installStarts: true,
    status: "downloaded" as AppUpdateStatus["status"],
  };
  const services = Layer.mergeAll(
    Layer.succeed(MainConfig, { nodexHome: NODEX_HOME } as unknown as MainConfig["Service"]),
    Layer.succeed(AppUpdateRuntime, {
      currentStatus: Effect.sync(
        () => ({ status: state.status, supported: true, currentVersion: "1.0.0" }) as never,
      ),
      currentSettings: Effect.sync((): AppUpdateSettings => ({
        automaticChecksEnabled: true,
        installWhenIdle: state.enabled,
        channel: "stable",
      })),
      install: Effect.sync(() => {
        state.installs += 1;
        return state.installStarts;
      }),
    } as unknown as AppUpdateRuntime["Service"]),
    Layer.succeed(ElectronDesktop, {
      systemIdleMillis: Effect.sync(() => state.idleMinutes * 60_000),
      onPowerEvent: (event: string, handler: Effect.Effect<void>) =>
        Effect.sync(() => void power.set(event, handler)),
    } as unknown as ElectronDesktop["Service"]),
    FileSystem.layerNoop({
      makeDirectory: () => Effect.void,
      readFileString: (path) => {
        const content = files.get(path);
        return content === undefined
          ? FileSystem.makeNoop({}).readFileString(path)
          : Effect.succeed(content);
      },
      remove: (path) => Effect.sync(() => void files.delete(path)),
      writeFileString: (path, content) => Effect.sync(() => void files.set(path, content)),
    }),
  );
  return {
    files,
    power,
    state,
    start: installUpdatesWhenIdle(Effect.sync(() => state.blockers)).pipe(Effect.provide(services)),
  };
};

it.effect("installs once the computer is idle and nothing would be interrupted", () =>
  Effect.gen(function* () {
    const { files, start, state } = harness();
    yield* start;
    const installsAfter = (change: Partial<typeof state>) =>
      Effect.sync(() => Object.assign(state, change)).pipe(
        Effect.andThen(TestClock.adjust("1 minute")),
        Effect.andThen(Effect.sync(() => state.installs)),
      );

    assert.strictEqual(yield* installsAfter({ enabled: false }), 0);
    assert.strictEqual(yield* installsAfter({ enabled: true, idleMinutes: 59 }), 0);
    assert.strictEqual(yield* installsAfter({ idleMinutes: 60, status: "downloading" }), 0);
    assert.strictEqual(yield* installsAfter({ status: "downloaded", blockers: ["agents"] }), 0);
    assert.strictEqual(files.size, 0);
    assert.strictEqual(yield* installsAfter({ blockers: [] }), 1);
    assert.deepEqual([...files.keys()], [ATTEMPT]);
  }),
);

it.effect("repeats a failed attempt only after someone used the computer", () =>
  Effect.gen(function* () {
    const { files, start, state } = harness();
    state.installStarts = false;
    yield* start;
    yield* TestClock.adjust("30 minutes");
    assert.strictEqual(state.installs, 1);
    assert.strictEqual(files.size, 0);

    state.idleMinutes = 0;
    yield* TestClock.adjust("1 minute");
    state.idleMinutes = 60;
    yield* TestClock.adjust("1 minute");
    assert.strictEqual(state.installs, 2);
  }),
);

it.effect("does not restart again after coming back on the same version", () =>
  Effect.gen(function* () {
    const same = harness({ attemptFrom: "1.0.0" });
    const newer = harness({ attemptFrom: "0.9.0" });
    yield* same.start;
    yield* newer.start;
    assert.strictEqual(same.files.size, 0);
    yield* TestClock.adjust("30 minutes");
    assert.strictEqual(same.state.installs, 0);
    assert.strictEqual(newer.state.installs, 1);
  }),
);

it.effect("waits a full interval after the computer wakes", () =>
  Effect.gen(function* () {
    const { power, start, state } = harness();
    yield* start;
    yield* power.get("suspend")!;
    yield* TestClock.adjust("1 hour");
    assert.strictEqual(state.installs, 0);
    yield* power.get("resume")!;
    yield* TestClock.adjust("59 seconds");
    assert.strictEqual(state.installs, 0);
    yield* TestClock.adjust("1 second");
    assert.strictEqual(state.installs, 1);
  }),
);
