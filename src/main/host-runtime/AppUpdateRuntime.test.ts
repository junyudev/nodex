import * as Stream from "effect/Stream";
import { assert, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import type * as TestClock from "effect/testing/TestClock";
import type { AppUpdateSettings, AppUpdateStatus } from "../../shared/types";
import type { AppComponentUpdate } from "../app-components/AppComponentPrefetch";
import { parseSparkleNativeEvent } from "../sparkle-native-binding";
import { testLayer as mainConfigLayer } from "../app/MainConfig";
import { layer as callbackRuntimeLayer } from "../app/ScopedCallbackRuntime";
import type { AppUpdaterCheckKind, AppUpdaterEvent, AppUpdaterPlatform } from "../app-updater";
import { ElectronApp } from "../platform/electron/ElectronApp";
import { ElectronDesktop } from "../platform/electron/ElectronDesktop";
import { ElectronWindowHost } from "../platform/electron/ElectronWindowHost";
import {
  ApplicationSettings,
  type ApplicationSettingsSnapshot,
} from "../settings/ApplicationSettings";
import { reduceAppUpdateStatus } from "./AppUpdatePolicy";
import { AppUpdateRuntime, layer } from "./AppUpdateRuntime";

class FakeUpdaterPlatform implements AppUpdaterPlatform {
  readonly checkKinds: AppUpdaterCheckKind[] = [];
  acquireCount = 0;
  failAcquire = false;
  installCount = 0;
  releaseCount = 0;
  private listener: ((event: AppUpdaterEvent) => void) | null = null;
  private channel: AppUpdateSettings["channel"] = "stable";

  getChannel(): AppUpdateSettings["channel"] {
    return this.channel;
  }

  acquire(channel: AppUpdateSettings["channel"], listener: (event: AppUpdaterEvent) => void) {
    this.acquireCount += 1;
    if (this.failAcquire) throw new Error("native updater unavailable");
    this.channel = channel;
    this.listener = listener;
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        this.releaseCount += 1;
        this.listener = null;
      },
      session: {
        check: (kind: AppUpdaterCheckKind) => this.checkKinds.push(kind),
        installDownloadedUpdate: () => {
          this.installCount += 1;
        },
        setChannel: (nextChannel: AppUpdateSettings["channel"]) => {
          this.channel = nextChannel;
        },
      },
    };
  }

  emit(event: AppUpdaterEvent): void {
    this.listener?.(event);
  }
}

const waitUntil = (label: string, predicate: () => boolean): Effect.Effect<void> =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (predicate()) return;
      yield* Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)));
    }
    return yield* Effect.die(new Error(`Timed out waiting for ${label}`));
  });

