import { formatAppVersion } from "../../shared/app-version";
import { hostCapabilities } from "../../shared/host-capabilities";
import { join, resolve } from "node:path";
import { createPackagedWindowsAppUpdaterPlatform } from "../windows-app-updater";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type {
  AppUpdateSettings,
  AppUpdateStatus,
  UpdateAppUpdateSettingsInput,
} from "../../shared/types";
import {
  appComponentUpdate,
  type AppComponentUpdate,
} from "../app-components/AppComponentPrefetch";
import { AppComponents } from "../app-components/AppComponents";
import { MainConfig, type MainConfigValue } from "../app/MainConfig";
import { ScopedCallbackRuntime } from "../app/ScopedCallbackRuntime";
import { safeBroadcastToWindows } from "../ipc-safe-send";
import { getLogger } from "../logging/logger";
import { ApplicationSettings } from "../settings/ApplicationSettings";
import type { AppUpdaterEvent, AppUpdaterPlatform } from "../app-updater";
import { ElectronApp } from "../platform/electron/ElectronApp";
import { ElectronDesktop } from "../platform/electron/ElectronDesktop";
import { ElectronWindowHost } from "../platform/electron/ElectronWindowHost";
import { createPackagedMacAppUpdaterPlatform } from "../sparkle-mac-app-updater";
import {
  AUTOMATIC_CHECK_INTERVAL,
  initialAppUpdateState,
  reduceAppUpdateStatus,
  resetStatusForChannel,
  WAKE_CHECK_DELAY,
  withChannelChangeAvailability,
  type AppUpdateRuntimeState,
} from "./AppUpdatePolicy";

export class AppUpdateRuntimeError extends Schema.TaggedError<AppUpdateRuntimeError>()(
  "AppUpdateRuntimeError",
  { operation: Schema.String, cause: Schema.Defect() },
) {}

export class AppUpdateRuntime extends Context.Service<
  AppUpdateRuntime,
  {
    readonly check: Effect.Effect<AppUpdateStatus, AppUpdateRuntimeError>;
    readonly currentSettings: Effect.Effect<AppUpdateSettings>;
    readonly currentStatus: Effect.Effect<AppUpdateStatus>;
    readonly install: Effect.Effect<boolean, AppUpdateRuntimeError>;
    readonly prepareQuit: Effect.Effect<(() => void | Promise<void>) | null>;
    readonly markApplicationReady: Effect.Effect<void>;
    readonly startAutomaticChecks: Effect.Effect<void, AppUpdateRuntimeError>;
    readonly updateSettings: (
      input: UpdateAppUpdateSettingsInput,
    ) => Effect.Effect<AppUpdateSettings, AppUpdateRuntimeError>;
  }
>()("nodex/main/host-runtime/AppUpdateRuntime") {}

export interface AppUpdateRuntimeOptions {
  readonly prefetchUpdate?: (update: AppComponentUpdate) => Effect.Effect<void>;
  readonly createUpdaterPlatform?: (config: MainConfigValue) => AppUpdaterPlatform | null;
}

const createUpdaterPlatform = (config: MainConfigValue): AppUpdaterPlatform | null => {
  if (!config.isPackaged) return null;
  if (config.platform === "win32" && (config.arch === "x64" || config.arch === "arm64")) {
    return createPackagedWindowsAppUpdaterPlatform({
      resourcesPath: config.resourcesPath,
      architecture: config.arch,
      directory: join(config.nodexHome, "updates", `windows-${config.arch}`),
    });
  }
  if (!hostCapabilities(config.platform, config.arch).autoUpdate) return null;
  return createPackagedMacAppUpdaterPlatform({
    applicationBundlePath: resolve(config.resourcesPath, "..", ".."),
    architecture: "arm64",
    resourcesPath: config.resourcesPath,
  });
};

const fromUpdater = <A>(operation: string, task: () => A) =>
  Effect.try({
    try: task,
    catch: (cause) => new AppUpdateRuntimeError({ operation, cause }),
  });