const buildHarness = (input: {
  readonly inApplicationsFolder?: boolean;
  readonly isPackaged?: boolean;
  readonly appBuildVersion?: string;
  readonly platform?: NodeJS.Platform;
  readonly updater?: FakeUpdaterPlatform | null;
}) =>
  Effect.gen(function* () {
    const updater = "updater" in input ? (input.updater ?? null) : new FakeUpdaterPlatform();
    const broadcasts: AppUpdateStatus[] = [];
    const prefetches: AppComponentUpdate[] = [];
    let persistedSettings: AppUpdateSettings = {
      automaticChecksEnabled: true,
      installWhenIdle: false,
      channel: "stable",
    };
    const window = {
      id: 1,
      isDestroyed: () => false,
      webContents: {
        id: 2,
        isDestroyed: () => false,
        send: (_channel: string, status: AppUpdateStatus) => broadcasts.push(status),
      },
    };
    const app = ElectronApp.of({
      isInApplicationsFolder: Effect.succeed(input.inApplicationsFolder ?? true),
    } as ElectronApp["Service"]);
    const windows = ElectronWindowHost.of({
      all: Effect.succeed([window] as never),
    } as unknown as ElectronWindowHost["Service"]);
    const powerEvents = new Map<string, Effect.Effect<void>>();
    const desktop = ElectronDesktop.of({
      onPowerEvent: (event: string, handler: Effect.Effect<void>) =>
        Effect.sync(() => {
          powerEvents.set(event, handler);
        }),
    } as unknown as ElectronDesktop["Service"]);
    const scope = yield* Scope.make();
    const settings = ApplicationSettings.of({
      miniSettingsChanges: Stream.empty,
      miniVisibilityChanges: Stream.empty,
      terminalShellSettingsChanges: Stream.empty,
      modelPolicyChanges: Stream.never,
      usageMeterSettingsChanges: Stream.empty,
      composerPredictionSettingsChanges: Stream.empty,
      inboxSettingsChanges: Stream.empty,
      snoozeOptionsChanges: Stream.empty,
      threadNotificationSettingsChanges: Stream.never,
      telemetrySettingsChanges: Stream.empty,
      linkOpeningSettingsChanges: Stream.empty,
      fetchLinkFavicons: Effect.succeed(true),
      linkFaviconSettingsChanges: Stream.empty,
      acpLaunchConfiguration: () => Effect.die("Unused ACP launch configuration"),
      providerKeySettingsChanges: Stream.empty,
      providerKeySecret: () => Effect.die("Unused API key"),
      agentProfileLaunchConfiguration: () => Effect.die("Unused Agent profile"),
      snapshot: () =>
        Effect.succeed({ appUpdate: persistedSettings } as ApplicationSettingsSnapshot),
      update: (command) => {
        if (command.type === "update-app-update") {
          persistedSettings = { ...persistedSettings, ...command.input };
        }
        return Effect.succeed({ appUpdate: persistedSettings } as ApplicationSettingsSnapshot);
      },
    });
    const context = yield* Layer.buildWithScope(
      layer({
        createUpdaterPlatform: () => updater,
        prefetchUpdate: (update) =>
          Effect.sync(() => {
            prefetches.push(update);
          }),
      }).pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(ElectronApp, app),
            Layer.succeed(ElectronDesktop, desktop),
            Layer.succeed(ElectronWindowHost, windows),
            Layer.succeed(ApplicationSettings, settings),
            mainConfigLayer({
              appVersion: "0.2.1",
              ...(input.appBuildVersion ? { appBuildVersion: input.appBuildVersion } : {}),
              isPackaged: input.isPackaged ?? true,
              platform: input.platform ?? "darwin",
              arch: input.platform === "win32" ? "x64" : "arm64",
            }),
            callbackRuntimeLayer,
          ),
        ),
      ),
      scope,
    );
    const runtime = Context.get(context, AppUpdateRuntime);
    const supported =
      (input.isPackaged ?? true) &&
      ["darwin", "win32"].includes(input.platform ?? "darwin") &&
      (input.platform === "win32" || (input.inApplicationsFolder ?? true)) &&
      updater !== null;
    yield* waitUntil("app updater initialization", () => !supported || updater?.acquireCount === 1);
    const wake = Effect.suspend(
      () => powerEvents.get("resume") ?? Effect.die(new Error("No wake handler")),
    );
    return { broadcasts, prefetches, runtime, scope, updater, wake };
  });

type Harness = Effect.Success<ReturnType<typeof buildHarness>>;

/** Waits for the `count`th check to reach the updater, then answers that Nodex is up to date. */
const finishCheck = (harness: Harness, count: number) =>
  Effect.gen(function* () {
    yield* waitUntil(`check ${count}`, () => harness.updater?.checkKinds.length === count);
    harness.updater?.emit({ type: "up-to-date", version: "0.2.1" });
    yield* waitUntil(
      `check ${count} completion`,
      () => harness.broadcasts.at(-1)?.status === "upToDate",
    );
  });

/** Wall time that also counts the time the computer slept, which timers do not. */
const sleepingClock = (clock: Clock.Clock, slept: { millis: number }): Clock.Clock => {
  const millis = () => clock.currentTimeMillisUnsafe() + slept.millis;
  const nanos = () => clock.currentTimeNanosUnsafe() + BigInt(slept.millis) * 1_000_000n;
  return {
    currentTimeMillisUnsafe: millis,
    currentTimeMillis: Effect.sync(millis),
    currentTimeNanosUnsafe: nanos,
    currentTimeNanos: Effect.sync(nanos),
    monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: clock.monotonicTimeNanos,
    sleep: (duration) => clock.sleep(duration),
  };
};

it.effect("keeps unsupported runtimes offline", () =>
  Effect.gen(function* () {
    const unpackaged = yield* buildHarness({ isPackaged: false, platform: "linux" });
    assert.deepInclude(yield* unpackaged.runtime.currentStatus, {
      currentVersion: "0.2.1",
      status: "unsupported",
      supported: false,
    });
    yield* Scope.close(unpackaged.scope, Exit.void);

    const disabled = yield* buildHarness({ updater: null });
    assert.deepInclude(yield* disabled.runtime.currentStatus, {
      unavailableReason: "disabledBuild",
      status: "unsupported",
    });
    yield* Scope.close(disabled.scope, Exit.void);

    const misplaced = yield* buildHarness({ inApplicationsFolder: false });
    assert.deepInclude(yield* misplaced.runtime.currentStatus, {
      unavailableReason: "outsideApplications",
      status: "unsupported",
    });
    assert.strictEqual(misplaced.updater?.acquireCount, 0);
    yield* Scope.close(misplaced.scope, Exit.void);
  }),
);

it.effect("starts one cadence of automatic checks after application readiness", () =>
  Effect.gen(function* () {
    const harness = yield* buildHarness({});
    yield* harness.runtime.markApplicationReady;
    yield* Effect.all(
      [harness.runtime.startAutomaticChecks, harness.runtime.startAutomaticChecks],
      { concurrency: "unbounded", discard: true },
    );
    yield* finishCheck(harness, 1);
    const clock = (yield* Clock.Clock) as TestClock.TestClock;
    yield* clock.adjust("59 minutes");
    assert.strictEqual(harness.updater?.checkKinds.length, 1);
    yield* clock.adjust("1 minute");
    yield* finishCheck(harness, 2);

    assert.strictEqual(harness.updater?.acquireCount, 1);
    assert.deepEqual(harness.updater?.checkKinds, ["background", "background"]);
    yield* Scope.close(harness.scope, Exit.void);
  }),
);

it.effect("counts time asleep and catches up on a missed check once the network returns", () =>
  Effect.gen(function* () {
    const clock = (yield* Clock.Clock) as TestClock.TestClock;
    const slept = { millis: 0 };
    yield* Effect.gen(function* () {
      const harness = yield* buildHarness({});
      yield* harness.runtime.markApplicationReady;
      yield* finishCheck(harness, 1);

      // A ten-minute nap counts toward the hour, so the next check stays on schedule.
      yield* clock.adjust("20 minutes");
      slept.millis = 10 * 60_000;
      yield* harness.wake;
      yield* clock.adjust("29 minutes");
      assert.strictEqual(harness.updater?.checkKinds.length, 1);
      yield* clock.adjust("1 minute");
      yield* finishCheck(harness, 2);

      // A night asleep makes a check due; it waits for the network to come back first.
      slept.millis += 8 * 60 * 60_000;
      yield* harness.wake;
      yield* clock.adjust("29 seconds");
      assert.strictEqual(harness.updater?.checkKinds.length, 2);
      yield* clock.adjust("1 second");
      yield* finishCheck(harness, 3);

      // Disabled checks stop the cadence, and a wake does not restart it.
      yield* harness.runtime.updateSettings({ automaticChecksEnabled: false });
      yield* harness.wake;
      yield* clock.adjust("2 hours");
      assert.strictEqual(harness.updater?.checkKinds.length, 3);
      yield* Scope.close(harness.scope, Exit.void);
    }).pipe(Effect.provideService(Clock.Clock, sleepingClock(clock, slept)));
  }),
);

it.effect("tracks native status events and broadcasts the current projection", () =>
  Effect.gen(function* () {
    const harness = yield* buildHarness({});
    yield* harness.runtime.check;
    harness.updater?.emit({ type: "up-to-date", version: "0.2.1" });
    yield* waitUntil("up-to-date status", () =>
      harness.broadcasts.some((status) => status.status === "upToDate"),
    );

    assert.deepInclude(yield* harness.runtime.currentStatus, {
      message: null,
      status: "upToDate",
      supported: true,
    });
    assert.deepEqual(harness.updater?.checkKinds, ["user"]);
    yield* Scope.close(harness.scope, Exit.void);
  }),
);

it.effect("serializes channel changes and rejects them during an update session", () =>
  Effect.gen(function* () {
    const harness = yield* buildHarness({});
    assert.deepEqual(yield* harness.runtime.updateSettings({ channel: "nightly" }), {
      automaticChecksEnabled: true,
      installWhenIdle: false,
      channel: "nightly",
    });
    assert.strictEqual(harness.updater?.getChannel(), "nightly");
    assert.deepInclude(yield* harness.runtime.currentStatus, {
      channel: "nightly",
      channelChangeAllowed: true,
      status: "idle",
    });

    yield* harness.runtime.check;
    const rejected = yield* Effect.result(harness.runtime.updateSettings({ channel: "stable" }));
    assert.strictEqual(rejected._tag, "Failure");
    assert.strictEqual(harness.updater?.getChannel(), "nightly");
    yield* Scope.close(harness.scope, Exit.void);
  }),
);