export const layer = (
  options: AppUpdateRuntimeOptions = {},
): Layer.Layer<
  AppUpdateRuntime,
  never,
  | ApplicationSettings
  | ElectronApp
  | ElectronDesktop
  | ElectronWindowHost
  | MainConfig
  | ScopedCallbackRuntime
> =>
  Layer.effect(
    AppUpdateRuntime,
    Effect.gen(function* () {
      const applicationSettings = yield* ApplicationSettings;
      const app = yield* ElectronApp;
      const callbacks = yield* ScopedCallbackRuntime;
      const config = yield* MainConfig;
      const desktop = yield* ElectronDesktop;
      const windows = yield* ElectronWindowHost;
      const isInApplicationsFolder = yield* app.isInApplicationsFolder;
      const logger = getLogger({ component: "app-update-runtime" });
      const updaterPlatform = yield* Effect.sync(() => {
        try {
          return (options.createUpdaterPlatform ?? createUpdaterPlatform)(config);
        } catch (cause) {
          logger.error("Packaged app updater is invalid", {
            error: cause instanceof Error ? cause.message : String(cause),
          });
          return null;
        }
      });
      const settings = (yield* applicationSettings.snapshot().pipe(Effect.orDie)).appUpdate;
      const currentVersion = formatAppVersion(config.appVersion, config.appBuildVersion);
      const state = yield* Ref.make<AppUpdateRuntimeState>(
        initialAppUpdateState({
          architecture: config.arch,
          currentVersion,
          isInApplicationsFolder,
          isPackaged: config.isPackaged,
          platform: config.platform as NodeJS.Platform,
          settings,
          updaterAvailable: updaterPlatform !== null,
        }),
      );
      const lock = yield* Semaphore.make(1);

      const checkedNow = Clock.currentTimeMillis.pipe(
        Effect.map((milliseconds) => new Date(milliseconds).toISOString()),
      );

      const publishStatus = Effect.fn("AppUpdateRuntime.publishStatus")(function* (
        nextStatus: AppUpdateStatus,
      ) {
        const current = yield* Ref.get(state);
        const status = withChannelChangeAvailability(nextStatus, current.errorAllowsChannelChange);
        yield* Ref.update(state, (value) => ({ ...value, status }));
        const all = yield* windows.all;
        yield* Effect.sync(() => safeBroadcastToWindows(all, "app:update-status", [status]));
        return status;
      });

      const publishError = Effect.fn("AppUpdateRuntime.publishError")(function* (
        error: AppUpdateRuntimeError,
      ) {
        const current = yield* Ref.get(state);
        const checkedAt = yield* checkedNow;
        return yield* publishStatus({
          ...current.status,
          checkedAt,
          message: error.cause instanceof Error ? error.cause.message : String(error.cause),
          status: "error",
        });
      });

      const handleEvent = Effect.fn("AppUpdateRuntime.handleEvent")(function* (
        event: AppUpdaterEvent,
      ) {
        yield* Ref.update(state, (current) => ({
          ...current,
          errorAllowsChannelChange: event.type === "error" && event.recoverable,
        }));
        if (event.type === "error") {
          yield* Effect.sync(() => {
            logger.error("App updater emitted an error", {
              code: event.code,
              message: event.message,
              recoverable: event.recoverable,
            });
          });
        }
        const current = yield* Ref.get(state);
        const checkedAt = yield* checkedNow;
        const status = yield* publishStatus(
          reduceAppUpdateStatus(current.status, event, checkedAt),
        );
        if (status.status !== "downloaded" || event.type !== "update-ready") return;
        const update = appComponentUpdate(
          event,
          status.channel,
          `${config.platform}-${config.arch}`,
        );
        if (update && options.prefetchUpdate) yield* options.prefetchUpdate(update);
      });
      const admitEvent = (event: AppUpdaterEvent): void => {
        callbacks.fork(lock.withPermits(1)(handleEvent(event)));
      };

      const updater = yield* Effect.gen(function* () {
        const current = yield* Ref.get(state);
        if (!current.status.supported || updaterPlatform === null) return null;
        const acquired = yield* Effect.result(
          Effect.acquireRelease(
            fromUpdater("initialize-updater", () =>
              updaterPlatform.acquire(current.settings.channel, admitEvent),
            ),
            (lease) =>
              Effect.tryPromise({
                try: async () => {
                  await lease.release();
                },
                catch: (cause) =>
                  new AppUpdateRuntimeError({ operation: "dispose-updater", cause }),
              }).pipe(
                Effect.catch((error) =>
                  Effect.logWarning("Could not release the app updater").pipe(
                    Effect.annotateLogs({ error: String(error.cause) }),
                  ),
                ),
              ),
          ),
        );
        if (Result.isFailure(acquired)) {
          yield* Effect.sync(() => {
            logger.error("App updater initialization failed", { error: acquired.failure.cause });
          });
          yield* publishError(acquired.failure);
          return null;
        }
        yield* Effect.sync(() => {
          logger.info("App updater initialized", {
            currentVersion,
            platform: config.platform,
          });
        });
        return acquired.success.session;
      });

      const check = Effect.fn("AppUpdateRuntime.check")(function* (
        reason: "automatic" | "manual" = "manual",
      ) {
        const current = yield* Ref.get(state);
        if (!current.status.supported || updater === null) return current.status;
        if (
          current.status.status === "checking" ||
          current.status.status === "downloading" ||
          current.status.status === "downloaded" ||
          current.status.status === "installing"
        ) {
          return current.status;
        }
        yield* Effect.sync(() => {
          logger.info("Checking for app updates", {
            currentVersion,
            reason,
          });
        });
        const checkedAt = yield* checkedNow;
        yield* publishStatus(
          reduceAppUpdateStatus(
            current.status,
            { kind: reason === "automatic" ? "background" : "user", type: "check-started" },
            checkedAt,
          ),
        );
        const result = yield* Effect.result(
          fromUpdater("check-for-updates", () =>
            updater.check(reason === "automatic" ? "background" : "user"),
          ),
        );
        if (Result.isFailure(result)) {
          yield* Effect.sync(() => {
            logger.error("App update check failed", { error: result.failure.cause, reason });
          });
          yield* publishError(result.failure);
        }
        return (yield* Ref.get(state)).status;
      });
      // A check stopped partway would stay `checking`, and every later check would wait behind it.
      const serializedCheck = (reason: "automatic" | "manual" = "manual") =>
        lock.withPermits(1)(Effect.uninterruptible(check(reason)));

      const install = lock.withPermits(1)(
        Effect.gen(function* () {
          const current = yield* Ref.get(state);
          if (updater === null || current.status.status !== "downloaded") return false;
          yield* Effect.sync(() => {
            logger.info("Installing downloaded app update", {
              version: current.status.availableVersion,
            });
          });
          const checkedAt = yield* checkedNow;
          yield* publishStatus(
            reduceAppUpdateStatus(current.status, { type: "installing" }, checkedAt),
          );
          const result = yield* Effect.result(
            fromUpdater("install-downloaded-update", () => updater.installDownloadedUpdate()),
          );
          if (Result.isSuccess(result)) return true;
          yield* Effect.sync(() => {
            logger.error("Could not install downloaded app update", {
              error: result.failure.cause,
            });
          });
          yield* publishError(result.failure);
          return false;
        }),
      );

      const automaticChecks = yield* FiberHandle.make();
      const lastAutomaticCheck = yield* Ref.make<number | null>(null);
      /** After `delay`, checks once per interval for as long as the cadence runs. */
      const cadence = (delay: Duration.Input) =>
        Effect.gen(function* () {
          yield* Ref.set(lastAutomaticCheck, yield* Clock.currentTimeMillis);
          yield* serializedCheck("automatic");
          yield* Effect.sleep(AUTOMATIC_CHECK_INTERVAL);
        }).pipe(Effect.forever, Effect.delay(delay));

      /**
       * Keeps one cadence of automatic checks while they are enabled. The first starts with the
       * first window; a channel change checks at once. A wake recomputes the next check from the
       * clock, because the cadence's timer cannot be trusted to have counted the time asleep.
       * Decisions share the settings lock, so a wake cannot restart checks the person turned off.
       */
      const scheduleAutomaticChecks = Effect.fn("AppUpdateRuntime.scheduleAutomaticChecks")(
        function* (trigger: "start" | "restart" | "wake") {
          const current = yield* Ref.get(state);
          if (
            !current.status.supported ||
            updater === null ||
            !current.applicationReady ||
            !current.settings.automaticChecksEnabled
          ) {
            return yield* FiberHandle.clear(automaticChecks);
          }
          if (trigger === "start") {
            if ((yield* windows.all).length === 0) return;
            yield* FiberHandle.run(automaticChecks, cadence(0), { onlyIfMissing: true });
            return;
          }
          if (trigger === "restart") {
            yield* FiberHandle.run(automaticChecks, cadence(0));
            return;
          }
          const last = yield* Ref.get(lastAutomaticCheck);
          if (last === null) return;
          const due = last + Duration.toMillis(AUTOMATIC_CHECK_INTERVAL);
          const delay = Math.max(
            Duration.toMillis(WAKE_CHECK_DELAY),
            due - (yield* Clock.currentTimeMillis),
          );
          yield* FiberHandle.run(automaticChecks, cadence(Duration.millis(delay)));
        },
        lock.withPermits(1),
      );
      yield* desktop.onPowerEvent("resume", scheduleAutomaticChecks("wake"));

      const updateSettings = Effect.fn("AppUpdateRuntime.updateSettings")(function* (
        input: UpdateAppUpdateSettingsInput,
      ) {
        const change = yield* lock.withPermits(1)(
          Effect.gen(function* () {
            const current = yield* Ref.get(state);
            const next = { ...current.settings, ...input };
            const channelChanged = next.channel !== current.settings.channel;
            if (channelChanged && !current.status.channelChangeAllowed) {
              return yield* new AppUpdateRuntimeError({
                operation: "update-settings",
                cause: new Error("Update channel cannot change during an update session."),
              });
            }
            if (channelChanged && updater !== null) {
              yield* fromUpdater("set-update-channel", () => updater.setChannel(next.channel));
            }
            const persisted = yield* applicationSettings
              .update({ type: "update-app-update", input })
              .pipe(
                Effect.map((snapshot) => snapshot.appUpdate),
                Effect.mapError(
                  (cause) =>
                    new AppUpdateRuntimeError({ operation: "persist-update-settings", cause }),
                ),
                Effect.tapError(() =>
                  channelChanged && updater !== null
                    ? fromUpdater("rollback-update-channel", () =>
                        updater.setChannel(current.settings.channel),
                      ).pipe(Effect.ignore)
                    : Effect.void,
                ),
              );
            yield* Ref.update(state, (value) => ({ ...value, settings: persisted }));
            if (channelChanged) {
              const latest = yield* Ref.get(state);
              yield* publishStatus(resetStatusForChannel(latest.status, persisted.channel));
            }
            return { channelChanged, persisted };
          }),
        );
        yield* scheduleAutomaticChecks(change.channelChanged ? "restart" : "start");
        return change.persisted;
      });

      return AppUpdateRuntime.of({
        check: serializedCheck(),
        currentSettings: Ref.get(state).pipe(Effect.map((current) => current.settings)),
        currentStatus: Ref.get(state).pipe(Effect.map((current) => current.status)),
        install,
        prepareQuit: Effect.sync(() => updater?.prepareQuit?.() ?? null),
        markApplicationReady: Ref.update(state, (current) => ({
          ...current,
          applicationReady: true,
        })).pipe(Effect.andThen(scheduleAutomaticChecks("start"))),
        startAutomaticChecks: scheduleAutomaticChecks("start"),
        updateSettings,
      });
    }),
  );

export const live = Layer.unwrap(
  Effect.gen(function* () {
    const { prefetchUpdate } = yield* AppComponents;
    return layer({ prefetchUpdate });
  }),
);