it.effect("starts a fresh automatic check after switching channels", () =>
  Effect.gen(function* () {
    const harness = yield* buildHarness({});
    yield* harness.runtime.markApplicationReady;
    yield* finishCheck(harness, 1);

    yield* harness.runtime.updateSettings({ channel: "nightly" });
    yield* waitUntil("channel check", () => harness.updater?.checkKinds.length === 2);
    assert.deepEqual(harness.updater?.checkKinds, ["background", "background"]);
    yield* Scope.close(harness.scope, Exit.void);
  }),
);

it.effect("tracks download progress and installs only after readiness", () =>
  Effect.gen(function* () {
    const harness = yield* buildHarness({});
    yield* harness.runtime.check;
    harness.updater?.emit({
      buildVersion: "1.2.2",
      releaseDate: "2026-08-02T00:00:00.000Z",
      releaseName: "Nodex 0.2.2",
      releaseNotes: "Bug fixes",
      type: "update-found",
      version: "0.2.2",
    });
    harness.updater?.emit({ expectedBytes: 1_024, type: "download-started" });
    harness.updater?.emit({ expectedBytes: 1_024, receivedBytes: 513, type: "download-progress" });
    yield* waitUntil("download progress", () =>
      harness.broadcasts.some((status) => status.transferredBytes === 513),
    );
    assert.deepInclude(yield* harness.runtime.currentStatus, {
      availableVersion: "0.2.2",
      progressPercent: 50.1,
      status: "downloading",
    });
    assert.isFalse(yield* harness.runtime.install);

    harness.updater?.emit({ buildVersion: "1.2.2", type: "update-ready", version: "0.2.2" });
    yield* waitUntil("download ready", () =>
      harness.broadcasts.some((status) => status.status === "downloaded"),
    );
    assert.isTrue(yield* harness.runtime.install);
    assert.strictEqual(harness.updater?.installCount, 1);
    yield* Scope.close(harness.scope, Exit.void);
  }),
);

it.effect("distinguishes Nightly builds that have the same display version", () =>
  Effect.gen(function* () {
    const harness = yield* buildHarness({ appBuildVersion: "1.25.23" });
    const stable = yield* harness.runtime.currentStatus;
    assert.strictEqual(stable.currentVersion, "0.2.1 (2523)");
    const found = { buildVersion: "1.25.24", type: "update-found", version: "0.2.1" } as const;
    const checkedAt = "2026-11-11T00:00:00.000Z";
    assert.strictEqual(reduceAppUpdateStatus(stable, found, checkedAt).availableVersion, "0.2.1");

    yield* harness.runtime.updateSettings({ channel: "nightly" });
    harness.updater?.emit(found);
    // Sparkle can report readiness without repeating the appcast item identity.
    harness.updater?.emit({ type: "update-ready", buildVersion: "", version: "" });
    yield* waitUntil("download ready", () =>
      harness.broadcasts.some((status) => status.status === "downloaded"),
    );
    assert.deepInclude(yield* harness.runtime.currentStatus, {
      availableVersion: "0.2.1 (2524)",
      channel: "nightly",
    });
    yield* Scope.close(harness.scope, Exit.void);
  }),
);

it.effect("schedules Component prefetch from the Windows updater-ready path", () =>
  Effect.gen(function* () {
    const harness = yield* buildHarness({ platform: "win32" });
    yield* harness.runtime.check;
    const base = "https://github.com/junyudev/nodex/releases/download/v0.2.2/";
    harness.updater?.emit({
      type: "update-ready",
      buildVersion: "1.0.2",
      version: "0.2.2",
      verifiedEnclosureUrl: base + "Nodex-0.2.2-windows-x64.exe",
    });
    yield* waitUntil("Windows Component prefetch scheduled", () => harness.prefetches.length === 1);
    assert.deepEqual(harness.prefetches, [
      {
        target: "win32-x64",
        version: "0.2.2",
        buildVersion: "1.0.2",
        manifestUrl: base + "Nodex-0.2.2-components-windows-x64.json",
      },
    ]);
    yield* Scope.close(harness.scope, Exit.void);
  }),
);

it.effect.each(["stable", "nightly"] as const)(
  "schedules the %s manifest only when Sparkle supplies a verified enclosure",
  (channel) =>
    Effect.gen(function* () {
      const harness = yield* buildHarness({});
      yield* harness.runtime.updateSettings({ channel });
      yield* harness.runtime.check;
      const ready = { buildVersion: "1.25.24", type: "update-ready", version: "0.2.2" } as const;
      const tag = channel === "stable" ? "v0.2.2" : "v0.2.2-nightly.20261111.2524";
      const base = `https://github.com/junyudev/nodex/releases/download/${tag}/`;
      harness.updater?.emit(parseSparkleNativeEvent(ready));
      yield* waitUntil("download ready", () =>
        harness.broadcasts.some(({ status }) => status === "downloaded"),
      );
      assert.deepEqual(harness.prefetches, []);
      const asset =
        channel === "stable" ? "Nodex-0.2.2-arm64.tar.xz" : "Nodex-1.25.23-to-0.2.2-arm64.delta";
      harness.updater?.emit(
        parseSparkleNativeEvent({ ...ready, verifiedEnclosureUrl: base + asset }),
      );
      yield* waitUntil("component prefetch scheduled", () => harness.prefetches.length === 1);
      assert.deepEqual(harness.prefetches, [
        {
          target: "darwin-arm64",
          buildVersion: ready.buildVersion,
          version: ready.version,
          manifestUrl: base + "Nodex-0.2.2-components-arm64.json",
        },
      ]);
      assert.isTrue(yield* harness.runtime.install);
      yield* Scope.close(harness.scope, Exit.void);
    }),
);

it.effect("keeps a ready update stable against late progress", () =>
  Effect.gen(function* () {
    const harness = yield* buildHarness({});
    const initial = yield* harness.runtime.currentStatus;
    const ready = reduceAppUpdateStatus(
      initial,
      { buildVersion: "1.2.2", type: "update-ready", version: "0.2.2" },
      "2026-08-02T00:00:00.000Z",
    );
    assert.strictEqual(
      reduceAppUpdateStatus(
        ready,
        { expectedBytes: 100, receivedBytes: 50, type: "download-progress" },
        "2026-08-02T00:00:01.000Z",
      ),
      ready,
    );
    yield* Scope.close(harness.scope, Exit.void);
  }),
);

it.effect("surfaces updater errors and releases the native adapter with its Scope", () =>
  Effect.gen(function* () {
    const harness = yield* buildHarness({});
    yield* harness.runtime.check;
    harness.updater?.emit({
      code: "NSURLErrorDomain:-1009",
      message: "network failed",
      recoverable: true,
      type: "error",
    });
    yield* waitUntil("update error", () =>
      harness.broadcasts.some((status) => status.status === "error"),
    );
    assert.deepInclude(yield* harness.runtime.currentStatus, {
      channelChangeAllowed: true,
      message: "network failed",
      status: "error",
    });

    yield* Scope.close(harness.scope, Exit.void);
    assert.strictEqual(harness.updater?.releaseCount, 1);
  }),
);

it.effect("keeps a failed native acquisition out of the Scope release set", () =>
  Effect.gen(function* () {
    const updater = new FakeUpdaterPlatform();
    updater.failAcquire = true;
    const harness = yield* buildHarness({ updater });

    assert.deepInclude(yield* harness.runtime.currentStatus, {
      message: "native updater unavailable",
      status: "error",
      supported: true,
    });
    assert.strictEqual(updater.acquireCount, 1);
    assert.deepEqual(updater.checkKinds, []);

    yield* Scope.close(harness.scope, Exit.void);
    assert.strictEqual(updater.releaseCount, 0);
  }),
);

it.effect("enables packaged Windows updates without the macOS Applications gate", () =>
  Effect.gen(function* () {
    const windows = yield* buildHarness({ platform: "win32", inApplicationsFolder: false });
    assert.deepInclude(yield* windows.runtime.currentStatus, { status: "idle", supported: true });
    yield* windows.runtime.check;
    assert.deepEqual(windows.updater?.checkKinds, ["user"]);
    yield* Scope.close(windows.scope, Exit.void);
    const unpackaged = yield* buildHarness({ platform: "win32", isPackaged: false });
    assert.deepInclude(yield* unpackaged.runtime.currentStatus, {
      unavailableReason: "unpackaged",
      supported: false,
    });
    yield* Scope.close(unpackaged.scope, Exit.void);
    const disabled = yield* buildHarness({ platform: "win32", updater: null });
    assert.deepInclude(yield* disabled.runtime.currentStatus, {
      unavailableReason: "disabledBuild",
      supported: false,
    });
    yield* Scope.close(disabled.scope, Exit.void);
  }),
);
